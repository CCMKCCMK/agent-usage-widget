'use strict';
const api = window.agentWidget;
const glyph = document.getElementById('glyph');
const panel = document.getElementById('panel');
let currentRows = [];
let closeTimer = null;

function render() {
  const now = Date.now() / 1000;
  glyph.innerHTML = Gauge.glyph(currentRows);
  panel.innerHTML = currentRows.length ? Gauge.rows(currentRows, now) : '<div class="empty">还没有账号，点击图标添加。</div>';
  if (document.body.classList.contains('open')) api.panel(true, panel.offsetHeight + 8);
}

api.onRows(rows => { currentRows = rows; render(); });
api.ready();

// The main process watches the cursor and tells us when it is over the ring or the open panel (the
// window is click-through everywhere else), so the panel opens and closes from that, not from mouse events.
function openPanel() {
  clearTimeout(closeTimer);
  document.body.classList.add('open');
  api.panel(true, panel.offsetHeight + 8);
}
function closePanelSoon() {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => { document.body.classList.remove('open'); api.panel(false, 0); }, 350);
}
api.onHit(hit => { if (hit) openPanel(); else closePanelSoon(); });

// Press and move more than a few pixels drags the widget; a plain click opens the account settings.
let press = null;
glyph.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  press = { x: event.screenX, y: event.screenY, moved: false };
  glyph.setPointerCapture(event.pointerId);
});
glyph.addEventListener('pointermove', event => {
  if (!press) return;
  const dx = event.screenX - press.x;
  const dy = event.screenY - press.y;
  if (!press.moved && Math.hypot(dx, dy) > 4) press.moved = true;
  if (press.moved) api.dragBy(dx, dy);
});
glyph.addEventListener('pointerup', () => {
  if (!press) return;
  if (press.moved) api.dragEnd(); else api.openSettings();
  press = null;
});
glyph.addEventListener('contextmenu', event => { event.preventDefault(); api.contextMenu(); });
panel.addEventListener('contextmenu', event => { event.preventDefault(); api.contextMenu(); });
panel.addEventListener('click', event => {
  const login = event.target.closest && event.target.closest('[data-login]');
  if (login) api.loginRow(login.dataset.login); else api.openSettings();
});
setInterval(render, 15_000);
