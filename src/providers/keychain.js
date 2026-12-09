'use strict';
// macOS only: Claude Code keeps its login in the login keychain instead of a file.
const { execFile } = require('child_process');
const crypto = require('crypto');
const os = require('os');

const SERVICE = 'Claude Code-credentials';

// Claude Code suffixes the service with a short hash of CLAUDE_CONFIG_DIR when one is set.
function serviceName(configDir, isDefaultDir) {
  if (isDefaultDir || !configDir) return SERVICE;
  return `${SERVICE}-${crypto.createHash('sha256').update(configDir).digest('hex').slice(0, 8)}`;
}

function run(args) {
  return new Promise((resolve, reject) => {
    execFile('security', args, { timeout: 8000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

async function readKeychain(service) {
  if (process.platform !== 'darwin') return null;
  try { return (await run(['find-generic-password', '-s', service, '-w'])).trim() || null; } catch { return null; }
}

async function writeKeychain(service, json) {
  if (process.platform !== 'darwin') return false;
  try { await run(['add-generic-password', '-U', '-a', os.userInfo().username, '-s', service, '-w', json]); return true; } catch { return false; }
}

module.exports = { serviceName, readKeychain, writeKeychain };
