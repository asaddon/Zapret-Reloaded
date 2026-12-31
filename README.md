# Zapret-Reloaded

![GitHub Release](https://img.shields.io/github/v/release/asaddon/Zapret-Reloaded)
![GitHub Downloads](https://img.shields.io/github/downloads/asaddon/Zapret-Reloaded/total)
![License](https://img.shields.io/github/license/asaddon/Zapret-Reloaded)
[![Build](https://github.com/asaddon/Zapret-Reloaded/actions/workflows/release.yml/badge.svg)](https://github.com/asaddon/Zapret-Reloaded/actions/workflows/release.yml)

Zapret-Reloaded opens blocked websites for every device on your home Wi-Fi straight from your router. You do not need to install a VPN app on your phone, laptop, or TV, and your traffic does not go through any third-party server.

Install it once over SSH, then manage everything from a clean web page right in your browser (`http://<your-router-ip>:8088`).

## What you get

- A simple web dashboard to start, stop, restart, check health, and update with one click
- Quick Finder that tests working options against your own internet connection without knocking you offline
- A separate **Stubborn sites** list so one tricky website can use a stronger method without slowing down normal browsing
- Built-in site checker (**Detector** and **Deep Diagnostic**) that tells you in plain English if a site works, is blocked, or is simply down
- Live **Traffic** page showing which devices are visiting which websites, with one-click buttons to exclude a site or mark it as stubborn
- Optional **Watchdog** that checks your favorite sites in the background, switches to a working option if your ISP changes something, and switches back automatically if the test fails
- Safe **Exclude** list for banking or government apps you never want touched
- Optional **Autohostlist** mode if you only want Zapret-Reloaded to touch sites that fail to load
- Safe installer that keeps its files on your USB drive (when available) and never edits or deletes your other router scripts

## What you need

- A compatible ARM or ARM64 router with **SSH** and **JFFS custom scripts** turned on in router settings
- Recommended: a USB drive with **Entware** installed (so nothing fills up your router's internal memory)
- Optional: **AdGuard Home** (lets the Traffic page show real website names instead of numbers)

## How to install

Connect to your router over SSH and paste this command:

```sh
mkdir -p /jffs/addons/zapret-reloaded && curl -fsSL \
  https://raw.githubusercontent.com/asaddon/Zapret-Reloaded/main/scripts/zapret-reloaded-installer.sh \
  -o /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh && \
  sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh install
```

When it finishes, open `http://<your-router-ip>:8088` in your browser (for example, `http://10.1.1.1:8088`).

You can also open the text menu over SSH anytime by typing `zapret-reloaded`.

### Update or uninstall

```sh
# Update to the latest version
sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh update

# Remove everything cleanly
sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh uninstall
```

## First-time setup (2 minutes)

1. Open the dashboard at `http://<your-router-ip>:8088` and sign in.
2. Go to **Strategy → Quick Finder**, type 1–2 blocked sites, and run it. Click **Apply** on the fastest working result.
3. If one tough website still refuses to load, open **Settings → Stubborn sites**, paste that domain on its own line, and click **Save**. Everything else stays fast.

## If a site still won't open

- **Run Detector → Deep Diagnostic.** Paste the website address. It tells you whether the problem is your ISP, your DNS, the site itself, or something Zapret-Reloaded can fix.
- **On iPhone or Android browsers:** Phones often use a newer mode (HTTP/3) that skips Zapret-Reloaded. Turn on **Block QUIC** under **Settings → Firewall** so browsers switch back to the normal mode (avoid this only if a device on your Wi-Fi uses a VPN on port 443).
- **Turn off iCloud Private Relay or phone VPNs.** If a phone sends traffic through Apple or a VPN app, your router cannot help it.
- **Images or videos missing on a working page:** Open the **Traffic** page while loading that page to spot the separate domain used for images/video and add it to **Stubborn sites**.
- **If a site's address itself is completely blocked:** Zapret-Reloaded cannot open sites whose server address is blocked outright. If the site uses Cloudflare, **Deep Diagnostic** looks for an alternate working address you can add in AdGuard Home (**Filters → DNS rewrites**).
- **Check the Logs page** if something looks off — it only records important events like starts, stops, strategy changes, and Watchdog alerts.

## Where files live

| What | Location |
| --- | --- |
| Settings and site lists | `/jffs/addons/zapret-reloaded/` |
| App files | `/opt/share/zapret-reloaded/` (USB) or `/jffs/addons/zapret-reloaded/` |
| Event log | `/tmp/zapret-reloaded.log` |

## Advanced / Developers

- Releases for ARM and ARM64 routers are built automatically by [.github/workflows/release.yml](.github/workflows/release.yml) when a tag like `r0.2.6` is pushed.
- Core engine updates from `bol-van/zapret2` sync into `main` every 12 hours via [.github/workflows/upstream-sync.yml](.github/workflows/upstream-sync.yml).
- To build the dashboard yourself, run `cd web/ui && npm ci && npm run build`, then build the Go binary from `web/`.
- For advanced engine options, see [docs/manual.en.md](docs/manual.en.md).

## Credits

- [bol-van/zapret2](https://github.com/bol-van/zapret2) — the underlying engine
- [DanielLavrushin/b4](https://github.com/DanielLavrushin/b4) — inspiration for the dashboard layout, Detector, Watchdog, and Traffic pages

## License

MIT License — see [docs/LICENSE.txt](docs/LICENSE.txt).
