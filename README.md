# Usage Monitor

Usage Monitor is an Orca plugin that independently logs into multiple AI provider accounts — **2× Anthropic (Claude)**, **1× OpenAI Codex**, and **1× Google Gemini / Antigravity (`agy`)** by default, plus any extra slots you add — and displays all of their live quotas in one sidebar panel and status bar item.

Modeled after `antonport/factory-dispatch` and `antonport/verify-monitor`, it runs locally on Orca desktop or connects to a headless Orca server (`orca://orca.torq.run`).

## How each provider stays independent

Every account slot gets its own `chmod 700` isolated directory under `~/.orca/usage-monitor/profiles/<slot-id>/`:

- **Anthropic (Claude):** `CLAUDE_CONFIG_DIR=<dir>` → `claude auth login` (inline browser link + code paste) & `claude auth status` + OAuth usage API (`5-hour session`, `7-day weekly`, model-scoped limits, extra spend).
- **OpenAI Codex:** `CODEX_HOME=<dir>` → `codex login --device-auth` (inline device code & link) & `codex app-server` JSON-RPC (`account/read` + `account/rateLimits/read`).
- **Google Gemini / Antigravity (`agy`):** `HOME=<dir>` → interactive `agy` Google OAuth login (inline browser link + code paste) & `agy usage --json` (`Gemini Models` 5h & Weekly + `Claude and GPT models` 5h & Weekly).

## Orca desktop

```sh
orca plugin install antonport/usage-monitor@main
```

Approve the printed `--approve <fingerprint>` command, open the **Usage** panel (bar-chart icon), and optionally connect **⚙ Settings → Server Connection** to `orca://orca.torq.run`.

## Headless server (`orca.torq.run`)

```sh
cd ~/usage-monitor-src
npm ci
npm run build
./deploy/install-on-server.sh
```

| What | Value |
| --- | --- |
| Server clone | `~/usage-monitor-src` |
| Installed runtime | `~/usage-monitor/deploy/dist` |
| Profiles, config & token | `~/.orca/usage-monitor/` |
| Systemd unit | `usage-monitor-api.service` (`127.0.0.1:17701`) |
| Desktop plugin | `antonport.usage-monitor`, Server Connection `orca://orca.torq.run` |
