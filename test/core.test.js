'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { roll, computePace } = require('../src/core/pace');
const { gaugeRow, gaugeRows, hasExpiredReading } = require('../src/core/model');
const { parseUsage, parseCredentials, mergeCredentials, fetchClaude } = require('../src/providers/claude');
const { parseRateLimits, fetchCodex } = require('../src/providers/codex');
const { parseUserStatus, parseAgyUsage, fetchAntigravity, mergeCandidates } = require('../src/providers/antigravity');
const { ProfileStore, shortName } = require('../src/profiles');
const { loginPlan, launchLogin } = require('../src/login');
const { Engine } = require('../src/engine');
const Gauge = require('../renderer/gauge');

const WEEK = 10080;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'widget-test-'));

test('pace is the share of the window elapsed since its own reset', () => {
  const now = 1_000_000;
  const resetsAt = now + 3.5 * 86400; // half a week left
  const pace = computePace(30, resetsAt, WEEK, now);
  assert.equal(Math.round(pace.allowed), 50);
  assert.equal(pace.over, false);
  assert.equal(computePace(60, resetsAt, WEEK, now).over, true);
  assert.equal(computePace(10, now + 3600, 300, now), null); // the 5h session has no pace
});

test('a reading whose reset has passed rolls to a fresh window', () => {
  const now = 2_000_000;
  const rolled = roll(97, now - 60, WEEK, now);
  assert.equal(rolled.used, 0);
  assert.equal(rolled.resetsAt, now - 60 + WEEK * 60);
});

test('weekly window drives the ring, the session shows beside it, over-pace is flagged', () => {
  const now = 1_000_000;
  const row = gaugeRow({
    id: 'a', provider: 'claude', name: 'Claude', label: 'ucsd', hue: '#fff', state: 'ok',
    windows: [
      { key: 'five_hour', label: '会话', usedPercent: 40, resetsAt: now + 3600, windowMinutes: 300 },
      { key: 'seven_day', label: '每周', usedPercent: 80, resetsAt: now + 3.5 * 86400, windowMinutes: WEEK }
    ]
  }, now);
  assert.equal(row.remaining, 20);
  assert.equal(row.session, 60);
  assert.equal(row.over, true);
  assert.equal(Math.round(row.marker), 50);
  assert.equal(row.name, 'Claude · ucsd');
});

test('windows without a length (Antigravity pools) use the tightest quota and have no pace', () => {
  const row = gaugeRow({ id: 'x', provider: 'antigravity', name: 'Gemini', hue: '#0af', state: 'ok', windows: [{ key: 'q', label: '模型额度', usedPercent: 30, resetsAt: 5000, windowMinutes: null }] }, 100);
  assert.equal(row.remaining, 70);
  assert.equal(row.marker, null);
  assert.equal(row.over, false);
});

test('expired readings are detected', () => {
  assert.equal(hasExpiredReading([{ windows: [{ resetsAt: 100, windowMinutes: 300 }] }], 200), true);
  assert.equal(hasExpiredReading([{ windows: [{ resetsAt: 300, windowMinutes: 300 }] }], 200), false);
  assert.equal(hasExpiredReading([{ windows: [{ resetsAt: 100, windowMinutes: null }] }], 200), false);
});

test('Claude usage parsing: known windows, model buckets and credentials', () => {
  const windows = parseUsage({
    five_hour: { utilization: 12.9, resets_at: '2026-12-09T20:00:00Z' },
    seven_day: { utilization: 3, resets_at: '2026-12-14T00:00:00Z' },
    limits: [{ kind: 'weekly_scoped', percent: 7, resets_at: '2026-12-14T00:00:00Z', scope: { model: { display_name: 'Fable' } } }]
  });
  assert.deepEqual(windows.map(w => w.key), ['five_hour', 'seven_day', 'model:fable']);
  assert.equal(windows[0].usedPercent, 12);
  assert.equal(windows[0].windowMinutes, 300);
  const json = JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: 5, scopes: ['x'], subscriptionType: 'max' }, other: 1 });
  assert.equal(parseCredentials(json).plan, 'max');
  const merged = JSON.parse(mergeCredentials(json, 'a2', 'r2', 99));
  assert.equal(merged.claudeAiOauth.refreshToken, 'r2');
  assert.equal(merged.other, 1);
});

test('Claude fetch refreshes an expiring token, writes it back, then reads usage', async () => {
  const home = tmp();
  fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'old', refreshToken: 'r1', expiresAt: 1000, scopes: [] } }));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url.split('/').slice(-2).join('/'));
    if (url.includes('oauth/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 }) };
    if (url.includes('oauth/usage')) { assert.equal(init.headers.authorization, 'Bearer new'); return { ok: true, status: 200, json: async () => ({ seven_day: { utilization: 5, resets_at: 4_000_000_000 } }) }; }
    return { ok: true, status: 200, json: async () => ({ account: { email: 'a@school.edu' } }) };
  };
  const result = await fetchClaude({ home }, { fetchImpl, now: () => 2_000_000 });
  assert.equal(result.snapshot.state, 'ok');
  assert.equal(result.email, 'a@school.edu');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.credentials.json'), 'utf8')).claudeAiOauth.refreshToken, 'r2');
  assert.deepEqual(calls.slice(0, 2), ['oauth/token', 'oauth/usage']);
});

test('Claude fetch reports needsLogin for a missing login and a rejected refresh token', async () => {
  const empty = tmp();
  assert.equal((await fetchClaude({ home: empty })).snapshot.state, 'needsLogin');
  fs.writeFileSync(path.join(empty, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: 1 } }));
  const rejected = await fetchClaude({ home: empty }, { fetchImpl: async () => ({ ok: false, status: 400 }), now: () => 5_000_000 });
  assert.equal(rejected.snapshot.state, 'needsLogin');
});

test('Codex rate limits parse into session and weekly windows', () => {
  const { plan, windows } = parseRateLimits({ rateLimitsByLimitId: { codex: { planType: 'plus', primary: { usedPercent: 4, windowDurationMins: 300, resetsAt: 10 }, secondary: { usedPercent: 82, windowDurationMins: 10080, resetsAt: 20 } } } });
  assert.equal(plan, 'plus');
  assert.deepEqual(windows.map(w => [w.key, w.label, w.usedPercent]), [['primary', '当前会话', 4], ['secondary', '每周', 82]]);
});

test('Codex fetch: no login, missing CLI, success', async () => {
  const home = tmp();
  assert.equal((await fetchCodex({ home })).snapshot.state, 'needsLogin');
  const payload = { tokens: { access_token: 'x', id_token: `a.${Buffer.from(JSON.stringify({ email: 'c@example.com' })).toString('base64url')}.c` } };
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify(payload));
  const missing = await fetchCodex({ home }, { read: async () => { throw Object.assign(new Error('没有找到 codex 命令行工具'), { code: 'ENOENT' }); } });
  assert.equal(missing.snapshot.state, 'error');
  assert.match(missing.snapshot.hint, /Codex CLI/);
  const ok = await fetchCodex({ home }, { read: async () => ({ rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 9 } } }) });
  assert.equal(ok.snapshot.state, 'ok');
  assert.equal(ok.email, 'c@example.com');
});

const antigravityStatus = {
  userStatus: {
    email: 'g@example.com', planStatus: { planInfo: { planName: 'Pro' } },
    cascadeModelConfigData: {
      clientModelConfigs: [
        { label: 'Gemini 4 Neon (High)', quotaInfo: { remainingFraction: 0.9, resetTime: '2026-12-10T01:08:23Z' } },
        { label: 'Orchestrator (Neon)', quotaInfo: { remainingFraction: 0.6, resetTime: '2026-12-10T01:08:23Z' } },
        { label: 'Claude Opus 5.5 (High)', quotaInfo: { remainingFraction: 1, resetTime: '2026-12-10T01:11:02Z' } }
      ]
    }
  }
};

test('Antigravity splits the Gemini pool from the Claude/GPT pool and takes the tightest model', () => {
  const parsed = parseUserStatus(antigravityStatus);
  assert.deepEqual(parsed.pools.map(p => p.id), ['gemini', 'claude']);
  assert.equal(parsed.pools[0].windows[0].usedPercent, 40);
  assert.equal(parsed.pools[1].windows[0].usedPercent, 0);
  assert.equal(parsed.pools[0].windows[0].resetsAt, Date.parse('2026-12-10T01:08:23Z') / 1000);
  assert.equal(parseUserStatus({}), null);
});

test('Antigravity fetch builds one snapshot per pool, or reports offline', async () => {
  const profile = { id: 'antigravity', hue: '#aaa', hue2: '#bbb' };
  const ok = await fetchAntigravity(profile, { read: async () => antigravityStatus, readAgy: async () => null, now: () => 7 });
  assert.deepEqual(ok.snapshots.map(s => [s.id, s.hue]), [['antigravity:gemini', '#aaa'], ['antigravity:claude', '#bbb']]);
  assert.equal((await fetchAntigravity(profile, { read: async () => null, readAgy: async () => null })).offline, true);
});

test('Antigravity process discovery keeps only matching processes that listen', () => {
  const found = mergeCandidates(
    [{ pid: 1, command: 'agy.exe acp --worker --csrf_token abc-123' }, { pid: 2, command: 'chrome.exe' }, { pid: 3, command: 'language_server_macos_arm --x' }],
    [{ pid: 1, port: 5000 }, { pid: 2, port: 6000 }]
  );
  assert.deepEqual(found, [{ pid: 1, ports: [5000], csrf: 'abc-123' }]);
});

test('profiles: defaults, isolation directories, fixed order and removal', () => {
  const dir = tmp();
  const store = new ProfileStore(path.join(dir, 'profiles.json'), path.join(dir, 'profiles'));
  store.ensureDefaults({ claude: true, codex: true });
  assert.deepEqual(store.list().map(p => p.id), ['claude-system', 'codex-system', 'antigravity']);
  const added = store.add('claude', ' 学校 ');
  assert.equal(added.label, '学校');
  assert.ok(fs.existsSync(added.home));
  assert.deepEqual(store.list().map(p => p.provider), ['claude', 'claude', 'codex', 'antigravity']);
  assert.equal(new Set(store.list().flatMap(p => [p.hue, p.hue2]).filter(Boolean)).size, 5); // every ring has its own colour
  assert.equal(store.remove('antigravity'), false);
  assert.equal(store.remove(added.id), true);
  assert.equal(fs.existsSync(added.home), false);
  assert.equal(new ProfileStore(path.join(dir, 'profiles.json'), path.join(dir, 'profiles')).list().length, 3); // persisted
  assert.throws(() => store.add('kimi'));
});

test('profile names come from the label first, then the e-mail domain', () => {
  assert.equal(shortName({ label: '学校', email: 'a@school.edu' }), '学校');
  assert.equal(shortName({ email: 'me@school.edu' }), 'school');
  assert.equal(shortName({}), '');
});

test('login plans isolate an account through its own config directory', () => {
  const isolated = { provider: 'claude', kind: 'isolated', home: "/tmp/it's" };
  const win = loginPlan(isolated, 'win32', { PATH: 'x' });
  assert.equal(win.file, 'cmd.exe');
  assert.equal(win.options.env.CLAUDE_CONFIG_DIR, "/tmp/it's");
  assert.ok(!win.args.join(' ').includes("it's")); // the directory never enters the command text
  const mac = loginPlan(isolated, 'darwin', {});
  assert.match(mac.args[1], /CLAUDE_CONFIG_DIR='\/tmp\/it'\\\\''s' claude auth login/);
  const codex = loginPlan({ provider: 'codex', kind: 'isolated', home: 'C:\\h' }, 'linux', {});
  assert.equal(codex.options.env.CODEX_HOME, 'C:\\h');
  assert.match(codex.args[3], /^CODEX_HOME='C:\\h' codex login; exec bash$/);
  const system = loginPlan({ provider: 'claude', kind: 'system:claude', home: '/h/.claude' }, 'win32', { PATH: 'x' });
  assert.equal(system.options.env.CLAUDE_CONFIG_DIR, undefined); // the system login keeps the default directory
  assert.equal(loginPlan({ provider: 'antigravity' }), null);
  assert.equal(launchLogin({ provider: 'antigravity' }), false);
  let spawned;
  assert.equal(launchLogin(isolated, (file, args) => { spawned = file; return { on() {}, unref() {} }; }), true);
  assert.ok(spawned);
});

test('engine keeps a good reading when a refresh fails, and throttles per provider', async () => {
  const dir = tmp();
  const store = new ProfileStore(path.join(dir, 'p.json'), path.join(dir, 'profiles'));
  store.ensureDefaults({ claude: true, codex: false });
  let clock = 1_000_000_000_000;
  let mode = 'ok';
  let calls = 0;
  const engine = new Engine({
    store, now: () => clock,
    fetchers: {
      claude: async () => { calls++; return mode === 'ok' ? { email: 'a@school.edu', snapshot: { provider: 'claude', name: 'Claude', state: 'ok', updatedAt: clock, windows: [{ key: 'seven_day', label: 'w', usedPercent: 10, resetsAt: clock / 1000 + 86400, windowMinutes: WEEK }] } } : { snapshot: { provider: 'claude', name: 'Claude', state: 'error', windows: [], error: 'boom' } }; },
      antigravity: async () => ({ offline: true })
    }
  });
  await engine.refreshAll();
  assert.equal(engine.getSnapshots()[0].label, 'school'); // the account's e-mail names it
  await engine.refreshAll();
  assert.equal(calls, 1); // inside the 5 minute gap
  clock += 6 * 60_000; mode = 'fail';
  await engine.refreshAll();
  const [kept] = engine.getSnapshots();
  assert.equal(kept.state, 'stale');
  assert.equal(kept.windows.length, 1);
  assert.equal(engine.status('antigravity').state, 'error');
});

test('gauge markup: one ring per account, a red stretch only when over pace', () => {
  const base = { id: 'a', hue: '#f0a07a', remaining: 40, marker: 70, over: true, session: 10, needsLogin: false, name: 'Claude', resetsAt: null };
  const svg = Gauge.glyph([base, { ...base, id: 'b', hue: '#74e2be', over: false, marker: 20, session: null }]);
  assert.equal((svg.match(/#ff5a5f/g) || []).length >= 2, true); // red deficit + alert ring
  assert.equal((svg.match(/stroke="#74e2be"/g) || []).length, 1);
  assert.match(svg, />40</);
  assert.match(Gauge.glyph([]), />–</);
  assert.match(Gauge.rows([{ ...base, needsLogin: true, remaining: null, profileId: 'p1' }], 0), /data-login="p1"/);
  assert.equal(Gauge.rows([{ ...base, name: '<script>' }], 0).includes('<script>'), false);
});

test('WSL logins are found per distro and user, and adopted once as their own accounts', async () => {
  const { detectWslLogins } = require('../src/detect');
  const root = String.raw`\\wsl.localhost\Ubuntu\home`;
  const files = new Set([String.raw`\\wsl.localhost\Ubuntu\home\cwc\.claude\.credentials.json`]);
  const fsImpl = {
    readdirSync: dir => { if (dir === root) return ['cwc', 'bad name']; throw new Error('no such distro'); },
    existsSync: file => files.has(file)
  };
  const found = await detectWslLogins({ distros: ['Ubuntu', 'gone', 'bad;name'], fsImpl, platform: 'win32' });
  assert.deepEqual(found.map(f => [f.provider, f.distro, f.user]), [['claude', 'Ubuntu', 'cwc']]);
  assert.deepEqual(await detectWslLogins({ distros: ['Ubuntu'], fsImpl, platform: 'darwin' }), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsl-'));
  const store = new ProfileStore(path.join(dir, 'p.json'), path.join(dir, 'profiles'));
  assert.equal(store.adoptWsl(found), 1);
  assert.equal(store.adoptWsl(found), 0); // not duplicated
  const wsl = store.list().find(p => p.kind === 'system:wsl');
  assert.equal(wsl.home, String.raw`\\wsl.localhost\Ubuntu\home\cwc\.claude`);
  store.remove(wsl.id);
  assert.equal(store.adoptWsl(found), 0); // a deleted one stays deleted
  const plan = loginPlan({ provider: 'claude', kind: 'system:wsl', home: wsl.home, wsl: { distro: 'Ubuntu', user: 'cwc' } }, 'win32', {});
  assert.match(plan.args[1], /wsl\.exe -d Ubuntu -u cwc -- bash -lc "claude auth login"/);
  assert.equal(loginPlan({ provider: 'claude', kind: 'system:wsl', wsl: { distro: 'a b', user: 'x' } }, 'win32', {}), null);
});

test('agy usage: a weekly and a 5-hour window per group, each with its own reset', async () => {
  const sample = { command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.975918710231781, reset_time: '2026-12-16T20:08:23Z' },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-12-11T08:32:27Z' }] },
    { name: 'Claude and GPT models', buckets: [
      { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.4, reset_time: '2026-12-18T03:32:27Z' },
      { id: '3p-5h', window: '5h', remaining_fraction: 0, reset_time: '2026-12-11T08:32:27Z' }] }] } } };
  const parsed = parseAgyUsage(JSON.stringify(sample));
  assert.deepEqual(parsed.pools.map(p => p.id), ['gemini', 'claude']);
  const [gemini, claude] = parsed.pools;
  assert.deepEqual(gemini.windows.map(w => [w.key, w.usedPercent, w.windowMinutes]), [['seven_day', 2, 10080], ['five_hour', 0, 300]]);
  assert.equal(gemini.windows[0].resetsAt, Date.parse('2026-12-16T20:08:23Z') / 1000);
  assert.deepEqual(claude.windows.map(w => w.usedPercent), [60, 100]);
  assert.equal(parseAgyUsage('not json'), null);
  const result = await fetchAntigravity({ id: 'a', hue: '#1', hue2: '#2' }, { readAgy: async () => parsed, read: async () => null, now: () => 1 });
  assert.equal(result.snapshots.length, 2);
  assert.equal(result.snapshots[0].windows.length, 2);
});
