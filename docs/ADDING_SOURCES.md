# Adding & Authoring KumoYomi Sources

KumoYomi parses websites using **declarative JSON configs** interpreted by [`ParserEngine`](../src/core/parser/engine.ts) and validated by [`validator.ts`](../src/core/parser/validator.ts).

To share sources with everyone, submit Pull Requests to the separate modular community repository:
[**`KumoYomi-Sources/extensions-source`**](https://github.com/KumoYomi-Sources/extensions-source).

> **1 file = 1 independent source.** Contributors only add `sources/<lang>/<id>.json` — never edit `index.json`, `bundle.json`, or `README.md` manually. GitHub Actions validates and regenerates them automatically on merge.

---

## 1. Modular Repository Layout

```text
extensions-source/
├── _templates/              # 9 reusable theme templates (also built into KumoYomi)
├── _examples/               # Starter JSON examples (template, HTML, REST API, scriptJson)
├── sources/
│   └── <lang>/              # ISO language directory (fr, en, es, zh, ...)
│       └── <id>.json        # One independent source file per website
├── scripts/
│   ├── new-source.mjs       # Generator CLI for a single source file
│   ├── convert-mihon.mjs    # 9-theme Mihon/Keiyoushi converter (single or --out-dir batch)
│   └── validate-and-build.mjs
├── index.json               # Auto-generated manifest
└── bundle.json              # Auto-generated self-contained bundle
```

When KumoYomi receives a GitHub repository URL (`https://github.com/owner/repo`), `repositoryService.ts` resolves it to `raw.githubusercontent.com/<owner>/<repo>/main/index.json` (with `master` fallback) and loads every referenced template and source file.

Users can also paste **`https://github.com/keiyoushi/extensions-source`** directly in **Sources & Repos** to browse and install compatible theme-based extensions across 26+ languages without creating JSON files first.

---

## 2. Which Sites Are Easy vs. Hard to Add?

### Easy (~8 lines) — Extend One of the 9 Built-In Templates
KumoYomi bundles and mirrors all 9 templates inside `_templates/`:
`madara`, `mangathemesia`, `origines`, `pizzareader`, `fuzzydoodle`, `mmrcms`, `scanreader`, `iken`, `blossomscans`.

```json
{
  "id": "atelier-scans-fr",
  "name": "Atelier Scans",
  "lang": "fr",
  "extends": "madara",
  "baseUrl": "https://atelier-scans.example",
  "iconUrl": "https://atelier-scans.example/favicon.ico",
  "vars": {
    "mangaSubString": "manga"
  }
}
```

Use the CLI inside `extensions-source`:
```bash
node scripts/new-source.mjs --name "Atelier Scans" --url "https://atelier-scans.example" --lang fr --template madara
```

### Easy / Medium — Custom SSR HTML, JSON APIs, or `<script>` Hydration
Supported natively without TypeScript:
- Server-rendered HTML (`responseType: "html"` or omitted) with CSS selectors, regexes, `labelMatch`, `joinAll`, and `replace`.
- REST JSON APIs (`responseType: "json"`) and AJAX HTML-inside-JSON (`responseType: "json-html"` with `jsonHtmlPath`).
- **Client-side filtering / sorting / pagination** when an API returns the full catalog (`clientFilterFields`, `clientSort`, `clientPaginate`, `excludeIf`, `pageSize`) plus chapter sorting (`sortByNumber: "desc" | "asc"`).
- **Embedded `<script>` JSON hydration** (`__NEXT_DATA__`, `__NUXT__`, `ts_reader.run(...)`) using `responseType: "json"` + `request.scriptJson` (`selector` and/or `regex`).
- Sequential / numbered CDN pages via `numberedPages` (`countJsonPath`, `baseUrlJsonPath`, `padStart`, `extension`, `stripSuffixes`, `stripTokensFromScript`).
- Session cookies via `warmupUrl`, anti-hotlink `Referer`/`Origin` headers (via DNR), and Cloudflare human verification (popup + deduplicated pinned tab proxy).

### Hard / Currently Unsupported (Requires Core Engine Changes)
1. **Dynamic client-side payload encryption / AES-encrypted API responses** or per-request HMAC signatures calculated in obfuscated JS.
2. **HTML `<canvas>` tile descrambling / image shuffling**.
3. **Multi-step dynamic CSRF token logins / GraphQL persisted queries requiring runtime token scraping before each request**.

*(Tracked in [ROADMAP.md](ROADMAP.md).)*

---

## 3. Source Schema Reference

Enforced by [`src/core/types/source.ts`](../src/core/types/source.ts) and [`interpolateTemplate`](../src/core/parser/httpClient.ts):

### Top-Level Fields
- `id` (required): lowercase alphanumeric + hyphens, matching filename `<id>.json`
- `name` (required): display name
- `lang` (required): ISO code (`"fr"`, `"en"`, `"es"`, `"zh"`, ...), matching `sources/<lang>/` folder
- `baseUrl` (required): `http://` or `https://` origin without trailing `/`
- `iconUrl` (optional): valid `http://` or `https://` favicon/logo URL (displayed in Sources & Repos grid and Explore pills)
- `nsfw` (optional): `true` for 18+ sources
- `extends` (optional): ID of one of the 9 templates in `_templates/`
- `vars` (optional): key-value template overrides (`mangaPath`, `mangaSubString`, `mangaUrlDirectory`, `itemPath`, `chapterPath`, etc.)
- `warmupUrl` (optional): initial GET URL to acquire session cookies before requests

### Template Variables (`{{...}}`)
| Variable | Meaning |
| --- | --- |
| `{{baseUrl}}` | Source `baseUrl` without trailing `/` |
| `{{page}}` / `{{pageZero}}` | 1-based / 0-based page number |
| `{{query}}` / `{{encodedQuery}}` | Raw / URL-encoded search query |
| `{{mangaUrl}}` / `{{mangaUrlSlash}}` / `{{mangaSlug}}` | Selected manga URL, slash-normalized URL, or final path segment |
| `{{chapterUrl}}` / `{{chapterUrlSlash}}` / `{{chapterSlug}}` | Selected chapter URL, slash-normalized URL, or final path segment |
| `{{vars.<key>}}` | Custom per-source value from `source.vars.<key>` |

### `RequestConfig`
- `method`: `"GET"` (default) or `"POST"`
- `url`, `headers`, `queryParams`, `formBody`, `jsonBody`
- `responseType`: `"html"` (default), `"json"`, or `"json-html"` (`jsonHtmlPath`)
- `scriptJson`: `{ "selector": "script#__NEXT_DATA__" }` and/or `{ "regex": "ts_reader\\.run\\((\\{[\\s\\S]*?\\})\\)\\s*;?" }`

### `FieldExtractor`
- HTML: `selector` (string or fallback array), `attr` (`"text"`, `"ownText"`, `"html"`, `"href"`, `["data-src", "src"]`, ...), `labelMatch`, `joinAll`
- JSON: `jsonPath` (dot path or fallback array), `jsonTemplate` (`"Chapter {{num}} - {{title}}"`)
- Post-processing: `regex`, `replace`, `prefix`, `suffix`, `decodeHtmlEntities`, `absoluteUrl`, `trim`

### Endpoints
1. **Catalogues (`popular`, `latest`, `search`)**: `request`, `itemSelector` or `itemsPath`, `fields` (`title`, `url`, optional `cover`, `latestChapter`), pagination (`hasNextPageSelector`, `hasNextPageJsonPath`, `hasNextPageCalc`), optional `clientFilterFields`, `clientSort`, `clientPaginate`, `excludeIf`, `pageSize`.
2. **Series Details (`mangaDetails`)**: `request`, `fields` (`title` required; optional `cover`, `author`, `artist`, `description`, `status`, `genres`, `altTitles`), optional `statusMap`.
3. **Chapter List (`chapters`)**: `request` or `"fallbackInline": true`, `fields` (`title`, `url`, optional `date`, `chapterNumber`), `"sortByNumber": "desc"` or `"reverseOrder": true`.
4. **Chapter Pages (`pages`)**: `request` + HTML `itemSelector` + `imageUrl`, JSON `itemsPath` + `imageUrl`, OR `numberedPages`.

---

## 4. Testing Your Source Locally

1. Open KumoYomi → **Sources & Repos** → **Import JSON (.json)** or **Paste JSON** *(all 9 built-in templates are already available automatically in KumoYomi)*.
2. Click **Inspect** on your source card to run the live 3-stage debugger (Popular/Latest/Search → Details & Chapters → Pages + Page 1 anti-hotlink preview & latency).
3. Validate inside `extensions-source`:
   ```bash
   node scripts/validate-and-build.mjs --check
   ```

---

## 5. AI-Assisted Source Authoring Prompt

````markdown
Task: Add one independent KumoYomi JSON source file for `<SITE_URL>` in `KumoYomi-Sources/extensions-source`.

Instructions:
1. Read `KumoYomi/docs/ADDING_SOURCES.md` and check `_templates/` in `extensions-source` (9 reusable templates: `madara`, `mangathemesia`, `origines`, `pizzareader`, `fuzzydoodle`, `mmrcms`, `scanreader`, `iken`, `blossomscans`).
2. Inspect `<SITE_URL>` (Popular/Latest/Search, Details, Chapters, Pages, image `Referer` requirements, NSFW rating).
   - If it matches one of the 9 templates, keep the file minimal (~8–20 lines) using `"extends"`.
   - If custom, start from `_examples/` (`02-custom-html.json`, `03-custom-json-api.json`, `04-script-hydration.json`), using `request.scriptJson` for `<script>` hydration, `clientFilterFields` if search is client-side, and `sortByNumber: "desc"`.
   - If the site uses canvas descrambling or per-request JS AES/HMAC signing, stop and explain why instead of writing broken config.
3. Save ONLY `sources/<lang>/<id>.json` (never edit `index.json`, `bundle.json`, or `README.md` manually).
4. Run `node scripts/validate-and-build.mjs --check`, verify in KumoYomi (Import JSON + Inspect + Reader), and open a PR against `main`.
````

---

## 6. Converting Existing Mihon / Keiyoushi Extensions (9 Themes)

Using [`tools/mihon-converter/convert.mjs`](../tools/mihon-converter/convert.mjs) (or `extensions-source/scripts/convert-mihon.mjs`):

```bash
# Single source
node tools/mihon-converter/convert.mjs --input /path/to/keiyoushi/src/fr/example --out-dir ./sources

# Entire language directory (1 file per source)
node tools/mihon-converter/convert.mjs --input /path/to/keiyoushi/src/en --out-dir ./sources
```

Always inspect and verify every converted config inside KumoYomi before opening a PR.
