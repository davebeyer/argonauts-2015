# Dave's Gaze — Claude Code Briefing

Photography portfolio web application. Node.js + Express + TypeScript + Handlebars + SQLite.

Before making significant architectural changes, read `doc/Decisions.md`.
Machine-specific context (LOCAL_PHOTO_ROOT, current version, local notes) is in `CLAUDE.local.md` (gitignored).

---

## Build & Run

```bash
npm install          # also copies GLightbox vendor files via postinstall
npm run build        # compiles src/ → dist/ and src/client/ → public/js/
npm start            # node dist/server.js
npm run dev          # build + nodemon (watches dist/ only)

npm run scan:exif                          # EXIF scan of LOCAL_PHOTO_ROOT (requires a readable LOCAL_PHOTO_ROOT; runs regardless of PHOTO_SOURCE)
npm run scan:exif:folder -- "2026/Venice" # scan one subfolder
npm run inspect -- "/path/to/file.jpg"    # print all metadata from a file
```

**Always rebuild before testing changes.** The app runs from `dist/`, not `src/`.

---

## Project Structure

```
src/
  server.ts                  — Express entry point, static routes, middleware
  config/
    exifDb.ts                — SQLite schema, all DB queries, upsertPhoto
    galleryDataLocal.ts      — Filesystem + DB-based gallery/photo logic
    galleryDataDrive.ts      — Legacy Drive API gallery logic (mostly superseded)
    galleryData.ts           — Dispatcher: local mode → filesystem, drive mode → DB
    photoSource.ts           — PHOTO_SOURCE helpers, Drive URL resolution, fallback warnings
    siteConfig.ts            — config/site.json loader/saver
    drive.ts                 — Google Drive API: list, stream, range requests, walk tree
    logger.ts                — File + console logger → data/davesgaze.log
  routes/
    main.ts                  — Home page, about page
    gallery.ts               — /library/* folder browsing
    featured.ts              — /gallery/* criteria/rating/keyword galleries
    admin.ts                 — All /admin/* routes
    manage.ts                — /admin/library/:slug folder management
    exif.ts                  — /api/exif and diagnostic endpoints
    driveProxy.ts            — /drive-proxy/:fileId with HTTP range support
    contact.ts, print.ts, sitemap.ts
  middleware/auth.ts
  scripts/
    scanExif.ts              — EXIF scanner (requires LOCAL_PHOTO_ROOT; populates drive_file_id when Drive is configured)
    inspectExif.ts
  client/
    main.ts                  — Slideshow, EXIF modal, homepage panels
    splash.ts                — Homepage drift animation
    admin.ts                 — Drag-to-reorder for gallery management
config/
  google-api-config.json     — Service account key (gitignored; see -EXAMPLE)
  site.json                  — Site identity config (gitignored; see -EXAMPLE)
data/
  exif.db                    — SQLite database (gitignored)
  galleries.json             — Gallery/library config (gitignored)
  sessions/                  — Session files (gitignored)
  davesgaze.log              — Server log (gitignored)
views/                       — Handlebars templates (.hbs)
public/css/style.css
```

---

## Two Operating Modes

### `PHOTO_SOURCE=local` (default)
- Photos served directly from `LOCAL_PHOTO_ROOT` via `express.static`
- Gallery browsing uses the local filesystem (`readdirSync`)
- EXIF scanning reads files from disk with exiftool
- Fast; suitable for a server that has the photos on local disk

### `PHOTO_SOURCE=drive`
- Photos served via `/drive-proxy/:fileId` — streams from Google Drive API with range request support
- Gallery browsing uses the EXIF DB entirely — **no filesystem access at all**
- Use this mode for cloud servers (AWS etc.) with no local photo directory
- Also use on a local machine to test cloud server behaviour — behaviour is identical

**Drive mode always uses the DB for browsing, never the filesystem, even when LOCAL_PHOTO_ROOT exists on disk.** This ensures local testing matches cloud deployment exactly.

### EXIF scanning
- Gated on `LOCAL_PHOTO_ROOT` resolving to a readable directory — **not** on `PHOTO_SOURCE`. A photographer running the server in Drive mode on their laptop can still run a local scan.
- When Google Drive is configured (`GOOGLE_DRIVE_ROOT_FOLDER_ID` + readable service-account key), the scan also walks the Drive tree and populates `drive_file_id` / `print_drive_file_id` / `poster_drive_file_id`. The resulting `exif.db` is directly usable on a Drive-mode server.
- On a cloud server with no local photos, scanning is blocked in both the CLI (`npm run scan:exif`) and the admin UI — upload `exif.db` from the Import Database page instead.
- See `driveConfigured()` and `localRootReadable()` in `src/config/photoSource.ts`.

---

## Key Architectural Rules

### Photo URL resolution
- Always use `photoRowToUrl(row)` to convert a DB row to a URL — it handles Drive proxy vs local automatically and emits WARN if drive_file_id is missing
- Never construct `/photos/galleries/...` URLs directly in route code
- For poster/audio URLs stored as local paths, use `driveUrlForLocalPath()` (sync, DB lookup) or `driveUrlForLocalPathAsync()` (async, also tries Drive API — used for audio files not in DB)
- `driveUrlForLocalPath()` can be called with `silent=true` to suppress the WARN (used internally by the async version)

### Drive mode warnings
- Any request that falls back to serving from local disk in Drive mode should emit `logger.warn()`
- A middleware on `/photos/galleries` catches any static file served from disk in Drive mode
- Do not use `console.warn` — always use `logger.warn`

### Database
- SQLite in WAL mode (Write-Ahead Log) — allows concurrent reads during writes. Do not change this.
- Schema is defined once in `initSchema()` in `exifDb.ts`. No migration system — start fresh with a new scan if schema changes.
- One row per photo/video in `photos` table, keyed by `local_path` (path relative to `LOCAL_PHOTO_ROOT`)
- Companion JPEGs (same basename as a video) are **never** given their own DB rows. Their Drive file ID is stored as `poster_drive_file_id` on the video row.
- `_print` folder photos are in the DB (for print ordering) but **excluded from all gallery/rating/keyword queries** via SQL `WHERE folder_path NOT LIKE '%/_print'`
- `idx_photos_folder` index on `folder_path` — essential for DB-based browsing performance

### Gallery config
- `data/galleries.json` is the source of truth for gallery settings, photo order, passwords, sections
- `data/exif.db` is the source of truth for photo metadata, keywords, ratings, Drive file IDs
- These two files together define the complete site state

### Slug vs folder path
- Library URLs use slugified names: `2026/2026-02-01-paris`
- DB `folder_path` uses original names: `2026/2026-02-01_Paris/_web`
- `slugToFolderPathPrefix()` in `galleryDataLocal.ts` bridges these — it matches slug segments against DB paths

### _web and _print folders
- `_web` — web-resolution exports; what visitors see
- `_print` — high-resolution exports for print ordering; never shown in galleries
- `folderMode` controls whether `_web`, originals, or both are shown (per-folder, inherits from ancestors)

### Page titles
- Always use `siteSuffix()` (defined in `server.ts`, available as `res.locals`) for page titles
- Format: `"Page Name | Site Name"` — never hardcode "Dave's Gaze"

### Slideshow
- Timer always drives advancement (5s interval) for both photos and videos
- Videos start playing when shown; `onended` can advance early if video ends before timer
- Never suppress the timer for video items

---

## Coding Conventions

- Use `logger.warn/info/debug/error` — never `console.log/warn/error`
- TypeScript throughout — no `any` casts without a comment explaining why
- Handlebars helpers: `eq`, `neq`, `not`, `gt`, `ternary`, `isEven`, `inc`, `json`, `year`
- CSS uses custom properties (vars) — see `public/css/style.css` for the design tokens
- Client TypeScript compiles separately via `tsconfig.client.json` → `public/js/`

---

## Files That Must Not Be Committed

- `config/google-api-config.json` — service account private key
- `config/site.json` — site identity (use `config/site.json-EXAMPLE` as template)
- `data/exif.db` — database (regenerated by scanning)
- `data/galleries.json` — gallery config (created/edited via admin UI)
- `data/sessions/` — session files
- `.env` — environment variables (use `.env.example` as template)
- `dist/` — compiled output (regenerated by `npm run build`)
- `public/js/` — compiled client JS

---

## Setup on a New Machine

```bash
git clone <repo>
cd daves-gaze
cp .env.example .env                                    # edit values
cp config/site.json-EXAMPLE config/site.json            # edit values
cp config/google-api-config.json-EXAMPLE config/google-api-config.json  # replace with real key
npm install
npm run build
npm start
```

Then copy `data/exif.db` and `data/galleries.json` from an existing deployment, or run `npm run scan:exif` to populate the database from scratch.
