# Agent Usage Widget

A self-contained floating widget for Windows, macOS and Linux that shows how much of your Claude, Codex
and Antigravity quota is left. It does not need the Windows bridge or a phone.

- **One ring per account**, fixed order, open-bottom design: arc length = quota left, white notch = where an
  even spend over the window says you should be, red stretch = overspent. The 5-hour session shows beside the
  weekly number.
- **Antigravity** adds two rings: the Gemini pool and the Claude/GPT pool. It reads the local Antigravity
  language server, so it follows whoever is signed in to the IDE / `agy`, and only works while that is running.
- **Click the ring** to open *Accounts & settings*: add an account, sign it in, rename, hide, delete.
- **Account isolation**: each added account gets its own directory (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`) under the
  app's data folder, so signing one in never touches another login on the machine. The *System* entries just
  read the logins `claude` / `codex` already have.
- Drag the ring to move it; right-click for the menu. It stays on top of the Windows taskbar and the macOS menu bar.

## Run

```

npm install
npm start
```

Needs the `claude` and `codex` command-line tools on your PATH to sign in (Codex usage is read through
`codex app-server`). `npm test` runs the unit tests; `npm run dist` builds an installer for the current OS
(CI builds all three).

## Notes

- macOS: Claude Code keeps its login in the Keychain, which the widget reads (and writes back when it refreshes
  a token). The first access may show a Keychain prompt. Builds are unsigned until a Developer ID is set up.
- Usage endpoints are the ones the official CLIs use; they are undocumented and may change.
