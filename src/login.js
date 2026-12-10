'use strict';
// Opens a terminal that runs the CLI's own sign-in for one profile. The command line comes from a
// fixed template; the only per-account value is the config directory, passed as an environment
// variable (never spliced into a command string on Windows, and single-quoted elsewhere).
const { spawn } = require('child_process');

const COMMANDS = { claude: 'claude auth login', codex: 'codex login' };
const ENV_VARS = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };

const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
const appleScriptQuote = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** What to run to sign this profile in, or null when the provider has no sign-in (Antigravity). */
function loginPlan(profile, platform = process.platform, baseEnv = process.env) {
  const command = COMMANDS[profile.provider];
  if (!command) return null;
  if (profile.kind === 'system:wsl' && platform === 'win32' && profile.wsl) {
    // The login lives inside the distro, so sign in there. Distro and user names were validated when found.
    const { distro, user } = profile.wsl;
    if (!/^[A-Za-z0-9._-]+$/.test(distro) || !/^[A-Za-z0-9._-]+$/.test(user)) return null;
    return { file: 'cmd.exe', args: ['/c', `start "" wsl.exe -d ${distro} -u ${user} -- bash -lc "${command}"`], options: { env: { ...baseEnv }, detached: true, stdio: 'ignore', windowsVerbatimArguments: true, windowsHide: false } };
  }
  const isolated = profile.kind === 'isolated' && profile.home;
  const variable = ENV_VARS[profile.provider];
  const env = isolated ? { ...baseEnv, [variable]: profile.home } : { ...baseEnv };
  const options = { env, detached: true, stdio: 'ignore' };
  if (platform === 'win32') {
    return { file: 'cmd.exe', args: ['/c', `start "" cmd.exe /k ${command}`], options: { ...options, windowsVerbatimArguments: true, windowsHide: false } };
  }
  const line = `${isolated ? `${variable}=${shellQuote(profile.home)} ` : ''}${command}`;
  if (platform === 'darwin') {
    return { file: 'osascript', args: ['-e', `tell application "Terminal" to do script ${appleScriptQuote(line)}`, '-e', 'tell application "Terminal" to activate'], options };
  }
  return { file: 'x-terminal-emulator', args: ['-e', 'bash', '-lc', `${line}; exec bash`], options };
}

function launchLogin(profile, spawnImpl = spawn) {
  const plan = loginPlan(profile);
  if (!plan) return false;
  try {
    const child = spawnImpl(plan.file, plan.args, plan.options);
    child.on?.('error', () => { /* no terminal available */ });
    child.unref?.();
    return true;
  } catch { return false; }
}

module.exports = { loginPlan, launchLogin, COMMANDS };
