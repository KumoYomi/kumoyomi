# KumoYomi Roadmap & Status

This document tracks implemented capabilities through **`v0.6.0`** alongside remaining external store & long-term items.

---

## Completed Through `v0.6.0`

### 1. Cross-Browser Core, Store Readiness & Cloud Sync
- [x] **1-click Google Drive Sync (`v0.6.0`)**: Cross-browser OAuth (`drive.appdata` + `userinfo.email`, Google Cloud project published `In production`), zero KumoYomi servers, conflict-safe 2-way merge with 90-day tombstones, background auto-sync alarm, sidebar status dot, and collapsed optional custom Client ID override.
- [x] **Deterministic Chrome Extension ID**: Pinned RSA public `key` in Chrome MV3 manifest (`hehcmgnpoefpaiehobefajncgbaajoan`); verified via headless Chrome 159 CDP.
- [x] **Firefox AMO Readiness & Submission**: `build:firefox:amo` (`optional_host_permissions`), `data_collection_permissions: { required: ['none'] }`, `addons-linter` **0 errors / 0 notices**, `v0.5.0` submitted on [addons.mozilla.org](https://addons.mozilla.org/firefox/addon/kumoyomi/) *(pending review; `v0.6.0` ready to upload)*.
- [x] **Official Portal Website (`kumoyomi.github.io`)**: Redesigned with `heydamir/unslop`, painted cloud hero (Midnight & Paper), 7 high-DPI `2x` real screenshots, Midnight ↔ Paper comparison slider, 4 locales (`en`, `fr`, `es`, `zh`), and live launcher handshake.

### 2. Modular Sources & Parser Engine
- [x] **9 Built-In Reusable Templates**: `madara`, `mangathemesia`, `origines`, `pizzareader`, `fuzzydoodle`, `mmrcms`, `scanreader`, `iken`, `blossomscans` mirrored in `KumoYomi-Sources/extensions-source/_templates/`.
- [x] **1-File-Per-Source Community Repository**: `sources/<lang>/<id>.json`, `_examples/`, `scripts/new-source.mjs`, upgraded 9-theme `convert-mihon.mjs`, and auto-generated `index.json`/`bundle.json`/`README.md`.
- [x] **Direct Keiyoushi / Mihon Catalog Importer**: Browse & install compatible sources across 26+ languages with list/icon grid views.
- [x] **Inline `<script>` JSON Extraction (`request.scriptJson`)**, `clientFilterFields` / `clientPaginate`, `sortByNumber`, and 3-stage interactive **Source Inspector**.
- [x] **Cloudflare Session Assist & DNR Anti-Hotlink**: Deduplicated pinned session tabs, sleeping-tab wakeup, live unlock notifications, and per-domain pacing.

### 3. Reader, Cache, Library & Customization
- [x] **Continuous Multi-Chapter Webtoon & Paged Reader**: Wheel / `Ctrl+Wheel` zoom & pan, quick top-bar mode/zoom buttons, per-manga reading mode memory, edge tap zones, and `?` shortcuts modal.
- [x] **5 GB Persistent LRU Page Cache (5-day TTL)** + batch offline downloads with auto-delete on read.
- [x] **Explore Display Options**: Grid/list toggle, card size slider, progressive on-scroll chapter counts/dates/descriptions, and separate per-source search cards.
- [x] **4 Themes + Custom HEX Accent Palette**, custom categories, per-entry history deletion, desktop + in-app notifications, and backup merge/replace preview.

---

## Remaining & Long-Term Items

- [ ] **Firefox AMO Validation & `v0.6.0` Upload**: Publish `v0.6.0` on AMO once `v0.5.0` clears initial review.
- [ ] **Optional Chrome Web Store Listing** *(\$5 one-time fee)*: Switch Chrome build to `optional_host_permissions`, drop manifest `"key"`, and register the generated Store redirect URI in Google Cloud OAuth. *(Free alternative: Microsoft Edge Add-ons Store.)*
- [ ] **Real-World Turnstile Spot-Checks**: Ongoing community testing against evolving Cloudflare rules.
- [ ] **Automated CI Browser E2E Suite**: Add headless Chrome/Firefox smoke tests into GitHub Actions (Vitest unit suite of 63 tests already runs in CI).
- [ ] **External Trackers (AniList / MyAnimeList / Kitsu)**: Optional opt-in sync (future).
- [ ] **Canvas Image Descrambling**: Optional parameterized transforms for canvas-shuffled pages (future).
