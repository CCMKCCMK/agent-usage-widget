'use strict';
// Accounts ("profiles"). An isolated profile owns a private config directory (CLAUDE_CONFIG_DIR /
// CODEX_HOME) so its login never touches any other account on the machine; a system profile
// simply reads the login the CLI already has in its default directory.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PALETTE = ['#f0a07a', '#b2a8ff', '#78c4ff', '#74e2be', '#ffce70', '#ff96c8'];
const PROVIDERS = ['claude', 'codex'];

const defaultHome = provider => path.join(os.homedir(), provider === 'claude' ? '.claude' : '.codex');

class ProfileStore {
  constructor(file, profilesDir) {
    this.file = file;
    this.profilesDir = profilesDir;
    this.profiles = [];
    this.ignored = []; // WSL logins the user deleted, so detection does not bring them back
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(saved.profiles)) this.profiles = saved.profiles;
      if (Array.isArray(saved.ignored)) this.ignored = saved.ignored;
    } catch { /* first run */ }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ profiles: this.profiles, ignored: this.ignored }, null, 2));
  }

  list() { return this.profiles.map(p => ({ ...p })); }
  get(id) { return this.profiles.find(p => p.id === id) || null; }

  nextHue() {
    const used = new Set(this.profiles.flatMap(p => [p.hue, p.hue2]).filter(Boolean));
    return PALETTE.find(hue => !used.has(hue)) || PALETTE[this.profiles.length % PALETTE.length];
  }

  /** First run: adopt the logins already on this machine and watch Antigravity. */
  ensureDefaults(detect = {}) {
    const has = kind => this.profiles.some(p => p.kind === kind);
    const exists = detect.exists || (file => fs.existsSync(file));
    let changed = false;
    if (!has('system:claude') && (detect.claude ?? exists(path.join(defaultHome('claude'), '.credentials.json')) ?? false)) {
      this.profiles.push({ id: 'claude-system', provider: 'claude', kind: 'system:claude', label: '', home: defaultHome('claude'), hue: this.nextHue(), visible: true }); changed = true;
    }
    if (!has('system:codex') && (detect.codex ?? exists(path.join(defaultHome('codex'), 'auth.json')))) {
      this.profiles.push({ id: 'codex-system', provider: 'codex', kind: 'system:codex', label: '', home: defaultHome('codex'), hue: this.nextHue(), visible: true }); changed = true;
    }
    if (!this.profiles.some(p => p.provider === 'antigravity')) {
      const hue = this.nextHue();
      this.profiles.push({ id: 'antigravity', provider: 'antigravity', kind: 'auto', label: '', home: null, hue, hue2: this.nextHueAfter(hue), visible: true }); changed = true;
    }
    if (changed) this.save();
    return changed;
  }

  /** Adopts logins found inside WSL (see detect.js). Returns how many accounts were added. */
  adoptWsl(found) {
    let added = 0;
    for (const item of found) {
      const id = `${item.provider}-wsl-${item.distro}-${item.user}`;
      if (this.get(id) || (this.ignored || []).includes(id)) continue;
      this.profiles.push({ id, provider: item.provider, kind: 'system:wsl', label: '', home: item.home, wsl: { distro: item.distro, user: item.user }, hue: this.nextHue(), visible: true });
      added++;
    }
    if (added) { this.sort(); this.save(); }
    return added;
  }

  nextHueAfter(taken) {
    const used = new Set([...this.profiles.flatMap(p => [p.hue, p.hue2]), taken].filter(Boolean));
    return PALETTE.find(hue => !used.has(hue)) || PALETTE[(PALETTE.indexOf(taken) + 1) % PALETTE.length];
  }

  /** A new account with its own isolated login directory. */
  add(provider, label = '') {
    if (!PROVIDERS.includes(provider)) throw new Error(`unknown provider: ${provider}`);
    const id = `${provider}-${crypto.randomBytes(3).toString('hex')}`;
    const home = path.join(this.profilesDir, id);
    fs.mkdirSync(home, { recursive: true });
    const profile = { id, provider, kind: 'isolated', label: String(label).trim().slice(0, 24), home, hue: this.nextHue(), visible: true };
    // Fixed display order: Claude accounts, then Codex, then Antigravity.
    this.profiles.push(profile);
    this.sort();
    this.save();
    return { ...profile };
  }

  sort() {
    const rank = { claude: 0, codex: 1, antigravity: 2 };
    this.profiles = this.profiles.map((p, index) => ({ p, index })).sort((a, b) => rank[a.p.provider] - rank[b.p.provider] || a.index - b.index).map(x => x.p);
  }

  update(id, patch) {
    const profile = this.get(id);
    if (!profile) return null;
    if (typeof patch.label === 'string') profile.label = patch.label.trim().slice(0, 24);
    if (typeof patch.visible === 'boolean') profile.visible = patch.visible;
    if (typeof patch.email === 'string' || patch.email === null) profile.email = patch.email;
    this.save();
    return { ...profile };
  }

  /** Removes the account. An isolated one also loses its private login directory. */
  remove(id) {
    const profile = this.get(id);
    if (!profile || profile.kind === 'auto') return false;
    this.profiles = this.profiles.filter(p => p.id !== id);
    if (profile.kind === 'system:wsl') this.ignored.push(id);
    if (profile.kind === 'isolated' && profile.home && path.resolve(profile.home).startsWith(path.resolve(this.profilesDir) + path.sep)) {
      fs.rmSync(profile.home, { recursive: true, force: true });
    }
    this.save();
    return true;
  }
}

// "school" for me@school.edu, "example" for x@example.com: what tells two logins apart at a glance.
function shortName(profile) {
  if (profile.label) return profile.label;
  const email = profile.email;
  if (!email) return '';
  const domain = (email.split('@')[1] || '').split('.')[0];
  return domain || email.split('@')[0];
}

module.exports = { ProfileStore, PALETTE, defaultHome, shortName };
