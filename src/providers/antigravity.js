'use strict';
// Antigravity runs a local language server for whoever is signed in to the IDE / agy CLI. Its
// GetUserStatus call lists the model quotas of that account: one pool for the Gemini models and
// one shared by the Claude / GPT models. There is no account to choose here: it follows the IDE.
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');

const PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const PROCESS_PATTERN = /language_server|antigravity|(^|[\\/\s])agy(\.exe)?(\s|$)/i;
const BODY = JSON.stringify({ metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' } });

const POOLS = [
  { id: 'gemini', name: 'Antigravity · Gemini', label: '模型额度', matches: label => !/claude|gpt|openai/i.test(label) },
  { id: 'claude', name: 'Antigravity · Claude', label: '模型额度', matches: label => /claude|gpt|openai/i.test(label) }
];

// GetUserStatus result -> { email, plan, pools: [{ id, name, windows }] } (pools that have models only).
function parseUserStatus(status) {
  const user = status?.userStatus;
  if (!user) return null;
  const configs = user.cascadeModelConfigData?.clientModelConfigs || [];
  const pools = [];
  for (const pool of POOLS) {
    const quotas = configs.filter(c => pool.matches(String(c.label || '')) && c.quotaInfo)
      .map(c => ({ fraction: Number.isFinite(c.quotaInfo.remainingFraction) ? c.quotaInfo.remainingFraction : 1, reset: Date.parse(c.quotaInfo.resetTime) }));
    if (!quotas.length) continue;
    // The tightest model is the one that stops work first.
    const tight = quotas.reduce((a, b) => (b.fraction < a.fraction || (b.fraction === a.fraction && b.reset < a.reset) ? b : a));
    pools.push({
      id: pool.id, name: pool.name,
      windows: [{
        key: `quota:${pool.id}`, label: pool.label, windowMinutes: null,
        usedPercent: Math.round((1 - Math.max(0, Math.min(1, tight.fraction))) * 100),
        resetsAt: Number.isFinite(tight.reset) ? Math.floor(tight.reset / 1000) : null
      }]
    });
  }
  return { email: user.email || null, plan: user.planStatus?.planInfo?.planName || null, pools };
}

function run(file, args) {
  return new Promise(resolve => execFile(file, args, { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout) => resolve(error ? '' : String(stdout))));
}

// Processes that might be the language server, each with the TCP ports it listens on.
async function findCandidates() {
  if (process.platform === 'win32') {
    const script = "$p = Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine; " +
      "$l = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object OwningProcess,LocalPort; " +
      "@{ p = @($p); l = @($l) } | ConvertTo-Json -Compress -Depth 4";
    let data;
    try { data = JSON.parse(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])); } catch { return []; }
    return mergeCandidates((data.p || []).map(x => ({ pid: x.ProcessId, command: `${x.Name} ${x.CommandLine || ''}` })), (data.l || []).map(x => ({ pid: x.OwningProcess, port: x.LocalPort })));
  }
  const ps = await run('ps', ['-axo', 'pid=,command=']);
  const lsof = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pn']);
  const processes = ps.split('\n').map(line => /^\s*(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(m => ({ pid: Number(m[1]), command: m[2] }));
  const listeners = [];
  let pid = null;
  for (const line of lsof.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== null) { const port = /:(\d+)$/.exec(line); if (port) listeners.push({ pid, port: Number(port[1]) }); }
  }
  return mergeCandidates(processes, listeners);
}

function mergeCandidates(processes, listeners) {
  const result = [];
  for (const process of processes) {
    if (!PROCESS_PATTERN.test(process.command)) continue;
    const ports = listeners.filter(l => l.pid === process.pid).map(l => l.port);
    if (!ports.length) continue;
    result.push({ pid: process.pid, ports, csrf: /--csrf_token[= ]+([\w-]+)/.exec(process.command)?.[1] || null });
  }
  return result;
}

function post(scheme, port, csrf, timeoutMs) {
  return new Promise(resolve => {
    const client = scheme === 'https' ? https : http;
    const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(BODY), 'connect-protocol-version': '1' };
    if (csrf) headers['x-codeium-csrf-token'] = csrf;
    const request = client.request({ host: '127.0.0.1', port, path: PATH, method: 'POST', headers, rejectUnauthorized: false, timeout: timeoutMs }, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => { try { resolve(response.statusCode === 200 ? JSON.parse(text) : null); } catch { resolve(null); } });
    });
    request.on('error', () => resolve(null));
    request.on('timeout', () => { request.destroy(); resolve(null); });
    request.end(BODY);
  });
}

let lastEndpoint = null;

async function readUserStatus({ timeoutMs = 2500 } = {}) {
  if (lastEndpoint) {
    const again = await post(lastEndpoint.scheme, lastEndpoint.port, lastEndpoint.csrf, timeoutMs);
    if (again?.userStatus) return again;
    lastEndpoint = null;
  }
  for (const candidate of await findCandidates()) {
    for (const port of candidate.ports) {
      for (const scheme of ['https', 'http']) {
        const status = await post(scheme, port, candidate.csrf, timeoutMs);
        if (status?.userStatus) { lastEndpoint = { scheme, port, csrf: candidate.csrf }; return status; }
      }
    }
  }
  return null;
}

/** Resolves to { email, snapshots: [...] } or { offline: true }; never throws. */
async function fetchAntigravity(profile, { read = readUserStatus, now = Date.now } = {}) {
  let status;
  try { status = await read(); } catch { status = null; }
  const parsed = status && parseUserStatus(status);
  if (!parsed || !parsed.pools.length) return { offline: true };
  return {
    email: parsed.email,
    snapshots: parsed.pools.map((pool, index) => ({
      id: `${profile.id}:${pool.id}`, provider: 'antigravity', name: pool.name, label: null, hue: index === 0 ? profile.hue : profile.hue2,
      state: 'ok', plan: parsed.plan, windows: pool.windows, updatedAt: now(), error: null
    }))
  };
}

module.exports = { fetchAntigravity, parseUserStatus, mergeCandidates, POOLS };
