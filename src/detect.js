'use strict';
// Windows only: a Claude or Codex login can live inside a WSL distro, where the Windows CLI never
// sees it. Reading \\wsl.localhost\<distro>\home\<user> finds those logins so they can be shown
// as their own accounts. Touching that share starts the distro, so this runs on first launch and
// on request, never on a timer.
const fs = require('fs');
const { execFile } = require('child_process');

const SAFE = /^[A-Za-z0-9._-]+$/; // distro and user names end up in a command line

function listDistros(run = execFile) {
  return new Promise(resolve => {
    run('wsl.exe', ['-l', '-q'], { encoding: 'buffer', windowsHide: true, timeout: 15_000 }, (error, stdout) => {
      if (error || !stdout) return resolve([]);
      // wsl.exe prints UTF-16LE.
      const text = Buffer.isBuffer(stdout) ? stdout.toString('utf16le') : String(stdout);
      resolve(text.replace(/\0/g, '').split(/\r?\n/).map(s => s.replace(/\(.*\)/, '').trim()).filter(s => SAFE.test(s)));
    });
  });
}

const LOGINS = [
  { provider: 'claude', file: '.claude/.credentials.json', dir: '.claude' },
  { provider: 'codex', file: '.codex/auth.json', dir: '.codex' }
];

/** [{ provider, distro, user, home }] — `home` is a UNC path the Windows side can read and write. */
async function detectWslLogins({ distros, fsImpl = fs, platform = process.platform } = {}) {
  if (platform !== 'win32') return [];
  const found = [];
  for (const distro of distros || await listDistros()) {
    if (!SAFE.test(distro)) continue;
    const root = `\\\\wsl.localhost\\${distro}\\home`;
    let users = [];
    try { users = fsImpl.readdirSync(root); } catch { continue; }
    for (const user of users) {
      if (!SAFE.test(user)) continue;
      for (const login of LOGINS) {
        const home = `${root}\\${user}\\${login.dir}`;
        try { if (fsImpl.existsSync(`${root}\\${user}\\${login.file.replace(/\//g, '\\')}`)) found.push({ provider: login.provider, distro, user, home }); } catch { /* not readable */ }
      }
    }
  }
  return found;
}

module.exports = { detectWslLogins, listDistros };
