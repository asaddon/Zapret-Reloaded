# Zapret-Reloaded

![GitHub Release](https://img.shields.io/github/v/release/asaddon/Zapret-Reloaded)
![GitHub Downloads](https://img.shields.io/github/downloads/asaddon/Zapret-Reloaded/total)
![License](https://img.shields.io/github/license/asaddon/Zapret-Reloaded)
[![Build](https://github.com/asaddon/Zapret-Reloaded/actions/workflows/release.yml/badge.svg)](https://github.com/asaddon/Zapret-Reloaded/actions/workflows/release.yml)

Zapret-Reloaded runs on ARM and ARM64 routers to bypass DPI-based HTTP/HTTPS blocking. It queues the first packets of each TCP connection through `iptables` and `NFQUEUE` so the ISP's inspection box cannot classify the TLS ClientHello or HTTP request, while the destination server still receives valid data. Because it runs on the router, every device on the LAN is covered with nothing installed on the clients.

The default setup runs a lightweight strategy globally and optionally routes stubborn domains through a separate heavier profile (`hosts-stubborn.txt`), keeping normal browsing fast. Everything is managed from a single-binary web UI on port `8088` or the interactive SSH menu.

If you do not know which technique your ISP needs, Quick Finder tests presets against your own connection in an isolated queue without stopping live traffic. Batch Detector and Deep Diagnostic tell you whether a failure is DPI, DNS hijacking, an IP block, or a server-side error, and the optional Watchdog re-checks watched sites on a schedule and rolls back automatically if a replacement fails live verification.

## Features

- Zero-disruption preset scanner (Quick Finder) using a separate firewall mark and queue (`QNUM + 1`), with 1–3x confirmation rounds, TLS mode selection, CDN sanity checks, latency comparison, and saved winning presets
- Exhaustive `blockcheck2` Deep Scan with isolated benchmarking of discovered candidates
- Multi-profile routing: a fast global strategy paired with a separate window-shrink strategy for stubborn domains (`hosts-stubborn.txt`)
- DPI Detector comparing up to 20 sites directly (bypassing Zapret-Reloaded) vs through the active strategy, with DoH comparison (`1.1.1.1` / Google) for Fake DNS detection and TLS 1.2 retry
- Deep Site Diagnostic for single domains or URLs: local DNS vs DoH, per-IP TCP port 443 checks, TLS handshake timing, Cloudflare challenge detection, and alternate Cloudflare edge IP scanning when an IP block is hit
- Live Traffic view built from `/proc/net/nf_conntrack` and DHCP leases, decoding exact domain names from AdGuard Home's `querylog.json` (with reverse DNS fallback), tagging active profiles (`main`, `stubborn`, `excluded`, `other`), and offering one-click list additions
- Optional Watchdog with WAN/CDN sanity gating, configurable retries and cooldown, 2x-confirmed strategy replacement, and automatic rollback if live checks fail
- Optional Autohostlist mode (`AUTO_HOSTLIST=1`) tuned to `--hostlist-auto-fail-threshold=2 --hostlist-auto-retrans-threshold=2 --hostlist-auto-retrans-reset=1 --hostlist-auto-incoming-maxseq=1500`, automatically raising queued packets to 16 and exposing a live-reloading editor
- Optional LAN-to-WAN QUIC blocking (`BLOCK_QUIC=1`) on `FORWARD -i br+ -o $WAN_IF` UDP 443 so browsers fall back to TCP 443 without touching router-originated VPN or WireGuard tunnels
- Single-IP test scope (`SCOPE_IP`) and plain-text excluded domain list (`hosts-exclude.txt`)
- Dedicated, size-capped event log at `/tmp/zapret-reloaded.log` (64 KB / 300 lines) capturing service lifecycle, strategy changes, Watchdog transitions, and scan summaries regardless of the router's `syslogd` log level
- Embedded Go + React web dashboard on port `8088` with session auth, CSRF header checks, collapsible sidebar, and dark/light themes
- Non-destructive installer that keeps only its own tagged lines in `/jffs/scripts/*` and places binaries on Entware USB storage (`/opt/share/zapret-reloaded`) when available

## Requirements

- ARM (`arm`) or ARM64 (`arm64`) Linux router firmware with `/jffs/scripts/*` hook support
- `iptables` with `mangle`, `NFQUEUE`, `connbytes`, and `mark` match support (plus `filter`/`REJECT` if enabling `BLOCK_QUIC`)
- `curl` (firmware built-in or Entware)
- Optional: mounted USB drive with Entware (`/opt`) to keep binaries off JFFS
- Optional: AdGuard Home for exact domain names in the Traffic view (falls back to reverse DNS when absent)

> [!NOTE]
> The installer automatically detects mounted Entware USB storage and stores binaries under `/opt/share/zapret-reloaded`, leaving only config, hostlists, and control scripts in `/jffs/addons/zapret-reloaded`.

> [!IMPORTANT]
> If hardware flow offloading skips mangle hooks on a connection, or if mobile browsers negotiate HTTP/3 over UDP 443, TCP bypass rules will not see that traffic.

## Installation

Run on the router over SSH:

```sh
mkdir -p /jffs/addons/zapret-reloaded && curl -fsSL \
  https://raw.githubusercontent.com/asaddon/Zapret-Reloaded/main/scripts/zapret-reloaded-installer.sh \
  -o /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh && \
  sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh install
```

Then open `http://<router-ip>:8088`.

| | |
| --- | --- |
| Config | `/jffs/addons/zapret-reloaded/config` |
| Exclude list | `/jffs/addons/zapret-reloaded/hosts-exclude.txt` |
| Stubborn list | `/jffs/addons/zapret-reloaded/hosts-stubborn.txt` |
| Autohostlist | `/jffs/addons/zapret-reloaded/hosts-auto.txt` |
| Binaries | `/opt/share/zapret-reloaded/` (USB) or `/jffs/addons/zapret-reloaded/` |
| Service script | `/jffs/addons/zapret-reloaded/zapret-reloaded.sh` |
| Event log | `/tmp/zapret-reloaded.log` |
| CLI menu | `zapret-reloaded` (Entware) or `sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh` |

Update or remove using the same script:

```sh
# Update to the latest release
sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh update

# Remove Zapret-Reloaded files and tagged /jffs/scripts/* lines
sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh uninstall
```

Installer CLI subcommands: `install`, `update`, `uninstall`, `status`, `strategy {scan|status|pick}`, `menu`.

## Strategy modes

- **All traffic (default):** Runs `STRATEGY` across all queued TCP traffic on `PORTS_TCP` (`80,443`), skipping domains in `hosts-exclude.txt`. Lowest latency, zero first-click delay on new domains or CDNs.
- **Multi-profile stubborn sites:** Adding domains to `hosts-stubborn.txt` puts them on a first-priority profile (`STUBBORN_STRATEGY`, defaulting to `wssize_fixer:wsize=1:scale=6:cutoff=d2` + `multidisorder`) while leaving everyday sites on your fast main strategy.
- **Autohostlist (`AUTO_HOSTLIST=1`):** Leaves unlisted domains untouched and learns blocked ones automatically after 2 failures within 60 seconds (`incoming-maxseq=1500` avoids most small background API/telemetry false positives). Queues 16 packets per direction instead of 8 so the engine does not miss retransmissions or late RSTs. Can be combined with `hosts-stubborn.txt`.

## Troubleshooting

Check `/tmp/zapret-reloaded.log` (or the **Logs** page) for service starts, strategy changes, Watchdog actions, and scan summaries. For a single domain over SSH, run:

```sh
sh /jffs/addons/zapret-reloaded/site-check.sh example.com
```

Common causes when a site still fails:

- **HTTP/3 (QUIC) on mobile browsers.** iOS Safari and Android Chrome aggressively prefer UDP 443, bypassing TCP rules. Enable **Block QUIC (UDP 443)** under **Settings → Firewall**. It only matches `FORWARD -i br+ -o $WAN_IF` so router-side VPN/WireGuard tunnels are unaffected (avoid turning it on if a LAN device runs a VPN on UDP 443).
- **iCloud Private Relay or device VPNs.** Traffic sent over a relay or VPN skips local TCP inspection and rewriting.
- **IP-level block.** If **Detector → Deep Diagnostic** shows TCP port 443 dropping on every resolved IP, packet desync cannot help because no connection opens. For Cloudflare-hosted domains, Deep Diagnostic tests alternate edge IPs you can pin in AdGuard Home under **Filters → DNS rewrites**.
- **Separate CDN domains.** A main page may load while images or video fail on another hostname. Check **Traffic** while loading the page to spot blocked CDN domains and add them to **Stubborn sites** if needed.
- **False positives in Autohostlist.** Short background API calls or cancelled connections can still occasionally trigger a failure. Edit or clear learned entries under **Settings → Learned blocked sites** (changes reload live without restarting).

## Building from source

Requires Go (1.24+) and Node 22.

```sh
# Build the embedded React dashboard into web/ui/dist
cd web/ui && npm ci && npm run build

# Cross-compile the dashboard binary for 32-bit ARM
cd .. && CGO_ENABLED=0 GOOS=linux GOARCH=arm GOARM=7 \
  go build -trimpath -ldflags "-s -w -X main.version=dev" -o zapret-reloaded-web .
```

Static `arm` and `arm64` release archives (engine, `mdig`, Lua libraries, scripts, dashboard binary, and SHA-256 checksums) are built by [.github/workflows/release.yml](.github/workflows/release.yml) whenever a tag matching `r[0-9]+*` is pushed.

Upstream commits from `bol-van/zapret2` are mirrored onto `master` and merged into `main` every 12 hours by [.github/workflows/upstream-sync.yml](.github/workflows/upstream-sync.yml). Low-level engine flags and Lua desync scripting are documented in [docs/manual.en.md](docs/manual.en.md).

## Credits

- [bol-van/zapret2](https://github.com/bol-van/zapret2) — upstream DPI bypass engine and Lua desync libraries
- [DanielLavrushin/b4](https://github.com/DanielLavrushin/b4) — inspiration for the dashboard layout, DPI Detector, Watchdog, and Live Traffic workflows

## License

MIT License — see [docs/LICENSE.txt](docs/LICENSE.txt).
