'use strict';
const { EventEmitter } = require('events');
const { shortName } = require('./profiles');

const MIN_GAP_MS = { claude: 5 * 60_000, codex: 2 * 60_000, antigravity: 30_000 };
const RATE_LIMIT_BACKOFF_MS = 10 * 60_000;
const STALE_AFTER_MS = 30 * 60_000;

// Keeps one reading per account, refreshes each at its own pace and tells the UI when anything
// changed. The fetchers are injected, so this runs the same against real providers and in tests.
class Engine extends EventEmitter {
  constructor({ store, fetchers, now = Date.now }) {
    super();
    this.store = store;
    this.fetchers = fetchers;
    this.now = now;
    this.state = new Map(); // profile id -> { snapshots, lastFetch, backoffUntil, offline, busy }
  }

  entry(id) {
    if (!this.state.has(id)) this.state.set(id, { snapshots: [], lastFetch: 0, backoffUntil: 0, offline: false, busy: false });
    return this.state.get(id);
  }

  /** Every account's current readings in the fixed display order. */
  getSnapshots() {
    const result = [];
    for (const profile of this.store.list()) {
      const entry = this.entry(profile.id);
      for (const snapshot of entry.snapshots) {
        const stale = snapshot.state === 'ok' && snapshot.updatedAt && this.now() - snapshot.updatedAt > STALE_AFTER_MS;
        result.push({
          ...snapshot, profileId: profile.id, visible: profile.visible !== false,
          label: snapshot.provider === 'antigravity' ? null : shortName(profile) || null,
          state: stale ? 'stale' : snapshot.state, hue: snapshot.hue || profile.hue
        });
      }
    }
    return result;
  }

  /** What the settings window shows for one account. */
  status(profileId) {
    const profile = this.store.get(profileId);
    const entry = this.entry(profileId);
    if (!profile) return null;
    if (profile.provider === 'antigravity') {
      return entry.offline && !entry.snapshots.length
        ? { state: 'error', text: '没有检测到运行中的 Antigravity（打开 IDE 或 agy 后会自动出现）。' }
        : { state: entry.snapshots.length ? 'ok' : 'checking', text: entry.snapshots.length ? '跟随 Antigravity 当前登录的账号' : '正在读取…' };
    }
    const first = entry.snapshots[0];
    if (!first) return { state: 'checking', text: '正在读取…' };
    return { state: first.state, text: first.state === 'ok' ? `${first.plan ? `${first.plan} · ` : ''}已连接` : (first.error || '') + (first.hint ? ` ${first.hint}` : '') };
  }

  async refreshProfile(profile, { force = false } = {}) {
    const entry = this.entry(profile.id);
    const now = this.now();
    const gap = MIN_GAP_MS[profile.provider] ?? 60_000;
    if (entry.busy || (!force && now - entry.lastFetch < gap) || (!force && now < entry.backoffUntil)) return false;
    const fetcher = this.fetchers[profile.provider];
    if (!fetcher) return false;
    entry.busy = true;
    try {
      const result = await fetcher(profile);
      entry.lastFetch = this.now();
      if (result.rateLimited) entry.backoffUntil = this.now() + RATE_LIMIT_BACKOFF_MS;
      if (result.offline) {
        entry.offline = true;
        entry.snapshots = entry.snapshots.map(s => ({ ...s, state: s.state === 'ok' ? 'stale' : s.state }));
      } else {
        entry.offline = false;
        const incoming = result.snapshots || [{ ...result.snapshot, id: profile.id }];
        // A failed fetch must not wipe a good reading: keep it, flagged stale, with the reason.
        entry.snapshots = incoming.map(next => {
          const previous = entry.snapshots.find(s => s.id === next.id);
          return next.state === 'error' && previous?.windows?.length ? { ...previous, state: 'stale', error: next.error } : next;
        });
      }
      if (result.email && result.email !== profile.email) this.store.update(profile.id, { email: result.email });
      this.emit('update', this.getSnapshots());
      return true;
    } finally {
      entry.busy = false;
    }
  }

  async refreshAll(options = {}) {
    await Promise.all(this.store.list().map(profile => this.refreshProfile(profile, options).catch(() => false)));
  }
}

module.exports = { Engine, MIN_GAP_MS, STALE_AFTER_MS };
