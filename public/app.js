const targetsList = document.getElementById('targetsList');
const summaryText = document.getElementById('summaryText');
const countdownBox = document.getElementById('countdownBox');
const countdownEl = document.getElementById('countdown');
const countdownClockEl = document.getElementById('countdownClock');
const countdownTargetEl = document.getElementById('countdownTarget');
const addForm = document.getElementById('addForm');
const nameInput = document.getElementById('nameInput');
const urlInput = document.getElementById('urlInput');
const newIntervalInput = document.getElementById('newIntervalInput');
const pingAllBtn = document.getElementById('pingAllBtn');
const logoutBtn = document.getElementById('logoutBtn');
const toastEl = document.getElementById('toast');

let currentState = { serverTime: null, intervalMinutes: 10, nextRunAt: null, targets: [] };
let serverClockOffsetMs = 0;
let toastTimer = null;
let dueRefreshTimer = null;
let dueRefreshDelayMs = 2000;

function showToast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.className = 'toast';
  }, 3500);
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function serverNow() {
  return Date.now() + serverClockOffsetMs;
}

function toLocalDate(iso) {
  return new Date(new Date(iso).getTime() - serverClockOffsetMs);
}

function formatDateTime(iso) {
  if (!iso) return 'Nunca';
  return toLocalDate(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatTimeOnly(iso) {
  if (!iso) return '';
  return toLocalDate(iso).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatCountdown(nextRunAt) {
  if (!nextRunAt) return '--:--';
  const diffSec = Math.max(0, Math.floor((new Date(nextRunAt).getTime() - serverNow()) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function scheduleDueRefresh() {
  if (dueRefreshTimer) return;
  const delay = dueRefreshDelayMs;
  dueRefreshDelayMs = Math.min(dueRefreshDelayMs * 1.5, 15000);
  dueRefreshTimer = setTimeout(async () => {
    dueRefreshTimer = null;
    await refreshState();
  }, delay);
}

function computeProgress(nextRunAt, intervalMinutes) {
  if (!nextRunAt || !intervalMinutes) return 0;
  const totalMs = intervalMinutes * 60 * 1000;
  const remainingMs = new Date(nextRunAt).getTime() - serverNow();
  const ratio = 1 - remainingMs / totalMs;
  return Math.max(0, Math.min(100, ratio * 100));
}

function updateCountdowns() {
  const now = serverNow();
  const enabledTargets = currentState.targets.filter((t) => t.enabled);
  const checkingTargets = currentState.targets.filter((t) => t.checking);
  let anyDue = false;

  // Atualiza contador global do topo
  if (checkingTargets.length > 0) {
    countdownBox.className = 'countdown-box running';
    countdownEl.textContent = 'Executando...';
    countdownClockEl.textContent = '';
    countdownTargetEl.textContent = checkingTargets.length === 1
      ? checkingTargets[0].name
      : `${checkingTargets.length} links em verificação`;
    anyDue = true;
  } else if (enabledTargets.length === 0) {
    countdownBox.className = 'countdown-box idle';
    countdownEl.textContent = 'Pausado';
    countdownClockEl.textContent = '';
    countdownTargetEl.textContent = currentState.targets.length === 0
      ? 'Nenhum link cadastrado'
      : 'Nenhum link ativo';
  } else {
    const scheduled = enabledTargets
      .filter((t) => t.nextRunAt)
      .sort((a, b) => new Date(a.nextRunAt).getTime() - new Date(b.nextRunAt).getTime());

    if (scheduled.length === 0) {
      countdownBox.className = 'countdown-box idle';
      countdownEl.textContent = '--:--';
      countdownClockEl.textContent = '';
      countdownTargetEl.textContent = 'Aguardando agendamento';
    } else {
      const firstTime = new Date(scheduled[0].nextRunAt).getTime();
      const sameBatch = scheduled.filter((t) => Math.abs(new Date(t.nextRunAt).getTime() - firstTime) < 1500);
      const diffMs = firstTime - now;

      if (diffMs <= 0) {
        countdownBox.className = 'countdown-box running';
        countdownEl.textContent = 'Executando...';
        countdownClockEl.textContent = '';
        anyDue = true;
      } else {
        countdownBox.className = 'countdown-box';
        countdownEl.textContent = formatCountdown(scheduled[0].nextRunAt);
        countdownClockEl.textContent = `às ${formatTimeOnly(scheduled[0].nextRunAt)}`;
      }

      const label = sameBatch.length === 1
        ? sameBatch[0].name
        : `${sameBatch.length} links (${sameBatch.map((t) => t.name).join(', ')})`;
      countdownTargetEl.textContent = label;
      countdownTargetEl.title = label;
    }
  }

  // Atualiza contador e barra de progresso de cada card
  for (const el of targetsList.querySelectorAll('[data-role="next-run"]')) {
    const next = el.dataset.next;
    const isChecking = el.dataset.checking === 'true';
    const isEnabled = el.dataset.enabled === 'true';
    if (isChecking) {
      el.textContent = 'Executando...';
      anyDue = true;
    } else if (!isEnabled) {
      el.textContent = 'Pausado';
    } else if (!next) {
      el.textContent = '—';
    } else if (new Date(next).getTime() <= now) {
      el.textContent = 'Executando...';
      anyDue = true;
    } else {
      el.textContent = `em ${formatCountdown(next)} (${formatTimeOnly(next)})`;
    }
  }

  for (const bar of targetsList.querySelectorAll('[data-role="progress"]')) {
    const next = bar.dataset.next;
    const interval = Number(bar.dataset.interval);
    const isEnabled = bar.dataset.enabled === 'true';
    bar.style.width = isEnabled ? `${computeProgress(next, interval).toFixed(1)}%` : '0%';
  }

  if (anyDue) {
    scheduleDueRefresh();
  } else {
    dueRefreshDelayMs = 2000;
    if (dueRefreshTimer) {
      clearTimeout(dueRefreshTimer);
      dueRefreshTimer = null;
    }
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (response.status === 401) {
    window.location.href = '/login';
    throw new Error('Sessão expirada. Faça login novamente.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Erro HTTP ${response.status}`);
  }
  return data;
}

function getBadge(target) {
  if (target.checking) return { label: 'TESTANDO...', cls: 'badge-warn' };
  if (!target.enabled) return { label: 'PAUSADO', cls: 'badge-neutral' };
  if (!target.lastCheck) return { label: 'AGUARDANDO', cls: 'badge-warn' };
  if (target.lastCheck.ok) return { label: 'ONLINE', cls: 'badge-ok' };
  return { label: 'ERRO', cls: 'badge-err' };
}

function formatInterval(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}min`;
}

function render() {
  const { targets } = currentState;
  const activeCount = targets.filter((t) => t.enabled).length;
  const onlineCount = targets.filter((t) => t.enabled && t.lastCheck?.ok).length;

  summaryText.textContent = `${targets.length} link(s) cadastrado(s) • ${activeCount} ativo(s) • ${onlineCount} online`;

  if (targets.length === 0) {
    targetsList.innerHTML = '<div class="empty-state">Nenhum link cadastrado ainda. Adicione uma URL acima para iniciar o monitoramento.</div>';
    return;
  }

  // Preserva o valor se o usuário estiver editando o intervalo de algum card
  const activeEl = document.activeElement;
  const editingCardId = activeEl?.matches?.('input[data-role="interval"]')
    ? activeEl.closest('.card')?.dataset.id
    : null;
  const editingValue = editingCardId ? activeEl.value : null;

  targetsList.innerHTML = targets
    .map((target) => {
      const badge = getBadge(target);
      const last = target.lastCheck;
      const statusText = last ? (last.status ? `HTTP ${last.status}` : 'Falha') : '—';
      const latencyText = last ? `${last.durationMs} ms` : '—';
      const checkedText = last ? formatDateTime(last.checkedAt) : 'Ainda não testado';
      const nextText = target.checking
        ? 'Executando...'
        : (!target.enabled ? 'Pausado' : (target.nextRunAt ? `em ${formatCountdown(target.nextRunAt)} (${formatTimeOnly(target.nextRunAt)})` : '—'));
      const progressPct = target.enabled ? computeProgress(target.nextRunAt, target.intervalMinutes).toFixed(1) : '0';
      const intervalVal = editingCardId === target.id ? editingValue : target.intervalMinutes;
      const errHtml = last && !last.ok && last.error
        ? `<span class="err-text">Erro: ${escapeHtml(last.error)}</span>`
        : '';

      return `
        <article class="card${target.enabled ? '' : ' paused'}" data-id="${escapeHtml(target.id)}">
          <div class="card-top">
            <div class="card-info">
              <div class="card-title-row">
                <span class="card-name">${escapeHtml(target.name)}</span>
                <span class="badge ${badge.cls}">${badge.label}</span>
              </div>
              <a class="card-url" href="${escapeHtml(target.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(target.url)}</a>
            </div>
            <div class="card-actions">
              <label class="card-interval" title="Intervalo entre requisições GET (em minutos)">
                <span>A cada</span>
                <input type="number" min="1" max="1440" list="intervalPresets" data-role="interval" value="${escapeHtml(intervalVal)}" aria-label="Intervalo em minutos para ${escapeHtml(target.name)}" />
                <span>min</span>
              </label>
              <button class="btn btn-secondary btn-sm" data-action="save-interval" title="Salvar novo intervalo">Salvar</button>
              <button class="btn btn-secondary btn-sm" data-action="ping" ${target.checking ? 'disabled' : ''}>Testar agora</button>
              <button class="btn btn-secondary btn-sm" data-action="toggle">${target.enabled ? 'Pausar' : 'Ativar'}</button>
              <button class="btn btn-danger btn-sm" data-action="delete">Remover</button>
            </div>
          </div>
          <div class="card-bottom">
            <div class="meta">
              <span>Status: <strong>${escapeHtml(statusText)}</strong></span>
              <span>Tempo: <strong>${escapeHtml(latencyText)}</strong></span>
              <span>Frequência: <strong>${escapeHtml(formatInterval(target.intervalMinutes))}</strong></span>
              <span>Último GET: <strong>${escapeHtml(checkedText)}</strong></span>
              <span>Próximo: <strong data-role="next-run" data-next="${escapeHtml(target.nextRunAt || '')}" data-checking="${target.checking}" data-enabled="${target.enabled}">${escapeHtml(nextText)}</strong></span>
              ${errHtml}
            </div>
          </div>
          <div class="card-progress" aria-hidden="true">
            <div class="card-progress-fill" data-role="progress" data-next="${escapeHtml(target.nextRunAt || '')}" data-interval="${escapeHtml(target.intervalMinutes)}" data-enabled="${target.enabled}" style="width: ${progressPct}%"></div>
          </div>
        </article>
      `;
    })
    .join('');

  if (editingCardId) {
    const restored = targetsList.querySelector(`.card[data-id="${CSS.escape(editingCardId)}"] input[data-role="interval"]`);
    if (restored) restored.focus();
  }
}

async function refreshState() {
  try {
    currentState = await api('/api/state');
    if (currentState.serverTime) {
      serverClockOffsetMs = new Date(currentState.serverTime).getTime() - Date.now();
    }
    render();
    updateCountdowns();
  } catch (err) {
    console.error(err);
  }
}

addForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submitBtn = addForm.querySelector('button[type="submit"]');
  submitBtn.disabled = true;

  try {
    await api('/api/targets', {
      method: 'POST',
      body: JSON.stringify({
        name: nameInput.value.trim(),
        url: urlInput.value.trim(),
        intervalMinutes: Number(newIntervalInput.value),
      }),
    });
    nameInput.value = '';
    urlInput.value = '';
    newIntervalInput.value = currentState.intervalMinutes || 10;
    showToast('Link cadastrado! Executando o primeiro GET...');
    await refreshState();
    setTimeout(refreshState, 2500);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    submitBtn.disabled = false;
  }
});

logoutBtn.addEventListener('click', async () => {
  logoutBtn.disabled = true;
  try {
    await fetch('/api/logout', { method: 'POST' });
  } finally {
    window.location.href = '/login';
  }
});

pingAllBtn.addEventListener('click', async () => {
  pingAllBtn.disabled = true;
  pingAllBtn.textContent = 'Testando...';
  try {
    currentState = await api('/api/ping-all', { method: 'POST' });
    if (currentState.serverTime) {
      serverClockOffsetMs = new Date(currentState.serverTime).getTime() - Date.now();
    }
    render();
    updateCountdowns();
    showToast('Verificação concluída em todos os links ativos.');
  } catch (err) {
    showToast(err.message, true);
  } finally {
    pingAllBtn.disabled = false;
    pingAllBtn.textContent = 'Testar todos';
  }
});

targetsList.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;
  const card = btn.closest('.card');
  const id = card?.dataset.id;
  if (!id) return;

  const target = currentState.targets.find((t) => t.id === id);
  const action = btn.dataset.action;

  btn.disabled = true;
  try {
    if (action === 'save-interval') {
      const input = card.querySelector('input[data-role="interval"]');
      const minutes = Number(input?.value);
      await api(`/api/targets/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ intervalMinutes: minutes }),
      });
      showToast(`Intervalo de "${target?.name || 'link'}" atualizado para ${formatInterval(minutes)}.`);
    } else if (action === 'ping') {
      btn.textContent = 'Testando...';
      await api(`/api/targets/${encodeURIComponent(id)}/ping`, { method: 'POST' });
      showToast(`GET executado em ${target?.name || 'link'}.`);
    } else if (action === 'toggle') {
      const nextEnabled = !target?.enabled;
      await api(`/api/targets/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      showToast(nextEnabled ? 'Monitoramento ativado.' : 'Monitoramento pausado.');
    } else if (action === 'delete') {
      if (!confirm(`Remover "${target?.name || id}" do monitoramento?`)) {
        btn.disabled = false;
        return;
      }
      await api(`/api/targets/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast('Link removido.');
    }
    await refreshState();
  } catch (err) {
    showToast(err.message, true);
    btn.disabled = false;
  }
});

setInterval(updateCountdowns, 1000);

setInterval(refreshState, 15000);
refreshState();
