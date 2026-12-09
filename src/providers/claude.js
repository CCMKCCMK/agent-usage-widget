'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { serviceName, readKeychain, writeKeychain } = require('./keychain');

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile';
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const BETA = 'oauth-2025-04-20';

const KNOWN = [
  ['five_hour', '当前会话', 300],
  ['seven_day', '每周 · 所有模型', 10080],
  ['seven_day_opus', '每周 · Opus', 10080],
  ['seven_day_sonnet', '每周 · Sonnet', 10080]
];

function unixSeconds(value) {
  if (typeof value === 'number') return value > 1e11 ? Math.floor(value / 1000) : value;
  if (typeof value === 'string') { const t = Date.parse(value); return Number.isNaN(t) ? null : Math.floor(t / 1000); }
  return null;
}

function readWindow(window) {
  if (!window || typeof window !== 'object') return null;
  const utilization = typeof window.utilization === 'number' ? window.utilization : window.percent;
  if (typeof utilization !== 'number') return null;
  return { usedPercent: Math.max(0, Math.min(100, Math.floor(utilization))), resetsAt: unixSeconds(window.resets_at ?? window.resetsAt) };
}

function parseUsage(root) {
  const windows = [];
  if (!root || typeof root !== 'object') return windows;
  for (const [key, label, windowMinutes] of KNOWN) {
    const read = readWindow(root[key]);
    if (read) windows.push({ key, label, windowMinutes, ...read });
  }
  for (const list of [root.limits, root.model_scoped]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const name = item?.display_name ?? item?.displayName ?? item?.name ?? item?.scope?.model?.display_name ?? item?.scope?.model?.displayName;
      const read = readWindow(item?.limit && typeof item.limit === 'object' ? item.limit : item);
      if (!name || !read) continue;
      const label = `每周 · ${String(name).trim()}`;
      if (windows.some(w => w.label === label)) continue;
      windows.push({ key: `model:${String(name).trim().toLowerCase()}`, label, windowMinutes: 10080, ...read });
    }
  }
  return windows;
}

function parseCredentials(json) {
  let oauth;
  try { oauth = JSON.parse(json)?.claudeAiOauth; } catch { return null; }
  if (!oauth?.accessToken) return null;
  return {
    accessToken: oauth.accessToken, refreshToken: oauth.refreshToken || null,
    expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null,
    scopes: Array.isArray(oauth.scopes) ? oauth.scopes : [], plan: oauth.subscriptionType || null
  };
}

function mergeCredentials(json, accessToken, refreshToken, expiresAtMs) {
  const root = JSON.parse(json);
  if (!root.claudeAiOauth) throw new Error('no claudeAiOauth entry');
  root.claudeAiOauth.accessToken = accessToken;
  if (refreshToken) root.claudeAiOauth.refreshToken = refreshToken;
  root.claudeAiOauth.expiresAt = expiresAtMs;
  return JSON.stringify(root);
}

// Where this profile's login lives: a file under its config dir, or (macOS) the keychain.
function credentialSource(home) {
  const isDefault = path.resolve(home) === path.resolve(path.join(os.homedir(), '.claude'));
  return { file: path.join(home, '.credentials.json'), service: serviceName(home, isDefault) };
}

async function loadCredentials(source) {
  try {
    const json = fs.readFileSync(source.file, 'utf8');
    const credentials = parseCredentials(json);
    if (credentials) return { json, credentials, from: 'file' };
  } catch { /* fall through to the keychain */ }
  const json = await readKeychain(source.service);
  const credentials = json && parseCredentials(json);
  return credentials ? { json, credentials, from: 'keychain' } : null;
}

async function saveCredentials(source, loaded, accessToken, refreshToken, expiresAtMs) {
  const merged = mergeCredentials(loaded.json, accessToken, refreshToken, expiresAtMs);
  if (loaded.from === 'file') { fs.writeFileSync(source.file, merged); return true; }
  return writeKeychain(source.service, merged);
}

async function refresh(source, loaded, fetchImpl, nowMs) {
  const { credentials } = loaded;
  if (!credentials.refreshToken) return { needsLogin: true };
  const body = { grant_type: 'refresh_token', refresh_token: credentials.refreshToken, client_id: CLIENT_ID };
  if (credentials.scopes.length) body.scope = credentials.scopes.join(' ');
  const response = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (response.status === 400 || response.status === 401) return { needsLogin: true };
  if (!response.ok) throw new Error(`token endpoint ${response.status}`);
  const data = await response.json();
  if (!data.access_token) throw new Error('token response has no access token');
  const expiresAt = nowMs + (data.expires_in > 0 ? data.expires_in : 3600) * 1000;
  // The refresh token rotates: if the new one cannot be written back, the CLI's login would break too.
  const saved = await saveCredentials(source, loaded, data.access_token, data.refresh_token, expiresAt);
  if (!saved) return { unsaved: true };
  return { credentials: { ...credentials, accessToken: data.access_token, refreshToken: data.refresh_token || credentials.refreshToken, expiresAt } };
}

function api(url, token, fetchImpl) {
  return fetchImpl(url, { headers: { authorization: `Bearer ${token}`, 'anthropic-beta': BETA, accept: 'application/json' } });
}

/** Reads one Claude login's usage. Resolves to { snapshot, email }, never throws. */
async function fetchClaude(profile, { fetchImpl = fetch, now = Date.now } = {}) {
  const base = { provider: 'claude', name: 'Claude' };
  const needsLogin = (error) => ({ snapshot: { ...base, state: 'needsLogin', windows: [], error, hint: '点击悬浮图标，登录这个 Claude 账号。' } });
  try {
    const source = credentialSource(profile.home);
    const loaded = await loadCredentials(source);
    if (!loaded) return needsLogin('尚未登录 Claude。');
    let { credentials } = loaded;
    if (credentials.expiresAt && credentials.expiresAt - now() < 60_000) {
      const renewed = await refresh(source, loaded, fetchImpl, now());
      if (renewed.needsLogin) return needsLogin('Claude 登录已过期，需要重新登录。');
      if (renewed.unsaved) return { snapshot: { ...base, state: 'error', windows: [], error: '登录已刷新但无法保存，请在 Claude Code 里用一次来续期。' } };
      credentials = renewed.credentials;
    }
    const response = await api(USAGE_URL, credentials.accessToken, fetchImpl);
    if (response.status === 401 || response.status === 403) return needsLogin('Claude 登录已失效或没有读取用量的权限。');
    if (response.status === 429) return { snapshot: { ...base, state: 'error', windows: [], error: 'Claude 用量接口暂时限流，稍后自动重试。' }, rateLimited: true };
    if (!response.ok) return { snapshot: { ...base, state: 'error', windows: [], error: `Claude 用量接口返回 ${response.status}。` } };
    const windows = parseUsage(await response.json());
    let email = null;
    try {
      const who = await api(PROFILE_URL, credentials.accessToken, fetchImpl);
      if (who.ok) email = (await who.json())?.account?.email || null;
    } catch { /* names are a convenience */ }
    return {
      email,
      snapshot: { ...base, state: windows.length ? 'ok' : 'error', plan: credentials.plan, windows, updatedAt: now(), error: windows.length ? null : 'Claude 没有返回用量窗口。' }
    };
  } catch (error) {
    return { snapshot: { ...base, state: 'error', windows: [], error: `读取 Claude 用量失败：${error.message}` } };
  }
}

module.exports = { fetchClaude, parseUsage, parseCredentials, mergeCredentials, credentialSource, CLIENT_ID };
