# Agent Usage Widget

A small floating widget that shows how much of your **Claude**, **Codex** and **Antigravity** quota is
left — on Windows, macOS and Linux. Nothing to host, no server, no account with us: it reads your own
logins on your own machine.

## Download

Get the installer for your system from the [latest release](../../releases/latest):

| System | File |
| --- | --- |
| Windows | `Agent Usage Widget Setup x.y.z.exe` (installer) or the portable `.exe` |
| macOS, Apple Silicon (M1 and later) | `…-arm64.dmg` |
| macOS, Intel | `….dmg` without `arm64` |
| Linux | `.AppImage` |

The builds are not code-signed. **macOS:** open the `.dmg`, drag the app to Applications, then
right-click it and choose **Open** the first time. **Windows:** if SmartScreen warns, choose
*More info → Run anyway*.

## Using it

- One ring per account. The arc is how much quota is **left**. The white notch is where an even spend
  across the window would put you; if the arc ends past it, you are spending too fast and the overspent part
  turns red. The 5-hour session is shown next to the weekly number.
- **Hover** the ring to see every account with its reset time. **Drag** it to move it.
  **Click** it to open *Accounts & settings*; right-click or use the tray icon for the menu.
- **Start at login** is a switch in settings.

### Signing in and adding accounts

Open settings and use the buttons at the bottom to add a Claude or Codex account. A terminal opens
with that tool's own sign-in; finish it in the browser and the ring appears. You need the
[`claude`](https://docs.claude.com/en/docs/claude-code) and/or [`codex`](https://github.com/openai/codex)
command-line tools installed to sign in.

Logins already on your machine are picked up automatically. On Windows, logins that live inside **WSL** are
found too (press *检测 WSL 登录 / Detect WSL logins* to scan again).

### Account isolation

Every account you add here gets its own private folder (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`), so signing
one in never touches another login on your machine, and deleting it removes only that folder. Accounts
that were already on your machine are only *read*.

**Antigravity** is read through its own CLI, `agy usage`, which reports a **weekly** limit and a **5-hour**
limit (each with its reset time) for the Gemini models and for the Claude/GPT models — two rings. It needs
Antigravity's `agy` command signed in (`agy login`); it does not need the IDE to be open. If `agy` is not
installed, a running Antigravity IDE is asked instead. Either way it shows whichever account Antigravity is
signed in to, so Antigravity cannot be isolated per account like Claude and Codex can.

## Privacy

The widget talks only to the providers' own usage endpoints (Anthropic, OpenAI via the local `codex`
tool, and Antigravity via its local `agy` command) using the tokens already on your machine. Nothing is sent
anywhere else, and there is no telemetry.

## Build from source

```
npm install
npm start       # run it
npm test        # unit tests
npm run dist    # installer for the OS you are on
```

Pushing a tag such as `v0.2.0` makes GitHub Actions build all platforms and publish the release.

## License

MIT
