import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HealthMonitor, DEFAULT_TARGET, normalizeUrl, normalizeInterval } from '../src/monitor.js';

function createTempDataFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-render-test-'));
  return { dir, file: path.join(dir, 'targets.json') };
}

const silentLogger = { log() {}, error() {} };

test('normalizeUrl valida http/https e rejeita inválidas', () => {
  assert.equal(normalizeUrl('https://senai-telemetry.onrender.com/health'), 'https://senai-telemetry.onrender.com/health');
  assert.equal(normalizeUrl('  http://example.com  '), 'http://example.com/');
  assert.throws(() => normalizeUrl('ftp://example.com'));
  assert.throws(() => normalizeUrl('nao-e-url'));
  assert.throws(() => normalizeUrl(''));
});

test('normalizeInterval valida limites', () => {
  assert.equal(normalizeInterval(10), 10);
  assert.equal(normalizeInterval('1'), 1);
  assert.equal(normalizeInterval(1440), 1440);
  assert.throws(() => normalizeInterval(0));
  assert.throws(() => normalizeInterval(1441));
  assert.throws(() => normalizeInterval(2.5));
});

test('HealthMonitor cria estado inicial com SENAI Telemetry e persiste alterações', async () => {
  const { dir, file } = createTempDataFile();
  try {
    const monitor = new HealthMonitor({
      dataFile: file,
      defaultIntervalMinutes: 10,
      logger: silentLogger,
    });

    const initial = monitor.getState();
    assert.equal(initial.intervalMinutes, 10);
    assert.equal(initial.targets.length, 1);
    assert.equal(initial.targets[0].url, DEFAULT_TARGET.url);

    const added = monitor.addTarget({ name: 'Outro', url: 'https://example.com/health' });
    assert.equal(added.name, 'Outro');
    assert.throws(() => monitor.addTarget({ url: 'https://example.com/health' }));

    monitor.setIntervalMinutes(15);
    monitor.updateTarget(added.id, { enabled: false });

    // Recarrega do disco para validar persistência
    const reloaded = new HealthMonitor({ dataFile: file, logger: silentLogger });
    const state = reloaded.getState();
    assert.equal(state.intervalMinutes, 15);
    assert.equal(state.targets.length, 2);
    assert.equal(state.targets.find((t) => t.id === added.id).enabled, false);

    assert.equal(reloaded.removeTarget(added.id), true);
    assert.equal(reloaded.removeTarget('inexistente'), false);
    assert.equal(reloaded.getState().targets.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HealthMonitor.pingTarget registra sucesso e falha corretamente', async () => {
  const { dir, file } = createTempDataFile();
  try {
    let calls = 0;
    const fakeFetch = async (url, options) => {
      calls += 1;
      assert.equal(options.method, 'GET');
      if (calls === 1) {
        return { ok: true, status: 200, body: { cancel: async () => {} } };
      }
      if (calls === 2) {
        return { ok: false, status: 503, body: { cancel: async () => {} } };
      }
      throw new Error('ECONNREFUSED');
    };

    const monitor = new HealthMonitor({
      dataFile: file,
      fetchImpl: fakeFetch,
      logger: silentLogger,
    });

    const id = DEFAULT_TARGET.id;

    const r1 = await monitor.pingTarget(id);
    assert.equal(r1.lastCheck.ok, true);
    assert.equal(r1.lastCheck.status, 200);

    const r2 = await monitor.pingTarget(id);
    assert.equal(r2.lastCheck.ok, false);
    assert.equal(r2.lastCheck.status, 503);

    const r3 = await monitor.pingTarget(id);
    assert.equal(r3.lastCheck.ok, false);
    assert.equal(r3.lastCheck.status, null);
    assert.match(r3.lastCheck.error, /ECONNREFUSED/);

    assert.equal(r3.history.length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
