# KumoYomi

This repository hosts the KumoYomi desktop browser extension. The companion Android app **Kumo** is maintained in a separate repository at [KumoYomi/kumoyomi-android](https://github.com/KumoYomi/kumoyomi-android).

| Platform | Version | Repository | Getting started |
| --- | --- | --- | --- |
| Desktop browsers | 0.6.1 | [`KumoYomi/kumoyomi`](https://github.com/KumoYomi/kumoyomi) (this repo) | [Install](#installation) · [Build](#development--build) |
| Kumo for Android 8+ | 1.0.3 | [`KumoYomi/kumoyomi-android`](https://github.com/KumoYomi/kumoyomi-android) | [Download](https://github.com/KumoYomi/kumoyomi-android/releases/latest) · [README](https://github.com/KumoYomi/kumoyomi-android/blob/HEAD/README.md) · [French guide](https://github.com/KumoYomi/kumoyomi-android/blob/HEAD/lite/README.md) |

Transfer favorites, categories, and reading positions manually between the browser extension and the Android app using a [shared JSON file](shared/README.md) or an opt-in Google Drive exchange. There is no automatic browser-to-Android sync, and you preview and confirm changes on the receiving device. Both apps keep their own full backups, and native browser-to-browser sync remains independent.

## Desktop extension

**100% local, privacy-first manga & webtoon aggregator and reader for desktop browsers (Firefox, Chrome, Brave, Edge).**

- **Official Portal:** [https://kumoyomi.github.io/](https://kumoyomi.github.io/)
- **Latest Releases:** [GitHub Releases (`v0.6.1`)](https://github.com/KumoYomi/kumoyomi/releases)
- **Firefox Add-ons (AMO):** [addons.mozilla.org/firefox/addon/kumoyomi](https://addons.mozilla.org/firefox/addon/kumoyomi/) *(pending review)*
- **Community Sources:** [`KumoYomi-Sources/extensions-source`](https://github.com/KumoYomi-Sources/extensions-source) *(+ direct Keiyoushi importer inside the app)*

The desktop extension runs entirely inside your browser as a full-tab MV3 extension (`app.html`). It ships as a **neutral reader shell** with zero hardcoded websites, zero accounts, zero tracking servers, and zero telemetry:

- Your **library, history, offline chapters, and persistent page cache** live locally in IndexedDB (Dexie).
- **Optional 1-click Google Drive Sync** syncs your library, progress, sources, and portable settings directly with your own hidden Google Drive `appDataFolder` — zero KumoYomi servers, no manual Google Cloud setup required.
- Built-in **4-language UI**: English (`en`), Français (`fr`), Español (`es`), and 中文 (`zh`), auto-detected from your browser locale and switchable at any time.

---

## Core Features (`v0.6.1`)

- **Continue reading with [Kumo for Android](https://github.com/KumoYomi/kumoyomi-android/releases/latest)**. Open Settings → Exchange with Android to share favorites, categories and your latest reading positions by file or Google Drive. Review changes before applying them. The extension keeps newer local readings and can wait for chapters to load.

- **Modular JSON Parser & 9 Built-In Templates (`src/core/parser/`)**: Parses HTML (`DOMParser`), REST JSON APIs, `json-html` endpoints, and inline `<script>` JSON hydration (`__NEXT_DATA__`, `ts_reader.run`) with zero remote executable code. Ships with 9 built-in reusable templates (`madara`, `mangathemesia`, `origines`, `pizzareader`, `fuzzydoodle`, `mmrcms`, `scanreader`, `iken`, `blossomscans`).
- **Direct Keiyoushi / Mihon Catalog Importer**: Paste `https://github.com/keiyoushi/extensions-source` inside **Sources & Repos** to browse and install compatible sources across 26+ languages in **list or icon grid** view.
- **Interactive 3-Stage Source Inspector**: Test Catalogue (`Popular`/`Latest`/`Search`), Manga Details & Chapters, and Chapter Pages (with latency readout and live anti-hotlink Page 1 preview).
- **Explore Display Controls & Accurate Multi-Source Search**: Switch between grid/list views, resize cards, toggle progressive on-scroll chapter counts/dates/descriptions (`IntersectionObserver`), and view separate cards per source when searching.
- **Full-Screen Ergonomic Reader**:
  - **Continuous Multi-Chapter Webtoon** scroll, **Single Page**, and **Double Page** spreads (`LTR` & `RTL`), with per-manga reading mode memory.
  - **Wheel / `Ctrl+Wheel` zoom & drag-to-pan**, quick top-bar mode & zoom buttons, configurable page preloading (`0–50` pages), edge click zones to turn pages, and keyboard shortcuts help modal (`?`).
- **5 GB Persistent LRU Page Cache & Offline Chapters**: Cache read pages locally (configurable budget up to 5 GB and TTL, default 5 days) so images stay readable even if a site later triggers Cloudflare, plus batch offline chapter downloads with auto-delete on read.
- **1-Click Google Drive Cloud Sync (`src/core/sync/`)**: Cross-browser (`Chrome` & `Firefox`) conflict-safe 2-way merge with 90-day deletion tombstones, background auto-sync (`15` / `30` / `60` / `180` min), sidebar status dot, and an optional collapsed override for custom/self-hosted Google OAuth Client IDs.
- **4 Surface Themes + Custom Accent Palette**: `Midnight`, `Obsidian`, `Twilight`, and warm `Paper` light mode paired with 6 presets or any custom HEX color picker.
- **Updates, Notifications & Backups**: Per-domain paced background checks, status filters, desktop notifications + in-app toast banner (even if OS notifications are muted), per-entry history deletion, and `.json` backup export/import with merge/replace preview.
- **Anti-Hotlink & Cloudflare Session Assist**: MV3 `declarativeNetRequest` `Referer`/`Origin` rules, deduplicated pinned session tab proxy, and live unlock notifications.

---

## Getting Started (Visual Guide)

### 1. Load External Source Repositories
KumoYomi starts empty. Open **Sources & Repos** and add [`https://github.com/KumoYomi-Sources/extensions-source`](https://github.com/KumoYomi-Sources/extensions-source) (or `https://github.com/keiyoushi/extensions-source`). Switch freely between list and icon grid views.

![Sources and Repositories](docs/screenshots/01-sources.png)

### 2. Explore Catalogues & Multi-Source Search
Browse `Popular` / `Latest` catalogues, toggle progressive chapter counts and dates, or search across every active source in parallel (`Ctrl + K` from anywhere).

![Explore and Search](docs/screenshots/02-explore.png)

### 3. Manage Series Details & Offline Downloads
View sharp cover art, synopsis, genres, switch active sources cleanly (**Find other sources**), assign categories, and download unread chapters for offline reading.

![Manga Details and Offline Chapters](docs/screenshots/03-manga-detail.png)

### 4. Read in Continuous Webtoon or Paged Modes
Read full-screen with the quick top bar (`Webtoon` / `Page` / `Double` toggle, chapter picker, `- 100% +` zoom, fullscreen) and bottom progress scrubber.

![Full-Screen Manga Reader](docs/screenshots/04-reader.png)

### 5. Track Your Library & Updates
Filter by status or custom categories, view unread counts, switch between dark **Midnight** and warm **Paper** themes, and receive update checks automatically.

![My Library](docs/screenshots/05-library.png)

### 6. Sync Between Browsers & Manage Cache
Visit **Settings** to connect **Google Drive Sync** in 1 click (private `appDataFolder`, zero KumoYomi servers), tune the 5 GB LRU page cache, customize accent colors, and export/import `.json` backups.

![Settings and Google Drive Sync](docs/screenshots/06-settings.png)

---

## Installation

Pre-built extension archives are published on [**GitHub Releases**](https://github.com/KumoYomi/kumoyomi/releases).

### Firefox
- **Firefox Add-ons (AMO)**: [addons.mozilla.org/firefox/addon/kumoyomi](https://addons.mozilla.org/firefox/addon/kumoyomi/) *(submission pending Mozilla review)*.
- **Manual ZIP (testing)**: Download `kumoyomi-<version>-firefox.zip`, extract it, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select `manifest.json`.

### Chrome / Brave / Edge (Free Manual Install)
1. Download and unzip `kumoyomi-<version>-chrome.zip` (or build locally with `pnpm build` → `.output/chrome-mv3`).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder.
*(Chrome builds include a pinned public `key` so every manual install shares the permanent extension ID `hehcmgnpoefpaiehobefajncgbaajoan` required for 1-click Google Drive Sync.)*

---

## Adding & Creating Independent Sources

KumoYomi keeps sources modular inside [`KumoYomi-Sources/extensions-source`](https://github.com/KumoYomi-Sources/extensions-source): **1 file = 1 independent source** (`sources/<lang>/<id>.json`). Contributors never edit a monolithic index file — GitHub Actions validates PRs and regenerates `index.json`, `bundle.json`, and `README.md` automatically.

- **Complete schema & AI-assisted authoring prompt**: [docs/ADDING_SOURCES.md](docs/ADDING_SOURCES.md)
- **Quick scaffold CLI** (inside `extensions-source`):
  ```bash
  node scripts/new-source.mjs --name "Atelier Scans" --url "https://atelier-scans.example" --lang fr --template madara
  ```
- **9 built-in reusable templates**: `madara`, `mangathemesia`, `origines`, `pizzareader`, `fuzzydoodle`, `mmrcms`, `scanreader`, `iken`, `blossomscans`.

---

## Project Architecture

```text
kumoyomi/
├── shared/                   # Portable exchange spec (shared/README.md) and fixtures (shared/fixtures/library-v1.json)
├── entrypoints/
│   ├── app/                  # Full-tab React entry point (index.html, main.tsx, style.css)
│   ├── background.ts         # MV3 service worker (update alarm, Google Drive sync alarm, DNR, notifications)
│   └── launcher.content.ts   # Bridge for https://kumoyomi.github.io/* portal launch & ?add-repo= links
├── public/icon/              # Extension icons (16, 32, 48, 128 px)
├── src/
│   ├── app/                  # Hash router & persistent sidebar layout (AppShell.tsx)
│   ├── features/             # library, updates, explore, manga-detail, reader, sources, settings
│   ├── components/           # Shared UI (AntiHotlinkImage, CloudflareBanner, CustomSelect, ToggleSwitch)
│   └── core/
│       ├── db/               # Dexie IndexedDB schema, reactive repository & backup merge/replace
│       ├── extension/        # MV3 bridges: DNR Referer rules, tab proxy, Cloudflare popup & identity
│       ├── i18n/             # 4-language dictionaries (en, fr, es, zh)
│       ├── image-loader/     # Priority queue, anti-hotlink fetch & 5 GB LRU page/cover cache
│       ├── offline/          # Batch chapter downloader & auto-cleanup
│       ├── parser/           # Universal JSON/HTML parser, 9 templates, Keiyoushi importer & repo sync
│       ├── sync/             # 1-click Google Drive Sync (OAuth2, appDataFolder client, 2-way merge + tombstones)
│       ├── theme/            # 4 surface themes, 6 accent presets & custom HEX generator
│       ├── types/            # Shared TypeScript contracts
│       └── updater/          # Domain-paced background update checker
├── tools/
│   ├── generate-icons.mjs    # PNG icon generator
│   ├── mock-manga-servers.mjs# Local test mock servers
│   └── mihon-converter/      # 9-theme Mihon/Keiyoushi converter CLI (single or --out-dir batch)
├── tests/                    # Vitest suite (parser, pre-release fixes, Google Drive Sync)
└── docs/                     # Source guide, roadmap & high-DPI screenshots
```

---

## Development & Build

**Prerequisites:** Node.js `>= 22`, `pnpm` (`pnpm@11.15.1` via Corepack).

```bash
corepack pnpm install
corepack pnpm typecheck        # TypeScript check
corepack pnpm test             # Vitest unit tests
corepack pnpm build            # Chrome MV3 -> .output/chrome-mv3 (fixed public key)
corepack pnpm build:firefox:amo # Firefox AMO MV3 -> .output/firefox-mv3 (optional_host_permissions)
corepack pnpm zip:firefox:amo  # Firefox AMO upload + source ZIPs
```

---

## License & Privacy

- The browser extension uses the [MIT License](LICENSE). Its [privacy policy](PRIVACY.md) describes local storage, optional browser-to-browser Google Drive sync, and manual Android library exchange.
- The companion [Android app](https://github.com/KumoYomi/kumoyomi-android) is maintained in its own repository under the GNU GPL v3. Third-party extensions and dependencies retain their respective licenses.
- Roadmap & store status: [docs/ROADMAP.md](docs/ROADMAP.md).
