# Usage Monitor — Orca Plugin

A clean, multi-account AI quota & burn-rate dashboard for [Orca](https://github.com/orca-so/orca) tracking **Anthropic (Claude)**, **OpenAI Codex**, and **Google Gemini / Antigravity (`agy`)** side by side.

![Usage Monitor dashboard](docs/screenshots/dashboard.png)

## Highlights

- **Independent multi-account logins** — Add, rename, reorder (drag & drop), or remove as many Claude, Codex, and Gemini accounts as you need. Every slot stores credentials in its own isolated `0600` profile directory (`~/.orca/usage-monitor/profiles/<id>/`), without touching your host CLI logins.
- **Pacing-aware radial gauges** — 270° `gauge-ui`-style SVG instruments with live reset countdowns, local reset timestamps, and a dynamic inner critical zone starting at your current weekly target pace:
  - **Green (`Burn · +X% spare`)** — you're under-burning the 7-day window and have paid tokens to spare before reset.
  - **White** — tracking on pace with the week.
  - **Red overshoot arc** — shows the exact slice you're burning ahead of target pace (and **`Limit hit`** when near exhaustion with hours still left).
- **Zero-cost Claude OAuth refresh** — Automatically keeps Anthropic's 8-hour OAuth tokens refreshed via `claude -p --output-format json "/usage"` (zero inference turns, `$0` cost), with 5-minute caching, disk-backed fallback, and exponential `429` backoff.
- **Gemini display toggle** — Shows Gemini usage cleanly by default, with an optional toggle in **⚙ Settings → Display** to include Antigravity's third-party Claude/GPT quota buckets.
- **Local or headless remote server** — Run directly on your desktop, or connect to a remote Orca dev server (`orca://<env-name>`) over Orca's environment bridge.
- **Status bar & 1-click updates** — Compact live summary in Orca's status bar with local reset times on hover, plus built-in update checks (`⬆`).

## Install in Orca

```bash
orca plugin install https://github.com/antonport/usage-monitor
```

Approve the plugin using the `--approve <fingerprint>` command printed by Orca, then open the **Usage** panel (bar-chart icon) in Orca.

### Prerequisites

Install whichever CLIs you want to monitor (you only need the ones for providers you add):

| Provider | CLI | How quotas are read |
| --- | --- | --- |
| **Anthropic (Claude)** | `claude` | Isolated `CLAUDE_CONFIG_DIR` · `claude -p --output-format json "/usage"` (with OAuth fallback) |
| **OpenAI Codex** | `codex` | Isolated `CODEX_HOME` · `codex app-server` `account/rateLimits/read` |
| **Google Gemini / Antigravity** | `agy` | Isolated `HOME` · `agy usage --json` |

## Settings & Account Management

Open **⚙ Settings** to manage accounts, rename/re-login/sign-out/remove slots, add new accounts, toggle Gemini third-party buckets, or connect to a remote server.

<p align="center">
  <img src="docs/screenshots/settings.png" alt="Usage Monitor settings" width="520" />
</p>

## Optional: Headless Remote Server

If your CLIs live on a remote Linux dev box (such as an Orca remote environment), run the lightweight local-only HTTP API (`127.0.0.1:17701`) via `systemd --user`:

```bash
git clone https://github.com/antonport/usage-monitor.git
cd usage-monitor
npm ci
npm run build
./deploy/install-on-server.sh
```

Then in Orca desktop, open **⚙ Settings → Server Connection** and enter `orca://<your-env-name>` (no manual bearer token required for `orca://` environments).

| Component | Path / Endpoint |
| --- | --- |
| Systemd unit | `~/.config/systemd/user/usage-monitor-api.service` |
| Bind address | `http://127.0.0.1:17701` (loopback only, bearer-token protected) |
| Profiles, config & cache | `~/.orca/usage-monitor/` (`0700` dir, `0600` files) |

## Privacy & Security

- All OAuth tokens, config, and cached snapshots stay strictly on your local machine (or your own remote host) under `~/.orca/usage-monitor/` with `0600` permissions.
- The panel makes zero external network requests (all CSS, SVG icons, and gauges are inline).
- No telemetry or third-party analytics.

## Development

```bash
npm ci
npm run build
npm test
orca plugin validate . --json
```
