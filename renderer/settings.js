'use strict';
const api = window.agentWidget;
const list = document.getElementById('profiles');
const names = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function kindText(profile) {
  if (profile.kind === 'isolated') return '独立登录';
  if (profile.kind === 'auto') return '跟随 IDE';
  if (profile.kind === 'system:wsl') return `WSL · ${profile.wsl?.distro || ''}`;
  return '系统';
}

function card(profile) {
  const status = profile.status || { state: 'checking', text: '' };
  const who = profile.label || profile.email || '';
  const canLogin = profile.provider !== 'antigravity';
  const loggedIn = status.state === 'ok';
  const buttons = [
    canLogin ? `<button class="${loggedIn ? '' : 'primary'}" data-login="${esc(profile.id)}">${loggedIn ? '重新登录' : '登录'}</button>` : '',
    profile.kind === 'auto' ? '' : `<button class="danger" data-remove="${esc(profile.id)}">删除</button>`
  ].join('');
  const extra = profile.provider === 'antigravity'
    ? '<span>Gemini 与 Claude/GPT 两组额度分别显示。账号由 Antigravity 决定，无法在这里切换。</span>'
    : `<label>名称 <input data-label="${esc(profile.id)}" value="${esc(profile.label)}" maxlength="24" placeholder="${esc(profile.email || '未命名')}"></label>` +
      `<label><input type="checkbox" data-visible="${esc(profile.id)}" ${profile.visible === false ? '' : 'checked'}> 显示在悬浮窗</label>`;
  return `<div class="profile"><span class="dot" style="background:${esc(profile.hue)}"></span>` +
    `<div class="title">${names[profile.provider] || profile.provider}${who ? ` · ${esc(who)}` : ''}<small>${kindText(profile)}${profile.email && profile.label ? ` · ${esc(profile.email)}` : ''}</small></div>` +
    `<div class="actions">${buttons}</div><div class="state ${esc(status.state)}">${esc(status.text)}</div><div class="extra">${extra}</div></div>`;
}

async function load() {
  const profiles = await api.listProfiles();
  list.innerHTML = profiles.length ? profiles.map(card).join('') : '<p class="hint">还没有账号，在下面添加。</p>';
}

list.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.login) { button.disabled = true; button.textContent = '已打开终端…'; await api.login(button.dataset.login); }
  if (button.dataset.remove && confirm('删除这个账号？它独立保存的登录也会被清除。')) { await api.removeProfile(button.dataset.remove); }
  await load();
});
list.addEventListener('change', async event => {
  const target = event.target;
  if (target.dataset.label !== undefined) await api.updateProfile(target.dataset.label, { label: target.value });
  if (target.dataset.visible !== undefined) await api.updateProfile(target.dataset.visible, { visible: target.checked });
  await load();
});

document.querySelector('.add').addEventListener('click', async event => {
  const button = event.target.closest('button[data-add]');
  if (!button) return;
  const input = document.getElementById('newLabel');
  const profile = await api.addProfile(button.dataset.add, input.value);
  input.value = '';
  await api.login(profile.id);
  await load();
});
document.getElementById('detect')?.addEventListener('click', async event => {
  event.target.disabled = true; event.target.textContent = '检测中…';
  const added = await api.detectLogins();
  event.target.disabled = false; event.target.textContent = added ? `已添加 ${added} 个` : '没有发现新的登录';
  await load();
});
document.getElementById('refresh').addEventListener('click', async () => { await api.refresh(); await load(); });

async function prefs() {
  const settings = await api.getSettings();
  const autostart = document.getElementById('autostart');
  const visible = document.getElementById('widgetVisible');
  autostart.checked = settings.autostart;
  visible.checked = settings.widgetVisible;
  autostart.addEventListener('change', () => api.setSetting('autostart', autostart.checked));
  visible.addEventListener('change', () => api.setSetting('widgetVisible', visible.checked));
  document.getElementById('version').textContent = `v${settings.version} · ${settings.platform}`;
}

api.onProfilesChanged(load);
load();
prefs();
