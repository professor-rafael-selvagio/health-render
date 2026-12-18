import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DEFAULT_TARGET = {
  id: 'senai-telemetry',
  name: 'SENAI Telemetry',
  url: 'https://senai-telemetry.onrender.com/health',
  enabled: true,
};

const MAX_HISTORY = 20;
const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 1440;

export function normalizeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Informe uma URL válida.');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL inválida. Use o formato completo com http:// ou https://.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Apenas URLs com protocolo http:// ou https:// são permitidas.');
  }

  return parsed.toString();
}

export function normalizeInterval(value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < MIN_INTERVAL_MINUTES || num > MAX_INTERVAL_MINUTES) {
    throw new Error(`O intervalo deve ser um número inteiro entre ${MIN_INTERVAL_MINUTES} e ${MAX_INTERVAL_MINUTES} minutos.`);
  }
  return num;
}

function defaultNameFromUrl(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function formatLogTime(date = new Date()) {
  return date.toLocaleString('pt-BR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export class HealthMonitor {
  constructor({
    dataFile,
    defaultIntervalMinutes = 10,
    requestTimeoutMs = 45000,
    fetchImpl = globalThis.fetch,
    logger = console,
  }) {
    this.dataFile = dataFile;
    this.defaultIntervalMinutes = normalizeInterval(defaultIntervalMinutes);
    this.requestTimeoutMs = Number(requestTimeoutMs) || 45000;
    this.fetchImpl = fetchImpl;
    this.logger = logger;

    this.state = this.loadState();
    this.started = false;
    this.timer = null;
    this.nextRunAt = null;
    this.nextRuns = new Map();
    this.inFlight = new Set();
  }

  loadState() {
    const dir = path.dirname(this.dataFile);
    fs.mkdirSync(dir, { recursive: true });

    if (fs.existsSync(this.dataFile)) {
      try {
        const raw = fs.readFileSync(this.dataFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.targets)) {
          const fallbackInterval = parsed.intervalMinutes
            ? normalizeInterval(parsed.intervalMinutes)
            : this.defaultIntervalMinutes;

          return {
            intervalMinutes: fallbackInterval,
            targets: parsed.targets.map((t) => ({
              id: String(t.id || crypto.randomUUID()),
              name: String(t.name || defaultNameFromUrl(t.url)),
              url: normalizeUrl(t.url),
              intervalMinutes: t.intervalMinutes !== undefined
                ? normalizeInterval(t.intervalMinutes)
                : fallbackInterval,
              enabled: t.enabled !== false,
              createdAt: t.createdAt || new Date().toISOString(),
              lastCheck: t.lastCheck || null,
              history: Array.isArray(t.history) ? t.history.slice(-MAX_HISTORY) : [],
            })),
          };
        }
      } catch (err) {
        this.logger.error(`[${formatLogTime()}] Erro ao ler ${this.dataFile}, recriando estado padrão:`, err.message);
      }
    }

    const initial = {
      intervalMinutes: this.defaultIntervalMinutes,
      targets: [
        {
          ...DEFAULT_TARGET,
          intervalMinutes: this.defaultIntervalMinutes,
          createdAt: new Date().toISOString(),
          lastCheck: null,
          history: [],
        },
      ],
    };
    this.saveState(initial);
    return initial;
  }

  saveState(stateToSave = this.state) {
    const dir = path.dirname(this.dataFile);
    fs.mkdirSync(dir, { recursive: true });
    const tmpFile = `${this.dataFile}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(stateToSave, null, 2), 'utf8');
    fs.renameSync(tmpFile, this.dataFile);
  }

  serializeTarget(target) {
    const nextRun = this.nextRuns.get(target.id);
    return {
      ...target,
      checking: this.inFlight.has(target.id),
      nextRunAt: target.enabled && nextRun ? nextRun.toISOString() : null,
    };
  }

  getState() {
    return {
      intervalMinutes: this.state.intervalMinutes,
      nextRunAt: this.nextRunAt ? this.nextRunAt.toISOString() : null,
      targets: this.state.targets.map((t) => this.serializeTarget(t)),
    };
  }

  setIntervalMinutes(value, { applyToAll = false } = {}) {
    const minutes = normalizeInterval(value);
    this.state.intervalMinutes = minutes;

    if (applyToAll) {
      const now = Date.now();
      for (const target of this.state.targets) {
        target.intervalMinutes = minutes;
        if (this.started && target.enabled) {
          this.nextRuns.set(target.id, new Date(now + minutes * 60 * 1000));
        }
      }
    }

    this.saveState();
    if (this.started) {
      this.scheduleNext();
    }
    this.logger.log(
      `[${formatLogTime()}] Intervalo padrão atualizado para ${minutes} minuto(s)${applyToAll ? ' (aplicado a todos os links)' : ''}.`
    );
    return minutes;
  }

  addTarget({ name, url, intervalMinutes }) {
    const normalizedUrl = normalizeUrl(url);
    const duplicate = this.state.targets.find((t) => t.url === normalizedUrl);
    if (duplicate) {
      throw new Error('Essa URL já está cadastrada.');
    }

    const cleanInterval = intervalMinutes !== undefined && intervalMinutes !== null && intervalMinutes !== ''
      ? normalizeInterval(intervalMinutes)
      : this.state.intervalMinutes;

    const cleanName = typeof name === 'string' && name.trim()
      ? name.trim().slice(0, 80)
      : defaultNameFromUrl(normalizedUrl);

    const target = {
      id: crypto.randomUUID(),
      name: cleanName,
      url: normalizedUrl,
      intervalMinutes: cleanInterval,
      enabled: true,
      createdAt: new Date().toISOString(),
      lastCheck: null,
      history: [],
    };

    this.state.targets.push(target);
    this.saveState();

    if (this.started && target.enabled) {
      this.nextRuns.set(target.id, new Date(Date.now() + target.intervalMinutes * 60 * 1000));
      this.scheduleNext();
    }

    this.logger.log(
      `[${formatLogTime()}] Link cadastrado: ${target.name} (${target.url}) — a cada ${target.intervalMinutes} min`
    );
    return this.serializeTarget(target);
  }

  updateTarget(id, patch) {
    const target = this.state.targets.find((t) => t.id === id);
    if (!target) {
      return null;
    }

    let intervalChanged = false;
    let enabledChanged = false;

    if (patch.url !== undefined) {
      const normalizedUrl = normalizeUrl(patch.url);
      const duplicate = this.state.targets.find((t) => t.url === normalizedUrl && t.id !== id);
      if (duplicate) {
        throw new Error('Já existe outro link cadastrado com essa URL.');
      }
      target.url = normalizedUrl;
    }

    if (patch.name !== undefined) {
      const trimmed = String(patch.name).trim();
      target.name = trimmed ? trimmed.slice(0, 80) : defaultNameFromUrl(target.url);
    }

    if (patch.intervalMinutes !== undefined) {
      const nextInterval = normalizeInterval(patch.intervalMinutes);
      if (nextInterval !== target.intervalMinutes) {
        target.intervalMinutes = nextInterval;
        intervalChanged = true;
      }
    }

    if (patch.enabled !== undefined) {
      const nextEnabled = Boolean(patch.enabled);
      if (nextEnabled !== target.enabled) {
        target.enabled = nextEnabled;
        enabledChanged = true;
      }
    }

    this.saveState();

    if (this.started && (intervalChanged || enabledChanged)) {
      if (target.enabled) {
        this.nextRuns.set(target.id, new Date(Date.now() + target.intervalMinutes * 60 * 1000));
      } else {
        this.nextRuns.delete(target.id);
      }
      this.scheduleNext();
    }

    this.logger.log(
      `[${formatLogTime()}] Link atualizado: ${target.name} (ativo=${target.enabled}, intervalo=${target.intervalMinutes} min)`
    );
    return this.serializeTarget(target);
  }

  removeTarget(id) {
    const index = this.state.targets.findIndex((t) => t.id === id);
    if (index === -1) {
      return false;
    }
    const [removed] = this.state.targets.splice(index, 1);
    this.nextRuns.delete(id);
    this.saveState();
    if (this.started) {
      this.scheduleNext();
    }
    this.logger.log(`[${formatLogTime()}] Link removido: ${removed.name} (${removed.url})`);
    return true;
  }

  async pingTarget(id) {
    const target = this.state.targets.find((t) => t.id === id);
    if (!target) {
      return null;
    }

    if (this.inFlight.has(id)) {
      return this.serializeTarget(target);
    }

    this.inFlight.add(id);
    const startedAt = Date.now();
    const checkedAt = new Date().toISOString();
    let result;

    try {
      const response = await this.fetchImpl(target.url, {
        method: 'GET',
        headers: {
          'User-Agent': 'health-render/1.0',
          Accept: '*/*',
        },
        redirect: 'follow',
        cache: 'no-store',
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      const durationMs = Date.now() - startedAt;
      await response.body?.cancel?.().catch(() => {});
      result = {
        checkedAt,
        ok: response.ok,
        status: response.status,
        durationMs,
        error: response.ok ? null : `HTTP ${response.status}`,
      };

      const label = response.ok ? 'OK  ' : 'FAIL';
      this.logger.log(
        `[${formatLogTime()}] ${label} ${String(response.status).padEnd(4)} ${String(durationMs).padStart(5)}ms  ${target.name} (${target.url})`
      );
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const errorMessage = err?.name === 'TimeoutError'
        ? `Timeout após ${Math.round(this.requestTimeoutMs / 1000)}s`
        : (err?.cause?.message || err?.message || 'Erro de conexão');

      result = {
        checkedAt,
        ok: false,
        status: null,
        durationMs,
        error: errorMessage,
      };

      this.logger.error(
        `[${formatLogTime()}] ERR  ---- ${String(durationMs).padStart(5)}ms  ${target.name} (${target.url}) -> ${errorMessage}`
      );
    } finally {
      this.inFlight.delete(id);
    }

    const current = this.state.targets.find((t) => t.id === id);
    if (!current) {
      return null;
    }

    current.lastCheck = result;
    current.history.push(result);
    if (current.history.length > MAX_HISTORY) {
      current.history = current.history.slice(-MAX_HISTORY);
    }
    this.saveState();

    return this.serializeTarget(current);
  }

  async pingAllEnabled() {
    const enabled = this.state.targets.filter((t) => t.enabled);
    if (enabled.length === 0) {
      return [];
    }
    this.logger.log(`[${formatLogTime()}] Executando verificação em ${enabled.length} link(s) ativo(s)...`);
    return Promise.all(enabled.map((t) => this.pingTarget(t.id)));
  }

  scheduleNext() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    let earliest = null;
    for (const target of this.state.targets) {
      if (!target.enabled) continue;
      const next = this.nextRuns.get(target.id);
      if (!next) continue;
      if (!earliest || next.getTime() < earliest.getTime()) {
        earliest = next;
      }
    }

    if (!earliest) {
      this.nextRunAt = null;
      return;
    }

    this.nextRunAt = earliest;
    const delayMs = Math.max(0, earliest.getTime() - Date.now());
    const scheduled = setTimeout(async () => {
      const now = Date.now();
      const due = [];

      for (const target of this.state.targets) {
        if (!target.enabled) continue;
        const next = this.nextRuns.get(target.id);
        if (next && next.getTime() <= now + 50) {
          due.push(target.id);
          this.nextRuns.set(target.id, new Date(now + target.intervalMinutes * 60 * 1000));
        }
      }

      if (this.timer === scheduled && this.started) {
        this.scheduleNext();
      }

      if (due.length > 0) {
        await Promise.all(due.map((id) => this.pingTarget(id)));
      }
    }, delayMs);

    this.timer = scheduled;
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  start({ checkOnStart = true } = {}) {
    this.started = true;
    const now = Date.now();
    this.nextRuns.clear();
    for (const target of this.state.targets) {
      if (target.enabled) {
        this.nextRuns.set(target.id, new Date(now + target.intervalMinutes * 60 * 1000));
      }
    }
    this.scheduleNext();
    this.logger.log(
      `[${formatLogTime()}] Monitor iniciado. Intervalo padrão: ${this.state.intervalMinutes} min. Links cadastrados: ${this.state.targets.length}.`
    );
    if (checkOnStart) {
      void this.pingAllEnabled();
    }
  }

  stop() {
    this.started = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextRunAt = null;
    this.nextRuns.clear();
  }
}
