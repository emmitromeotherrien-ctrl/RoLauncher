(() => {
const $ = (s) => document.querySelector(s);
const KEY = 'rolauncher:v1';
const GRID = { 1: [1, 1], 2: [2, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3], 12: [4, 3] };
const COUNTS = Object.keys(GRID).map(Number);
const DEFAULTS = { accounts: [], layouts: [], settings: { defaultLayout: 4, launchTarget: 'home', placeId: '', stagger: 3, autoArrange: true, autoConnect: true, theme: 'navy', port: 47219, token: '' } };
const CFG = window.ROLAUNCHER_CONFIG || {};
const isAndroid = /Android/i.test(navigator.userAgent);

let state = load();
let selected = new Set();
let layoutCount = state.settings.defaultLayout;
const opened = new Map(); // accountId -> time opened this session
const comp = { online: false, windows: 0, platform: '' };
let draftProfile = '';

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY)) || {};
    return { accounts: s.accounts || [], layouts: s.layouts || [], settings: { ...DEFAULTS.settings, ...(s.settings || {}) } };
  } catch { return structuredClone(DEFAULTS); }
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { toast('Could not save: browser storage is blocked.'); } }
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3500); }
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
  kids.forEach((c) => c && e.append(c));
  return e;
}

/* ---------- companion ---------- */
async function api(path, body) {
  const { port, token } = state.settings;
  if (!token) throw new Error('No pairing token set. Add it in Settings.');
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-RoLauncher-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Companion error ' + r.status);
  return j;
}
async function refreshCompanion() {
  try { const s = await api('/status'); comp.online = true; comp.windows = s.windows; comp.platform = s.platform; }
  catch { comp.online = false; comp.windows = 0; }
  renderStats();
}

/* ---------- rendering ---------- */
function renderStats() {
  $('#stat-accounts').textContent = `${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'}`;
  $('#stat-windows').textContent = `${comp.windows} active window${comp.windows === 1 ? '' : 's'}`;
  const c = $('#stat-comp'); c.classList.toggle('on', comp.online);
  c.querySelector('b').textContent = comp.online ? 'Companion connected' : 'Companion offline';
  const ban = $('#banner');
  if (isAndroid) { ban.hidden = false; ban.textContent = 'On Android, RoLauncher uses your device\'s split-screen. Open Roblox accounts one at a time and use the app switcher to split the screen.'; }
  else if (!comp.online) { ban.hidden = false; ban.textContent = 'Companion app not connected. You can manage accounts and layouts here, but opening separate profiles and arranging windows needs the Windows companion (see Settings).'; }
  else ban.hidden = true;
  $('#btn-arrange').disabled = isAndroid || !comp.online;
  $('#arrange-note').textContent = isAndroid ? 'Window tiling is not available on Android. Use your device split-screen.' : comp.online ? 'Choose how many windows to tile across your screen.' : 'Connect the Windows companion to tile windows.';
}
function renderAccounts() {
  const g = $('#account-grid'); g.replaceChildren();
  if (!state.accounts.length) { g.append(el('div', { class: 'empty', text: 'No accounts yet. Press "+ Add Roblox Account" to start.' })); }
  for (const a of state.accounts) {
    const live = opened.has(a.id);
    const av = a.avatar ? el('img', { class: 'av', src: a.avatar, alt: '', referrerpolicy: 'no-referrer' }) : el('div', { class: 'av', text: (a.nickname || a.username)[0].toUpperCase() });
    const pick = el('input', { class: 'pick', type: 'checkbox', 'aria-label': 'Select ' + a.username, 'data-id': a.id, 'data-act': 'pick' });
    pick.checked = selected.has(a.id);
    const card = el('div', { class: 'card' + (selected.has(a.id) ? ' sel' : '') },
      el('div', { class: 'who' }, av, el('div', {}, el('b', { text: a.nickname || a.username }), el('small', { text: '@' + a.username })), pick),
      el('span', { class: 'status' + (live ? ' live' : ''), text: live ? 'Profile opened this session' : 'Not opened' }),
      el('div', { class: 'row' },
        el('button', { class: 'btn primary sm', 'data-act': 'launch', 'data-id': a.id, text: 'Launch' }),
        el('button', { class: 'btn ghost sm', 'data-act': 'rename', 'data-id': a.id, text: 'Rename' }),
        el('button', { class: 'btn ghost sm', 'data-act': 'remove', 'data-id': a.id, text: 'Remove' })));
    g.append(card);
  }
  renderStats();
}
function miniGrid(n) { const [c, r] = GRID[n]; const m = el('span', { class: 'mini' }); m.style.gridTemplateColumns = `repeat(${c},1fr)`; m.style.gridTemplateRows = `repeat(${r},1fr)`; for (let i = 0; i < n; i++) m.append(el('i')); return m; }
function renderPicker() {
  const p = $('#layout-picker'); p.replaceChildren();
  for (const n of COUNTS) p.append(el('button', { class: 'lay', role: 'radio', 'aria-checked': String(n === layoutCount), 'data-n': n, type: 'button' }, miniGrid(n), el('span', { text: n + (n === 1 ? ' window' : ' windows') })));
}
function renderLayouts() {
  const l = $('#layout-list'); l.replaceChildren();
  if (!state.layouts.length) l.append(el('div', { class: 'empty', text: 'Select accounts, pick a window count, then save it here.' }));
  for (const s of state.layouts) {
    const names = s.accountIds.map((id) => state.accounts.find((a) => a.id === id)).filter(Boolean).length;
    l.append(el('div', { class: 'card' }, el('b', { text: s.name }), el('span', { class: 'status', text: `${s.count} windows, ${names} account${names === 1 ? '' : 's'}` }),
      el('div', { class: 'row' },
        el('button', { class: 'btn primary sm', 'data-lay': 'launch', 'data-id': s.id, text: 'Launch' }),
        el('button', { class: 'btn sm', 'data-lay': 'apply', 'data-id': s.id, text: 'Apply' }),
        el('button', { class: 'btn ghost sm', 'data-lay': 'del', 'data-id': s.id, text: 'Delete' }))));
  }
}
function applyTheme() { document.documentElement.dataset.theme = state.settings.theme; }

/* ---------- actions ---------- */
function launchUrl() { const s = state.settings; return s.launchTarget === 'place' && /^\d{1,15}$/.test(s.placeId) ? `https://www.roblox.com/games/${s.placeId}` : 'https://www.roblox.com/home'; }

async function launch(ids) {
  ids = ids.filter((id) => state.accounts.some((a) => a.id === id));
  if (!ids.length) return toast('Select at least one account first.');
  if (!comp.online) {
    if (ids.length > 1) return toast('Launching several accounts needs the Windows companion.');
    window.open(launchUrl(), '_blank', 'noopener');
    return toast('Opened Roblox in a new tab. Use the companion for separate profiles.');
  }
  try {
    for (let i = 0; i < ids.length; i++) {
      const a = state.accounts.find((x) => x.id === ids[i]);
      toast(`Opening ${a.nickname || a.username} (${i + 1}/${ids.length})`);
      await api('/profile/open', { profileId: a.profileId, url: launchUrl() });
      opened.set(a.id, Date.now()); renderAccounts();
      if (i < ids.length - 1) await sleep(state.settings.stagger * 1000);
    }
    if (state.settings.autoArrange) { toast('Arranging windows...'); await sleep(5000); await arrange(true); }
    else toast('Launched ' + ids.length + ' profile' + (ids.length === 1 ? '' : 's'));
  } catch (e) { toast(e.message); }
  refreshCompanion();
}
async function arrange(quiet) {
  try { const r = await api('/arrange', { count: layoutCount }); toast(r.arranged ? `Arranged ${r.arranged} window${r.arranged === 1 ? '' : 's'}.` : 'No supported windows found to arrange.'); }
  catch (e) { toast(e.message); }
  if (!quiet) refreshCompanion();
}

/* ---------- events ---------- */
$('#account-grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = b.dataset.id, a = state.accounts.find((x) => x.id === id);
  if (b.dataset.act === 'pick') { b.checked ? selected.add(id) : selected.delete(id); return renderAccounts(); }
  if (!a) return;
  if (b.dataset.act === 'launch') launch([id]);
  if (b.dataset.act === 'rename') { const n = prompt('Nickname for @' + a.username, a.nickname || ''); if (n !== null) { a.nickname = n.trim().slice(0, 24); save(); renderAccounts(); } }
  if (b.dataset.act === 'remove' && confirm(`Remove @${a.username} from RoLauncher? Their browser profile data stays on this device.`)) {
    state.accounts = state.accounts.filter((x) => x.id !== id); selected.delete(id); opened.delete(id); save(); renderAccounts(); renderLayouts();
  }
});
$('#btn-select-all').addEventListener('click', () => { const all = selected.size === state.accounts.length; selected = new Set(all ? [] : state.accounts.map((a) => a.id)); renderAccounts(); });
$('#btn-launch-selected').addEventListener('click', () => launch([...selected]));
$('#layout-picker').addEventListener('click', (e) => { const b = e.target.closest('[data-n]'); if (b) { layoutCount = +b.dataset.n; renderPicker(); } });
$('#btn-arrange').addEventListener('click', () => arrange());
$('#layout-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!selected.size) return toast('Select the accounts for this layout first.');
  state.layouts.push({ id: uid(), name: $('#layout-name').value.trim(), count: layoutCount, accountIds: [...selected] });
  $('#layout-name').value = ''; save(); renderLayouts(); toast('Layout saved.');
});
$('#layout-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-lay]'); if (!b) return;
  const s = state.layouts.find((x) => x.id === b.dataset.id); if (!s) return;
  if (b.dataset.lay === 'del') { state.layouts = state.layouts.filter((x) => x !== s); save(); return renderLayouts(); }
  selected = new Set(s.accountIds.filter((id) => state.accounts.some((a) => a.id === id))); layoutCount = s.count; renderPicker(); renderAccounts();
  if (b.dataset.lay === 'apply') { if (comp.online) arrange(); else toast('Layout applied to your selection.'); }
  if (b.dataset.lay === 'launch') launch([...selected]);
});

/* add account */
const dlgAdd = $('#dlg-add');
$('#btn-add').addEventListener('click', () => {
  draftProfile = uid(); $('#add-username').value = ''; $('#add-nick').value = ''; $('#add-error').textContent = '';
  $('#add-step1-note').textContent = comp.online ? 'This opens a fresh, separate browser profile just for this account.' : 'The companion isn\'t connected, so this opens Roblox in a normal tab using your current browser session.';
  dlgAdd.showModal();
});
$('#btn-open-login').addEventListener('click', async () => {
  const url = 'https://www.roblox.com/login';
  if (!comp.online) return window.open(url, '_blank', 'noopener');
  try { await api('/profile/open', { profileId: draftProfile, url }); } catch (e) { $('#add-error').textContent = e.message; }
});
dlgAdd.querySelector('[data-close]').addEventListener('click', () => dlgAdd.close());
$('#add-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#add-error'), btn = $('#btn-add-save'), name = $('#add-username').value.trim();
  err.textContent = '';
  if (state.accounts.some((a) => a.username.toLowerCase() === name.toLowerCase())) return err.textContent = 'That account is already added.';
  btn.disabled = true; btn.textContent = 'Checking...';
  try {
    const r = await fetch('/api/roblox/lookup?username=' + encodeURIComponent(name));
    const d = await r.json(); if (!r.ok) throw new Error(d.error);
    state.accounts.push({ id: uid(), profileId: draftProfile, userId: d.userId, username: d.username, nickname: $('#add-nick').value.trim(), avatar: d.avatar });
    save(); renderAccounts(); dlgAdd.close(); toast('Added @' + d.username);
  } catch (ex) { err.textContent = ex.message || 'Lookup failed.'; }
  btn.disabled = false; btn.textContent = 'Save account';
});

/* settings & help */
const S = state.settings;
$('#set-layout').replaceChildren(...COUNTS.map((n) => el('option', { value: n, text: n + (n === 1 ? ' window' : ' windows') })));
function fillSettings() {
  $('#set-layout').value = S.defaultLayout; $('#set-target').value = S.launchTarget; $('#set-place').value = S.placeId; $('#set-stagger').value = S.stagger;
  $('#set-auto').checked = S.autoArrange; $('#set-connect').checked = S.autoConnect; $('#set-theme').value = S.theme; $('#set-token').value = S.token; $('#set-port').value = S.port;
  $('#lbl-place').hidden = S.launchTarget !== 'place';
}
$('#btn-settings').addEventListener('click', () => { fillSettings(); $('#test-result').textContent = ''; $('#dlg-settings').showModal(); });
$('#btn-help').addEventListener('click', () => $('#dlg-help').showModal());
$('#settings-form').addEventListener('input', () => {
  Object.assign(S, {
    defaultLayout: +$('#set-layout').value, launchTarget: $('#set-target').value, placeId: $('#set-place').value.replace(/\D/g, ''),
    stagger: Math.min(30, Math.max(0, +$('#set-stagger').value || 0)), autoArrange: $('#set-auto').checked, autoConnect: $('#set-connect').checked,
    theme: $('#set-theme').value, token: $('#set-token').value.trim(), port: +$('#set-port').value || 47219,
  });
  $('#lbl-place').hidden = S.launchTarget !== 'place'; applyTheme(); save();
});
$('#btn-test').addEventListener('click', async () => {
  $('#test-result').textContent = 'Testing...'; await refreshCompanion();
  $('#test-result').textContent = comp.online ? 'Connected.' : 'Could not connect. Is the companion running and the token correct?';
});
if (CFG.companionDownloadUrl) { const a = $('#lnk-download'); a.href = CFG.companionDownloadUrl; a.hidden = false; }

/* boot */
applyTheme(); renderPicker(); renderAccounts(); renderLayouts();
if (S.autoConnect && S.token) refreshCompanion();
setInterval(() => { if (!document.hidden && S.token && S.autoConnect) refreshCompanion(); }, 8000);
})();
