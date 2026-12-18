import crypto from 'node:crypto';

const COOKIE_NAME = 'hr_session';
const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 dias

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return cookies;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function createAuth({
  user = '',
  password = '',
  secret = '',
  sessionTtlSeconds = DEFAULT_TTL_SECONDS,
} = {}) {
  const expectedUser = String(user || '').trim().toLowerCase();
  const expectedPassword = String(password || '');
  const signingKey = secret && String(secret).length >= 16
    ? String(secret)
    : crypto.randomBytes(32).toString('hex');

  function sign(data) {
    return crypto.createHmac('sha256', signingKey).update(data).digest('base64url');
  }

  function isConfigured() {
    return Boolean(expectedUser && expectedPassword);
  }

  function verifyCredentials(inputUser, inputPassword) {
    if (!isConfigured()) return false;
    const normalizedInputUser = String(inputUser || '').trim().toLowerCase();
    const rawInputPassword = String(inputPassword || '');
    const userOk = safeEqual(normalizedInputUser, expectedUser);
    const passOk = safeEqual(rawInputPassword, expectedPassword);
    return userOk && passOk;
  }

  function createSessionToken() {
    const payload = Buffer.from(
      JSON.stringify({
        u: expectedUser,
        exp: Date.now() + sessionTtlSeconds * 1000,
      }),
      'utf8'
    ).toString('base64url');
    const signature = sign(payload);
    return `${payload}.${signature}`;
  }

  function verifySessionToken(token) {
    if (!token || typeof token !== 'string' || !isConfigured()) {
      return null;
    }
    const dotIndex = token.indexOf('.');
    if (dotIndex === -1) return null;

    const payload = token.slice(0, dotIndex);
    const signature = token.slice(dotIndex + 1);
    if (!payload || !signature) return null;

    const expectedSig = sign(payload);
    if (!safeEqual(signature, expectedSig)) {
      return null;
    }

    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!parsed || typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) {
        return null;
      }
      if (!safeEqual(String(parsed.u || '').toLowerCase(), expectedUser)) {
        return null;
      }
      return { user: parsed.u, exp: parsed.exp };
    } catch {
      return null;
    }
  }

  function getSession(req) {
    const cookies = parseCookies(req.headers?.cookie);
    return verifySessionToken(cookies[COOKIE_NAME]);
  }

  function buildSessionCookie(token, { secure = false } = {}) {
    const parts = [
      `${COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${sessionTtlSeconds}`,
    ];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }

  function buildClearCookie({ secure = false } = {}) {
    const parts = [
      `${COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }

  return {
    cookieName: COOKIE_NAME,
    isConfigured,
    verifyCredentials,
    createSessionToken,
    verifySessionToken,
    getSession,
    buildSessionCookie,
    buildClearCookie,
  };
}
