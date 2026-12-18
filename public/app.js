const targetsList = document.getElementById('targetsList');
const summaryText = document.getElementById('summaryText');
const countdownEl = document.getElementById('countdown');
const addForm = document.getElementById('addForm');
const nameInput = document.getElementById('nameInput');
const urlInput = document.getElementById('urlInput');
const newIntervalInput = document.getElementById('newIntervalInput');
const pingAllBtn = document.getElementById('pingAllBtn');
const logoutBtn = document.getElementById('logoutBtn');
const toastEl = document.getElementById('toast');

let currentState = { intervalMinutes: 10, nextRunAt: null, targets: [] };
let toastTimer = null;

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

function formatDateTime(iso) {
  if (!iso) return 'Nunca';
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatCountdown(nextRunAt) {
  if (!nextRunAt) return '--:--';
  const diffSec = Math.max(0, Math.floor((new Date(nextRunAt).getTime() - Date.now()) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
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

function renderHistory(history = []) {
  const slots = 20;
  const emptyCount = Math.max(0, slots - history.length);
  const ticks = [];

  for (let i = 0; i < emptyCount; i += 1) {
    ticks.push('<span class="tick" title="Sem registro"></span>');
  }

  for (const item of history.slice(-slots)) {
    const statusLabel = item.status ? `HTTP ${item.status}` : (item.error || 'Erro');
    const title = `${formatDateTime(item.checkedAt)} — ${statusLabel} (${item.durationMs}ms)`;
    ticks.push(`<span class="tick ${item.ok ? 'ok' : 'err'}" title="${escapeHtml(title)}"></span>`);
  }

  return `<div class="history-bar" aria-label="Últimas ${slots} verificações">${ticks.join('')}</div>`;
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
      const nextText = target.enabled ? formatCountdown(target.nextRunAt) : '—';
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
              <span>Próximo: <strong data-role="next-run" data-next="${escapeHtml(target.nextRunAt || '')}">${escapeHtml(nextText)}</strong></span>
              ${errHtml}
            </div>
            ${renderHistory(target.history)}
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
    render();
    countdownEl.textContent = formatCountdown(currentState.nextRunAt);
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
    render();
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

setInterval(() => {
  countdownEl.textContent = formatCountdown(currentState.nextRunAt);
  for (const el of targetsList.querySelectorAll('[data-role="next-run"]')) {
    const next = el.dataset.next;
    el.textContent = next ? formatCountdown(next) : '—';
  }
}, 1000);

setInterval(refreshState, 15000);
refreshState();
