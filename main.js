'use strict';
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen, powerMonitor } = require('electron');
const { ProfileStore } = require('./src/profiles');
const { Engine } = require('./src/engine');
const { gaugeRows, hasExpiredReading } = require('./src/core/model');
const { fetchClaude } = require('./src/providers/claude');
const { fetchCodex } = require('./src/providers/codex');
const { fetchAntigravity } = require('./src/providers/antigravity');
const { launchLogin } = require('./src/login');
const { detectWslLogins } = require('./src/detect');

const WIDGET_SIZE = { width: 332, height: 220 };
const REFRESH_LOOP_MS = 60_000;
const CLOCK_MS = 15_000;
const HOVER_REFRESH_MS = 30_000;
const LOGIN_WATCH_MS = 10 * 60_000;

if (!app.requestSingleInstanceLock()) { app.quit(); }

// A small rolling log so a vanished widget can be explained: why it quit, and any crash.
function log(message) {
  try {
    const file = path.join(app.getPath('userData'), 'widget.log');
    try { if (fs.statSync(file).size > 200_000) fs.renameSync(file, file + '.old'); } catch { /* new file */ }
    fs.appendFileSync(file, `${new Date().toISOString()} [${process.pid}] ${message}\n`);
  } catch { /* logging must never break the widget */ }
}
process.on('uncaughtException', error => log(`uncaughtException: ${error?.stack || error}`));
process.on('unhandledRejection', reason => log(`unhandledRejection: ${reason?.stack || reason}`));

let widget = null;
let settingsWindow = null;
let tray = null;
let store;
let engine;
let settings = { position: null, autostart: false, widgetVisible: true };
let settingsFile;
let lastHoverRefresh = 0;
let loginWatch = new Map(); // profile id -> deadline
let drag = null;
let hit = false;
let panel = { open: false, height: 0 };

function loadSettings() {
  try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) }; } catch { /* defaults */ }
}
function saveSettings() {
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
}

function defaultPosition() {
  const area = screen.getPrimaryDisplay().workArea;
  return { x: area.x + area.width - WIDGET_SIZE.width - 16, y: area.y + 16 };
}

// A saved position is only kept while it still lands on a connected display.
function visiblePosition(position) {
  if (!position) return defaultPosition();
  const inside = screen.getAllDisplays().some(d => position.x + WIDGET_SIZE.width - 20 > d.bounds.x && position.x + 20 < d.bounds.x + d.bounds.width && position.y >= d.bounds.y - 20 && position.y + 20 < d.bounds.y + d.bounds.height);
  return inside ? position : defaultPosition();
}

function pushRows() {
  if (!widget || widget.isDestroyed()) return;
  const snapshots = engine.getSnapshots().filter(s => s.visible);
  widget.webContents.send('rows', gaugeRows(snapshots).map(row => ({ ...row, profileId: snapshots.find(s => s.id === row.id)?.profileId })));
}

// Hover is decided here, from the real cursor position, rather than from forwarded mouse events: the
// window is click-through everywhere except the ring and the open panel, on every platform alike.
function pollHover() {
  if (!widget || widget.isDestroyed() || !widget.isVisible()) return;
  const point = screen.getCursorScreenPoint();
  const b = widget.getBounds();
  const inside = (x, y, w, h) => point.x >= x && point.x < x + w && point.y >= y && point.y < y + h;
  const onGlyph = inside(b.x + b.width - 60, b.y + 4, 56, 56);
  const onPanel = panel.open && inside(b.x + b.width - 66 - 256, b.y + 4, 256, panel.height);
  const next = drag !== null || onGlyph || onPanel;
  if (next === hit) return;
  hit = next;
  if (process.platform !== 'linux') widget.setIgnoreMouseEvents(!hit, { forward: true });
  widget.webContents.send('hit', hit);
  if (hit && Date.now() - lastHoverRefresh > HOVER_REFRESH_MS) {
    lastHoverRefresh = Date.now();
    engine.refreshAll().catch(() => { /* shown as stale */ });
  }
}

function keepOnTop() {
  if (!widget || widget.isDestroyed() || !widget.isVisible()) return;
  // "screen-saver" is the highest level: above the Windows taskbar and the macOS menu bar / Dock.
  widget.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'win32') widget.moveTop();
}

function createWidget() {
  const position = visiblePosition(settings.position);
  widget = new BrowserWindow({
    ...WIDGET_SIZE, ...position, frame: false, transparent: true, resizable: false, movable: false, hasShadow: false,
    alwaysOnTop: true, skipTaskbar: true, focusable: false, fullscreenable: false, show: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true }
  });
  widget.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform !== 'linux') widget.setIgnoreMouseEvents(true, { forward: true });
  if (process.platform === 'darwin') widget.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  widget.loadFile(path.join(__dirname, 'renderer', 'widget.html'));
  widget.once('ready-to-show', () => { if (settings.widgetVisible) widget.showInactive(); keepOnTop(); });
  widget.on('closed', () => { log('widget window closed'); widget = null; });
  widget.webContents.on('render-process-gone', (_event, details) => {
    log(`widget renderer gone: ${details.reason}`);
    if (widget && !widget.isDestroyed()) widget.destroy(); // the tick below rebuilds it
  });
}

function openSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) { settingsWindow.show(); settingsWindow.focus(); return; }
  settingsWindow = new BrowserWindow({
    width: 520, height: 640, title: '账号与设置', autoHideMenuBar: true, backgroundColor: '#14161a',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true }
  });
  settingsWindow.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  settingsWindow.on('closed', () => { settingsWindow = null; });
}

function notifyProfilesChanged() {
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send('profiles-changed');
  pushRows();
}

function setWidgetVisible(visible) {
  settings.widgetVisible = visible;
  saveSettings();
  if (!widget) return;
  if (visible) { widget.showInactive(); keepOnTop(); } else widget.hide();
  buildTray();
}

function applyAutostart(enabled) {
  settings.autostart = enabled;
  saveSettings();
  app.setLoginItemSettings({ openAtLogin: enabled });
}

function startLogin(id) {
  const profile = store.get(id);
  if (!profile || !launchLogin(profile)) return false;
  loginWatch.set(id, Date.now() + LOGIN_WATCH_MS);
  return true;
}

// After a sign-in window is opened, look at the account every few seconds until it works.
async function watchLogins() {
  for (const [id, deadline] of [...loginWatch]) {
    const profile = store.get(id);
    if (!profile || Date.now() > deadline) { loginWatch.delete(id); continue; }
    await engine.refreshProfile(profile, { force: true }).catch(() => false);
    if (engine.status(id)?.state === 'ok') loginWatch.delete(id);
  }
  notifyProfilesChanged();
}

function widgetMenu() {
  return Menu.buildFromTemplate([
    { label: '账号与设置…', click: openSettings },
    { label: '立即刷新', click: () => engine.refreshAll({ force: true }) },
    { label: '重置位置', click: () => { settings.position = null; saveSettings(); widget?.setPosition(...Object.values(defaultPosition())); } },
    { type: 'separator' },
    { label: '隐藏悬浮窗', click: () => setWidgetVisible(false) },
    { label: '退出', click: () => app.quit() }
  ]);
}

function buildTray() {
  if (!tray) {
    const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
    if (process.platform === 'darwin') icon.setTemplateImage(true);
    tray = new Tray(icon);
    tray.setToolTip('Agent Usage Widget');
    tray.on('click', () => setWidgetVisible(!settings.widgetVisible));
  }
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: settings.widgetVisible ? '隐藏悬浮窗' : '显示悬浮窗', click: () => setWidgetVisible(!settings.widgetVisible) },
    { label: '账号与设置…', click: openSettings },
    { label: '立即刷新', click: () => engine.refreshAll({ force: true }) },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() }
  ]));
}

function registerIpc() {
  ipcMain.on('widget:ready', pushRows);
  ipcMain.on('widget:panel', (_event, open, height) => { panel = { open, height: Number(height) || 0 }; });
  ipcMain.on('widget:drag', (_event, dx, dy) => {
    if (!widget) return;
    if (!drag) drag = widget.getPosition();
    widget.setPosition(Math.round(drag[0] + dx), Math.round(drag[1] + dy));
  });
  ipcMain.on('widget:drag-end', () => {
    drag = null;
    if (!widget) return;
    const [x, y] = widget.getPosition();
    settings.position = { x, y };
    saveSettings();
  });
  ipcMain.on('widget:menu', () => widgetMenu().popup({ window: widget || undefined }));
  ipcMain.on('settings:open', openSettings);

  ipcMain.handle('profiles:list', () => store.list().map(profile => ({ ...profile, status: engine.status(profile.id) })));
  ipcMain.handle('profiles:add', (_event, provider, label) => {
    const profile = store.add(provider, label);
    engine.refreshProfile(profile, { force: true }).finally(notifyProfilesChanged);
    notifyProfilesChanged();
    return profile;
  });
  ipcMain.handle('profiles:remove', (_event, id) => { const ok = store.remove(id); engine.state.delete(id); notifyProfilesChanged(); return ok; });
  ipcMain.handle('profiles:update', (_event, id, patch) => { const profile = store.update(id, patch || {}); notifyProfilesChanged(); return profile; });
  ipcMain.handle('profiles:login', (_event, id) => startLogin(id));
  ipcMain.handle('profiles:detect', async () => {
    const added = store.adoptWsl(await detectWslLogins());
    if (added) { await engine.refreshAll({ force: true }).catch(() => {}); notifyProfilesChanged(); }
    return added;
  });
  ipcMain.handle('profiles:refresh', async () => { await engine.refreshAll({ force: true }); notifyProfilesChanged(); });
  ipcMain.handle('app:settings', () => ({ autostart: app.isPackaged ? app.getLoginItemSettings().openAtLogin : settings.autostart, widgetVisible: settings.widgetVisible, platform: process.platform, version: app.getVersion() }));
  ipcMain.handle('app:set-setting', (_event, key, value) => {
    if (key === 'autostart') applyAutostart(Boolean(value));
    if (key === 'widgetVisible') setWidgetVisible(Boolean(value));
  });
  // A click on a "sign in" row in the widget asks for exactly that account's sign-in.
  ipcMain.on('widget:login', (_event, id) => startLogin(id));
}

app.whenReady().then(() => {
  if (process.platform === 'darwin') app.dock?.hide();
  const userData = app.getPath('userData');
  settingsFile = path.join(userData, 'settings.json');
  loadSettings();
  // Keep the login item pointing at this install (it moves when the app is updated or reinstalled).
  if (app.isPackaged && settings.autostart) app.setLoginItemSettings({ openAtLogin: true });
  store = new ProfileStore(path.join(userData, 'profiles.json'), path.join(userData, 'profiles'));
  store.ensureDefaults();
  if (!settings.wslScanned) {
    // Once: pick up Claude/Codex logins that live inside WSL. Later scans are on request (settings window).
    settings.wslScanned = true; saveSettings();
    detectWslLogins().then(found => { if (store.adoptWsl(found)) engine.refreshAll({ force: true }).catch(() => {}).finally(notifyProfilesChanged); }).catch(() => {});
  }
  engine = new Engine({
    store,
    fetchers: { claude: fetchClaude, codex: fetchCodex, antigravity: profile => fetchAntigravity(profile) }
  });
  engine.on('update', pushRows);
  log(`start v${app.getVersion()} ${process.platform}`);
  registerIpc();
  createWidget();
  buildTray();

  engine.refreshAll({ force: true }).catch(() => { /* shown as an error row */ });
  setInterval(() => engine.refreshAll().catch(() => { /* retried next round */ }), REFRESH_LOOP_MS);
  setInterval(() => {
    // The window clock moves continuously (the pace marker), and a reset must not wait for the poll.
    pushRows();
    if (hasExpiredReading(engine.getSnapshots())) engine.refreshAll({ force: true }).catch(() => { /* retried */ });
  }, CLOCK_MS);
  setInterval(() => {
    // If the widget window ever disappears (crash, display change), bring it back instead of leaving nothing.
    if (!widget && settings.widgetVisible) { log('rebuilding widget window'); createWidget(); }
    keepOnTop();
  }, 2000);
  setInterval(pollHover, 80);
  setInterval(() => { if (loginWatch.size) watchLogins(); }, 8000);
  powerMonitor.on('resume', () => { log('resume'); engine.refreshAll({ force: true }).catch(() => { /* retried */ }); });
  powerMonitor.on('shutdown', () => log('system shutdown'));
  screen.on('display-metrics-changed', () => { if (widget) widget.setPosition(...Object.values(visiblePosition(settings.position))); });
});

app.on('second-instance', openSettings);
app.on('before-quit', () => log('quit requested'));
app.on('child-process-gone', (_event, details) => log(`child process gone: ${details.type} ${details.reason}`));
app.on('window-all-closed', event => event.preventDefault());
