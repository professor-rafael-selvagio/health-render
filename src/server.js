import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HealthMonitor } from './monitor.js';
import { createAuth } from './auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_FILE = process.env.DATA_FILE || path.resolve(__dirname, '../data/targets.json');
const INTERVAL_MINUTES = Number(process.env.INTERVAL_MINUTES) || 10;
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS) || 45000;
const CHECK_ON_START = process.env.CHECK_ON_START !== 'false';
const AUTH_USER = process.env.AUTH_USER || '';
const AUTH_PASSWORD = process.env.AUTH_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Corpo da requisição muito grande.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('JSON inválido.'), { statusCode: 400 }));
      }
    });

    req.on('error', reject);
  });
}

function serveStatic(res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);

  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const ext = path.extname(resolved);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(resolved);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': content.length,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
  res.end(content);
}

function isSecureRequest(req) {
  if (COOKIE_SECURE) return true;
  const proto = req.headers['x-forwarded-proto'];
  return typeof proto === 'string' && proto.split(',')[0].trim() === 'https';
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

export function createAppServer(monitor, auth) {
  return http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    try {
      // Healthcheck público para o Docker (sem expor dados sensíveis)
      if (method === 'GET' && pathname === '/healthz') {
        return sendJson(res, 200, {
          status: 'ok',
          uptimeSeconds: Math.floor(process.uptime()),
        });
      }

      // Rotas públicas de autenticação e estilo
      if (method === 'GET' && pathname === '/style.css') {
        return serveStatic(res, '/style.css');
      }

      if (method === 'GET' && pathname === '/login') {
        if (auth && auth.getSession(req)) {
          return redirect(res, '/');
        }
        return serveStatic(res, '/login.html');
      }

      if (method === 'POST' && pathname === '/api/login') {
        if (!auth || !auth.isConfigured()) {
          return sendJson(res, 503, { error: 'Autenticação não configurada no servidor (defina AUTH_USER e AUTH_PASSWORD no .env).' });
        }
        const body = await readJsonBody(req);
        if (!auth.verifyCredentials(body.user, body.password)) {
          return sendJson(res, 401, { error: 'Usuário ou senha inválidos.' });
        }
        const token = auth.createSessionToken();
        res.setHeader('Set-Cookie', auth.buildSessionCookie(token, { secure: isSecureRequest(req) }));
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && pathname === '/api/logout') {
        if (auth) {
          res.setHeader('Set-Cookie', auth.buildClearCookie({ secure: isSecureRequest(req) }));
        }
        return sendJson(res, 200, { ok: true });
      }

      // Proteção de todas as demais rotas
      if (auth) {
        const session = auth.getSession(req);
        if (!session) {
          if (pathname.startsWith('/api/')) {
            return sendJson(res, 401, { error: 'Não autenticado.' });
          }
          return redirect(res, '/login');
        }
      }

      if (method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, monitor.getState());
      }

      if (method === 'POST' && pathname === '/api/targets') {
        const body = await readJsonBody(req);
        const created = monitor.addTarget({
          name: body.name,
          url: body.url,
          intervalMinutes: body.intervalMinutes,
        });
        // Dispara uma verificação inicial em segundo plano para feedback rápido
        void monitor.pingTarget(created.id);
        return sendJson(res, 201, { ...created, checking: true });
      }

      if (method === 'POST' && pathname === '/api/ping-all') {
        await monitor.pingAllEnabled();
        return sendJson(res, 200, monitor.getState());
      }

      if (method === 'PATCH' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const intervalMinutes = monitor.setIntervalMinutes(body.intervalMinutes, {
          applyToAll: Boolean(body.applyToAll),
        });
        return sendJson(res, 200, { intervalMinutes, nextRunAt: monitor.getState().nextRunAt });
      }

      const targetPingMatch = pathname.match(/^\/api\/targets\/([^/]+)\/ping$/);
      if (method === 'POST' && targetPingMatch) {
        const id = decodeURIComponent(targetPingMatch[1]);
        const updated = await monitor.pingTarget(id);
        if (!updated) {
          return sendJson(res, 404, { error: 'Link não encontrado.' });
        }
        return sendJson(res, 200, updated);
      }

      const targetMatch = pathname.match(/^\/api\/targets\/([^/]+)$/);
      if (targetMatch) {
        const id = decodeURIComponent(targetMatch[1]);

        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const updated = monitor.updateTarget(id, body);
          if (!updated) {
            return sendJson(res, 404, { error: 'Link não encontrado.' });
          }
          return sendJson(res, 200, updated);
        }

        if (method === 'DELETE') {
          const removed = monitor.removeTarget(id);
          if (!removed) {
            return sendJson(res, 404, { error: 'Link não encontrado.' });
          }
          return sendJson(res, 200, { ok: true });
        }
      }

      if (method === 'GET') {
        return serveStatic(res, pathname);
      }

      return sendJson(res, 405, { error: 'Método não permitido.' });
    } catch (err) {
      const statusCode = err.statusCode || 400;
      return sendJson(res, statusCode, { error: err.message || 'Erro interno.' });
    }
  });
}

if (process.argv[1] === __filename) {
  const monitor = new HealthMonitor({
    dataFile: DATA_FILE,
    defaultIntervalMinutes: INTERVAL_MINUTES,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
  });

  const auth = createAuth({
    user: AUTH_USER,
    password: AUTH_PASSWORD,
    secret: SESSION_SECRET,
  });

  if (!auth.isConfigured()) {
    console.warn('AVISO: AUTH_USER e/ou AUTH_PASSWORD não configurados. Defina no .env para permitir login no painel.');
  }

  const server = createAppServer(monitor, auth);

  server.listen(PORT, HOST, () => {
    console.log(`health-render rodando em http://${HOST}:${PORT}`);
    monitor.start({ checkOnStart: CHECK_ON_START });
  });

  const shutdown = (signal) => {
    console.log(`Recebido ${signal}, encerrando...`);
    monitor.stop();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
