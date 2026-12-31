# Zapret-Reloaded

A router-ready DPI bypass manager with a standalone web dashboard, zero-disruption strategy finder, multi-profile routing, DPI diagnostics, live traffic monitor, and auto-healing watchdog — built for ARM and ARM64 routers with `iptables` + `NFQUEUE` and JFFS script hooks.

> Powered by the upstream DPI bypass engine by `bol-van` (MIT). Upstream source files are mirrored cleanly on `master` and synced automatically into `main` every 12 hours.

---

## Features

- **Standalone Web Dashboard (port `8088`)** — Fast Go + React 19 / MUI 7 single-binary dashboard with authenticated sessions, CSRF protection, collapsible sidebar, and dark/light themes.
- **Zero-Disruption Quick Strategy Finder** — Tests curated fast and stubborn-site presets using an isolated firewall mark and secondary `NFQUEUE`, so your live bypass stays online while scanning. Supports 1–3× confirmation rounds, TLS mode selection, CDN sanity checks, latency comparison, and saved winning presets.
- **Deep Scan & Benchmarking** — Runs exhaustive `blockcheck2` scans when presets aren't enough, then benchmarks discovered candidates without interrupting active traffic.
- **Multi-Profile Stubborn Sites** — Route specific stubborn domains through a heavier window-shrink strategy while keeping a lightweight fast strategy for all everyday traffic.
- **DPI Detector & Deep Site Diagnostic**
  - *Batch Detector*: Compares up to 20 sites **Direct** (bypassing Zapret-Reloaded) vs **Through Zapret-Reloaded**, detects Fake DNS via DoH (`1.1.1.1` / Google), checks TLS 1.2 fallback, and flags sites broken by your current strategy.
  - *Deep Diagnostic*: Step-by-step analysis of a single domain or URL — local DNS vs DoH, per-IP TCP port 443 reachability, TLS handshake timings, Cloudflare challenge detection, and automatic alternate Cloudflare edge IP scanning for IP-level blocks.
- **Live Traffic Monitor** — Per-device connection view from `/proc/net/nf_conntrack` showing exact domains (decoded from AdGuard Home's `querylog.json` when installed, with reverse DNS fallback), active profile tags (`main` / `stubborn` / `excluded` / `other`), and 1-click **Stubborn** / **Exclude** actions.
- **Auto-Healing Watchdog** — Off by default. Periodically checks watched sites behind a WAN/CDN sanity guard; after repeated failures, searches for a 2×-confirmed replacement strategy, verifies it live, and automatically rolls back if verification fails.
- **Firewall & Mode Controls**
  - Choose between **All traffic** mode (fastest, recommended) or optional tuned **Autohostlist** mode (learns blocked sites automatically, auto-bumps packet queuing to 16, and provides a live-reloading editor in Settings).
  - Optional **Block QUIC (UDP 443)** toggle scoped strictly to LAN-to-WAN `FORWARD` traffic (`-i br+ -o $WAN_IF`), forcing browsers onto TCP 443 without touching router-originated VPNs/WireGuard.
  - Editable **Excluded sites** list and single-IP **test scope** (`SCOPE_IP`).
- **High-Signal Logs** — Dedicated size-capped `/tmp/zapret-reloaded.log` recording only meaningful lifecycle, strategy, watchdog, scan, and diagnostic events (works even when router `syslogd` runs at a quiet log level).
- **USB-Aware, Non-Destructive Installer** — Automatically places binaries on mounted Entware USB storage (`/opt/share/zapret-reloaded`) when available to save JFFS space, and manages only its own tagged lines in `/jffs/scripts/*` without touching unrelated scripts.

---

## Requirements

- ARM (`arm`) or ARM64 (`arm64`) Linux router firmware with:
  - `iptables` with `mangle`, `NFQUEUE`, `connbytes`, and `mark` support
  - `/jffs/scripts/*` hook support
  - `curl` (bundled in firmware or Entware)
- **Recommended:** Mounted USB drive with Entware (`/opt`) so binaries live off JFFS.
- **Optional:** AdGuard Home (enables exact domain names in the **Traffic** page; otherwise reverse DNS is used).

---

## Quick Install

Run over SSH on your router:

```sh
mkdir -p /jffs/addons/zapret-reloaded && curl -fsSL \
  https://raw.githubusercontent.com/asaddon/Zapret-Reloaded/main/scripts/zapret-reloaded-installer.sh \
  -o /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh && \
  sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh install
```

After installation:
- Run `zapret-reloaded` (if Entware is present) or `sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh` to open the interactive CLI menu.
- Open the web dashboard at `http://<router-ip>:8088` (default LAN example: `http://10.1.1.1:8088`).

### Update & Uninstall

```sh
# Update to the latest GitHub release
sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh update

# Uninstall (removes only Zapret-Reloaded files and tagged hook lines)
sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh uninstall
```

---

## Dashboard Pages

| Page | Purpose |
| --- | --- |
| **Dashboard** | Start/stop/restart controls, uptime, memory, live `pkts/s` packet rates, network mode, QUIC & Watchdog status, active Main + Stubborn strategy |
| **Strategy** | 3-tab hub: **Quick Finder** (zero-disruption preset scanner), **Deep Scan** (`blockcheck2` + benchmarking), and **Custom** flags editor |
| **Detector** | **Batch Detector** (Direct vs Through Zapret + DoH Fake DNS) and **Deep Diagnostic** (single-site DNS, TCP 443, TLS, Cloudflare edge IP scan) |
| **Traffic** | Per-device live connections with domain resolution, profile badges, and 1-click Stubborn / Exclude buttons |
| **Watchdog** | Scheduled health checks, cooldown/retry settings, auto-heal with rollback, and event history |
| **Settings** | Firewall ports/packets, `BLOCK_QUIC`, `AUTO_HOSTLIST` + live learned list editor, **Stubborn sites (Multi-profile)**, and **Excluded sites** |
| **Logs** | Dedicated Zapret-Reloaded event log, last deep strategy scan log, and last update log with **Clear** / **Refresh** |
| **System** | One-click release updates, version/router info, and dashboard password change |

---

## File Locations

| Path | Purpose |
| --- | --- |
| `/jffs/addons/zapret-reloaded/config` | Main configuration file |
| `/jffs/addons/zapret-reloaded/hosts-exclude.txt` | Excluded domains (never modified) |
| `/jffs/addons/zapret-reloaded/hosts-stubborn.txt` | Stubborn domains (multi-profile routing) |
| `/jffs/addons/zapret-reloaded/hosts-auto.txt` | Auto-learned domains (when Autohostlist mode is enabled) |
| `/opt/share/zapret-reloaded/` | Engine, `mdig`, Lua libraries, and `zapret-reloaded-web` (falls back to JFFS if no USB) |
| `/tmp/zapret-reloaded.log` | High-signal service & dashboard event log (auto-capped at 64 KB / 300 lines) |

---

## Releases & Automation

- **Releases** (`.github/workflows/release.yml`): Pushing a tag matching `r[0-9]+*` builds static `arm` and `arm64` archives containing the DPI engine, `mdig`, Lua libraries, scripts, and the embedded React + Go web dashboard, along with SHA-256 checksums.
- **Upstream Sync** (`.github/workflows/upstream-sync.yml`): Runs every 12 hours (and on manual dispatch) to fast-forward `master` from `bol-van/zapret2` and cleanly merge updates into `main` without creating unintended releases.

For low-level engine parameters and Lua desync scripting details, see the [upstream English manual](docs/manual.en.md).

---

## License & Credits

- MIT License — see [docs/LICENSE.txt](docs/LICENSE.txt).
- Upstream DPI bypass engine and Lua libraries by **bol-van** ([bol-van/zapret2](https://github.com/bol-van/zapret2)).
