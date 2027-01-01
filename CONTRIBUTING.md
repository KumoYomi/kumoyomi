# Contributing to KumoYomi

This repository (`KumoYomi/kumoyomi`, `0.6.1`) hosts the desktop browser extension. The companion Android app **Kumo** (`1.0.3`) is maintained separately at [KumoYomi/kumoyomi-android](https://github.com/KumoYomi/kumoyomi-android) with its [README](https://github.com/KumoYomi/kumoyomi-android/blob/HEAD/README.md) and [French guide](https://github.com/KumoYomi/kumoyomi-android/blob/HEAD/lite/README.md) at the repository root. Keep signing keys, user backups, reading history, cookies, and local settings out of Git. The two projects use [different licenses](README.md#license--privacy).

## Shared library format

Both `KumoYomi/kumoyomi` and [KumoYomi/kumoyomi-android](https://github.com/KumoYomi/kumoyomi-android) carry the portable exchange contract at [shared/README.md](shared/README.md) and the shared test fixture at [shared/fixtures/library-v1.json](shared/fixtures/library-v1.json). Library exchange between the browser extension and the Android app is manual (by JSON file or opt-in Google Drive) and stays separate from native browser-to-browser sync and each app's own full backup format. Whenever changing the exchange format or URL matching, keep `shared/README.md` and `shared/fixtures/library-v1.json` aligned across both repositories, use only public fictitious examples without personal data, and run the contract tests in both repositories. Browser extension releases in this repository use `vX.Y.Z` tags, and stable Android downloads are published at [KumoYomi/kumoyomi-android releases](https://github.com/KumoYomi/kumoyomi-android/releases/latest).

## Browser extension

Thank you for contributing to **KumoYomi**! Before opening a Pull Request, please check which repository matches your contribution.

| What you want to change | Target repository |
| --- | --- |
| Reader UI, library features, parser engine, i18n (`en`, `fr`, `es`, `zh`), extension APIs, tests | **`KumoYomi/kumoyomi`** (this repo) |
| Android app UI, Gradle build, Android reader features, Android-side exchange | [**`KumoYomi/kumoyomi-android`**](https://github.com/KumoYomi/kumoyomi-android) |
| Adding, fixing, or removing a specific manga website JSON config or `_templates/*.json` | [**`KumoYomi-Sources/extensions-source`**](https://github.com/KumoYomi-Sources/extensions-source) |

> **Neutral-shell policy:** Never commit real third-party scan/manga website URLs, copyrighted series titles, or scraped artwork into the browser extension. Use `tools/mock-manga-servers.mjs` and synthetic fixtures under `tests/fixtures/` when testing parser behavior.

---

## Development Setup

1. Clone the repository and install dependencies (`Node.js >= 22`, `pnpm`):
   ```bash
   pnpm install
   ```
2. Run type-checking and tests:
   ```bash
   pnpm typecheck
   pnpm test
   ```
3. Develop or preview:
   - **Firefox hot-reload**: `pnpm dev:firefox`
   - **Firefox production build**: `pnpm build:firefox` (load `.output/firefox-mv3/manifest.json` in `about:debugging#/runtime/this-firefox`)
   - **Chrome / Chromium build**: `pnpm build` (load `.output/chrome-mv3` in `chrome://extensions`)
   - **Standalone web UI preview (UI/layout work)**:
     ```bash
     node tools/mock-manga-servers.mjs --no-hotlink
     pnpm preview:web
     ```
     Then add `http://127.0.0.1:4179/repo/index.json` inside **Sources & Repos**.

---

## Codebase & Hierarchy Guidelines

Keep responsibilities cleanly separated along the existing architecture:

- **`src/core/`**: Zero React/DOM component coupling (`parser/`, `db/`, `offline/`, `image-loader/`, `extension/`, `updater/`, `i18n/`).
- **`src/features/<screen>/`**: Page-level React views tied to routes in `src/app/router.ts`.
- **`src/components/`**: Shared reusable visual primitives.
- **`src/core/i18n/`**: All user-facing UI strings **must** use `useTranslation()` and define matching keys across all four dictionaries (`locales/en.ts`, `locales/fr.ts`, `locales/es.ts`, `locales/zh.ts`). `src/core/i18n/types.ts` enforces completeness at compile time via `pnpm typecheck`.
- **Internal core error messages & code comments**: Write all new comments, JSDoc, and thrown `Error` messages in clear English (UI errors should still map cleanly or display readable messages).

---

## Reproducible Firefox AMO Build Verification

Whenever you modify `wxt.config.ts`, `package.json`, build config, or bundled assets, verify that both builds succeed cleanly as tested in [`.github/workflows/ci.yml`](.github/workflows/ci.yml):

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build:firefox
pnpm build
```

---

## Pull Request Checklist

- [ ] Code is clean, well-typed, and free of third-party site references in `src/`, `tests/`, or docs.
- [ ] Any UI text changes are added to all 4 locales (`en`, `fr`, `es`, `zh`) and checked with `pnpm typecheck`.
- [ ] `pnpm test` passes with all tests green (`vitest run`).
- [ ] `pnpm build:firefox` (and `pnpm build`) complete without errors.
- [ ] Pull request describes what changed, why, and how it was tested (Firefox version noted if runtime-tested).
