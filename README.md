# Usage Monitor — Orca Plugin

An [Orca](https://github.com/orca-so/orca) panel that answers one question for each of your AI accounts: **am I on track for the weekly limit?** It covers Anthropic (Claude), OpenAI Codex and Google Gemini / Antigravity (`agy`), and also lists GitHub Copilot's monthly limits.

![Usage Monitor dashboard](docs/screenshots/dashboard.png)

## Highlights

- **Independent multi-account logins** — Add, rename, reorder (drag & drop), or remove as many Claude, Codex, and Gemini accounts as you need. Every slot stores credentials in its own isolated `0600` profile directory (`~/.orca/usage-monitor/profiles/<id>/`), without touching your host CLI logins.
- **Weekly gauge with a verdict** — The gauge shows how much of the weekly limit is used. The marker on it shows how much of the week is over. Color and verdict only follow this weekly comparison; point at it to see when the limit runs out:
  - **Green, On track or Room to spare** — room to spare means at least 10 points less used than the week is over.
  - **Yellow, A little fast** — more than 5 points ahead.
  - **Red, Slow down or Limit reached** — more than 10 points ahead, or nothing left.
- **Reset time at a glance** — The exact day and time, the time left with its large unit spelled out ("3 days 15h", "3 hours 15m"), and seven blocks, one per day left.
- **Account type in its own color** — The logo and the type next to the account name use the same colors as the reset history.
- **Other limits stay small** — The 5-hour limit is a slim neutral bar below the gauge. Single-model and monthly limits are one line of text.
- **Zero-cost Claude OAuth refresh** — Automatically keeps Anthropic's 8-hour OAuth tokens refreshed via `claude -p --output-format json "/usage"` (zero inference turns, `$0` cost), with 5-minute caching, disk-backed fallback, and exponential `429` backoff.
- **Gemini display toggle** — Shows Gemini usage cleanly by default, with an optional toggle in **⚙ Settings → Display** to include Antigravity's third-party Claude/GPT quota buckets.
- **Local or headless remote server** — Run directly on your desktop, or connect to a remote Orca dev server (`orca://<env-name>`) over Orca's environment bridge.
- **Bonus reset history** — Six months of bonus resets per provider below the accounts, from the read-only community data of [si-resets.com](https://si-resets.com/). Click a chart for details and forecasts.
- **Status bar** — Weekly use per account, in the color of the account that is furthest off track. Point at it to see whether each account is on track. An **Update** button appears in the panel when there is a new version.

## Install in Orca

```bash
orca plugin install https://github.com/antonport/usage-monitor
```

Approve the plugin using the `--approve <fingerprint>` command printed by Orca, then open the **Usage** panel (bar-chart icon) in Orca.

### Prerequisites

Install whichever CLIs you want to monitor (you only need the ones for providers you add):

| Provider | CLI | How quotas are read |
| --- | --- | --- |
| **Anthropic (Claude)** | `claude` | Isolated `CLAUDE_CONFIG_DIR` · `claude -p --output-format json "/usage"` |
| **OpenAI Codex** | `codex` | Isolated `CODEX_HOME` · `codex app-server` `account/rateLimits/read` |
| **Google Gemini / Antigravity** | `agy` | Isolated `HOME` · `agy usage --json` |

## Bonus reset history

Click a chart below your accounts, or open **⚙ Settings → Bonus reset history**, for community-tracked bonus resets, forecasts and heatmaps from [si-resets.com](https://si-resets.com/).

![Usage Monitor reset history and prognosis](docs/screenshots/resets.png)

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

- All credentials, config, and cached snapshots stay strictly on your local machine (or your own remote host) under `~/.orca/usage-monitor/` with `0700`/`0600` permissions. The plugin author never receives, transmits, or has access to your tokens or usage data.
- The panel makes zero external network requests (all CSS, SVG icons, and gauges are inline) and collects no telemetry or analytics. The background worker makes anonymous read-only `GET` requests to `si-resets.com` trackers (cached 15 minutes) for public reset history and forecasts; no account info or credentials are ever sent.
- When running the optional headless server (`usage-monitor-api.service`), keep it bound strictly to loopback (`127.0.0.1:17701`) and connect via Orca's authenticated `orca://` bridge or a private SSH/VPN tunnel — **never expose the API port directly to the public internet**.

## Disclaimer, Acceptable Use & Trademarks

- **No affiliation:** Usage Monitor is an independent, unofficial open-source project. It is **not affiliated with, endorsed by, or sponsored by Anthropic, OpenAI, Google, or Orca**.
- **Trademarks:** Anthropic and Claude are trademarks of Anthropic, PBC. OpenAI and Codex are trademarks of OpenAI, L.L.C. Google and Gemini are trademarks of Google LLC. All product names, logos, and icons belong to their respective owners and are used solely to identify locally installed CLIs.
- **Provider Terms of Service:** This plugin invokes your locally installed official CLIs (`claude`, `codex`, `agy`) on your own machine and does not extract or replay Anthropic OAuth tokens outside Claude Code. You are solely responsible for ensuring your usage (including multi-account usage and polling intervals) complies with the Terms of Service of your Anthropic, OpenAI, and Google subscriptions. Keep polling intervals conservative (default: 5 minutes).
- **Best-effort estimates ("AS IS"):** Displayed percentages, reset countdowns, and weekly burn-rate pacing are best-effort estimates parsed from local CLI output and may lag, break on upstream CLI changes, or differ from official billing portals. Do not treat them as authoritative billing data. Provided as-is under the [MIT License](LICENSE) without warranty of any kind.

## License

[MIT](LICENSE)

## Development

```bash
npm ci
npm run build
npm test
orca plugin validate . --json
```
