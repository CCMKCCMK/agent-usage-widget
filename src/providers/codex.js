'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function windowOf(key, label, raw) {
  if (!raw || typeof raw.usedPercent !== 'number') return null;
  const minutes = Number.isFinite(raw.windowDurationMins) ? raw.windowDurationMins : null;
  return {
    key, windowMinutes: minutes, usedPercent: Math.max(0, Math.min(100, Math.round(raw.usedPercent))),
    resetsAt: Number.isFinite(raw.resetsAt) ? raw.resetsAt : null,
    label: minutes === 300 ? '当前会话' : minutes === 10080 ? '每周' : label
  };
}

// `account/rateLimits/read` result -> { plan, windows }.
function parseRateLimits(result) {
  const byId = result?.rateLimitsByLimitId;
  const entries = byId && typeof byId === 'object' && Object.keys(byId).length ? Object.entries(byId) : result?.rateLimits ? [['codex', result.rateLimits]] : [];
  const windows = [];
  let plan = null;
  for (const [id, limit] of entries) {
    plan = plan || limit.planType || null;
    // Extra per-model limits (anything but the main "codex" pool) are named after their id.
    const prefix = id === 'codex' ? '' : `${id}:`;
    for (const name of ['primary', 'secondary']) {
      const w = windowOf(`${prefix}${name}`, name === 'primary' ? '短周期' : '长周期', limit[name]);
      if (w) windows.push(prefix ? { ...w, label: `${id} · ${w.label}` } : w);
    }
  }
  return { plan, windows };
}

function readEmail(home) {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'));
    const payload = auth?.tokens?.id_token?.split('.')[1];
    return payload ? JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).email || null : null;
  } catch { return null; }
}

function hasLogin(home) {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'));
    return Boolean(auth?.tokens?.access_token || auth?.OPENAI_API_KEY);
  } catch { return false; }
}

function rateLimitsViaAppServer(home, { timeoutMs = 20_000 } = {}) {
  return new Promise((resolve, reject) => {
    // CODEX_HOME is what isolates this login from every other one.
    const windows = process.platform === 'win32';
    // On Windows codex is a .cmd shim, which only runs through a shell (one fixed command string).
    const child = spawn(windows ? 'codex app-server' : 'codex', windows ? [] : ['app-server'], {
      env: { ...process.env, CODEX_HOME: home }, shell: windows, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
    });
    let done = false;
    let buffer = '';
    let timer;
    const finish = (error, value) => {
      if (done) return;
      done = true; clearTimeout(timer); child.kill();
      if (error) reject(error); else resolve(value);
    };
    timer = setTimeout(() => finish(new Error('codex app-server timed out')), timeoutMs);
    const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.on('error', error => finish(error.code === 'ENOENT' ? Object.assign(new Error('没有找到 codex 命令行工具'), { code: 'ENOENT' }) : error));
    child.on('exit', () => finish(Object.assign(new Error('codex 命令行工具没有启动成功'), { code: 'ENOENT' })));
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read', params: {} }); }
        if (message.id === 2) finish(message.error ? new Error(message.error.message || 'rateLimits failed') : null, message.result);
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-usage-widget', title: 'Agent Usage Widget', version: '0.1.0' } } });
  });
}

/** Reads one Codex login's usage. Resolves to { snapshot, email }, never throws. */
async function fetchCodex(profile, { read = rateLimitsViaAppServer, now = Date.now } = {}) {
  const base = { provider: 'codex', name: 'Codex' };
  if (!hasLogin(profile.home)) {
    return { snapshot: { ...base, state: 'needsLogin', windows: [], error: '尚未登录 Codex。', hint: '点击悬浮图标，登录这个 Codex 账号。' } };
  }
  const email = readEmail(profile.home);
  try {
    const { plan, windows } = parseRateLimits(await read(profile.home));
    return { email, snapshot: { ...base, state: windows.length ? 'ok' : 'error', plan, windows, updatedAt: now(), error: windows.length ? null : 'Codex 没有返回用量窗口。' } };
  } catch (error) {
    const missing = error.code === 'ENOENT';
    const loginProblem = !missing && /unauthorized|auth|login|token/i.test(error.message);
    return {
      email,
      snapshot: {
        ...base, state: loginProblem ? 'needsLogin' : 'error', windows: [],
        error: missing ? error.message : loginProblem ? 'Codex 登录已失效。' : `读取 Codex 用量失败：${error.message}`,
        hint: missing ? '请先安装 Codex CLI（npm i -g @openai/codex）。' : undefined
      }
    };
  }
}

module.exports = { fetchCodex, parseRateLimits, readEmail, hasLogin };
