# KumoYomi Browser Extension Privacy Policy

**Effective date:** December 31, 2026  
**Extension:** KumoYomi (Firefox Add-on ID: `kumoyomi@kumoyomi.app`)

---

## 1. Zero Data Collection (`data_collection_permissions: none`)

KumoYomi collects, transmits, logs, sells, or shares **zero personal data, telemetry, analytics, crash reports, or reading activity**.

KumoYomi has **no backend server** of its own. All core features run 100% locally inside your browser.

---

## 2. Local Storage Only (Default)

By default, all extension state is stored exclusively on your device using your browser's local storage (`IndexedDB` database `kumoyomi-db`, `storage.local` / `storage.session`, and `sessionStorage` / `localStorage`):

- User preferences (UI language, reader layout settings, notification preference, custom categories)
- Installed external JSON source repository manifests and source configurations
- Followed library series, chapter read states, reading history, and cached covers / offline downloaded chapters

You can inspect, export (`Settings → Export backup`), or permanently wipe this data at any time.

---

## 3. Optional Google Drive Sync (Opt-In)

KumoYomi offers an **entirely optional, opt-in** Google Drive Sync feature (`Settings → Google Drive Sync`) to synchronize your library, reading progress, installed source configurations, and preferences across browsers.

- **Direct Browser ↔ Your Own Google Drive**: Sync traffic goes exclusively between your browser and Google's official OAuth/Drive APIs (`accounts.google.com`, `www.googleapis.com`, `oauth2.googleapis.com`). There is **no KumoYomi server**, relay, or third-party intermediary (`data_collection_permissions: none` remains unchanged).
- **Minimal Scopes Only**:
  - `https://www.googleapis.com/auth/drive.appdata`: Grants KumoYomi access **only** to its own hidden private `appDataFolder` (including the browser sync file `kumoyomi-sync-v1.json`) inside your Google Drive. KumoYomi cannot list, read, or modify any of your other Google Drive files.
  - `https://www.googleapis.com/auth/userinfo.email`: Used solely to display your connected Google account email in Settings, to confirm the account for transfers and to pass `login_hint` for silent OAuth token renewal.
- **Local Token Handling & Revocation**: OAuth access tokens are stored strictly locally in `browser.storage.local`. Clicking **Disconnect** immediately revokes the token with Google and clears it from local storage while keeping your local library intact.

### Optional exchange with Android

Library exchange between the browser extension and the Android app is manual and never runs automatically. You can export a [portable JSON file](shared/README.md) locally or manually send it through opt-in Google Drive to the app's private Drive area. Each file contains public title and chapter links, titles, favorite status, visible category labels, timestamps, and available reading positions. These files are readable text, so store them privately. The exchange excludes account data, authentication tokens, cookies, settings, installed extensions, and downloaded pages. The Android app skips titles kept only in hidden categories.

The two platforms use separate files named `kumoyomi-portable-android-v1.json` and `kumoyomi-portable-browser-v1.json`. A send replaces the last transfer from that platform and does not modify the other platform's transfer or the full browser sync file. Receiving a file displays a preview before anything changes. Applying it can add local favorites and update reading positions, and a pending position is kept locally until the corresponding chapter list loads. Native browser-to-browser sync remains independent, and if you have enabled it, confirmed changes can later sync to your other browsers. Disconnecting does not itself delete previously sent files from Drive.

The companion Android app **Kumo** is maintained at [KumoYomi/kumoyomi-android](https://github.com/KumoYomi/kumoyomi-android) and uses Google Play services for Drive authorization. Its [README](https://github.com/KumoYomi/kumoyomi-android/blob/HEAD/README.md) describes local storage and network use.

---

## 4. Network Connections

KumoYomi never sends requests to KumoYomi developers or third-party analytics providers.

Network requests are initiated **exclusively** toward:
1. External source repository URLs that **you explicitly add** in **Sources & Repos** (for example, GitHub raw repository URLs).
2. Website origins defined inside the JSON source configurations **you choose to enable or read**.
3. Official Google OAuth & Drive API endpoints (`accounts.google.com`, `www.googleapis.com`, `oauth2.googleapis.com`) **only if you explicitly opt in** to Google Drive Sync in Settings.

---

## 5. Browser Permissions Explained

- **`storage` & `unlimitedStorage`**: Persist your local library, settings, cached cover blobs, downloaded offline chapters, and (if opted in) your local Google OAuth access token without premature browser quota eviction.
- **`alarms`**: Schedule periodic local background chapter update checks and (if opted in) periodic Google Drive sync at the intervals you choose in Settings.
- **`notifications`**: Display optional local browser notifications when background checks detect new unread chapters (can be disabled in Settings).
- **`identity`**: Power the optional opt-in Google Drive OAuth 2.0 sign-in flow (`browser.identity.launchWebAuthFlow` and `getRedirectURL`) across Chrome and Firefox without any KumoYomi backend server. Unused unless you explicitly click **Connect Google Drive** in Settings.
- **`declarativeNetRequest` & `declarativeNetRequestWithHostAccess`**: Set compliant `Referer` / `Origin` headers on extension-initiated fetches to enabled manga/CDN hosts so covers and chapter pages load without hotlink errors.
- **`tabs` & `scripting` (`tabHide` on Firefox)**: Open or focus the KumoYomi reader tab, assist with human challenge popups on sites you access, hide cleared background verification helper tabs cleanly from Firefox's tab strip so they do not clutter your open tabs, and read/fetch directly from a tab you already cleared in the browser when cookies are partitioned.
- **`host_permissions` / `optional_host_permissions`**: Required only to fetch series metadata and images from whichever arbitrary external source repositories and websites you choose to configure (and `googleapis.com` when you opt into Google Drive Sync). On the Firefox AMO *Listed* build (`optional_host_permissions`), host access is requested strictly on user interaction.
- **Launcher content script (`https://kumoyomi.github.io/*`)**: Runs exclusively on KumoYomi's official GitHub Pages portal so the website can detect whether KumoYomi is installed and open your local extension tab (or prefill a shared `?add-repo=` URL) on click. No browsing history or external pages are ever read.

---

## 6. Contact

If you have privacy questions or discover a security issue, open an issue in the public repository:  
https://github.com/KumoYomi/kumoyomi/issues
