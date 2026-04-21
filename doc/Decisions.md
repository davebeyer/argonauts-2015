# Architectural Decisions

This document captures significant design decisions, the problems they solved, and why alternatives were rejected. Read this before making structural changes to the codebase.

---

## Drive mode uses DB for browsing, not the Drive API

**Decision:** In `PHOTO_SOURCE=drive` mode, library folder browsing (`/library/*`) uses the EXIF database to reconstruct the folder hierarchy rather than calling the Google Drive API.

**Why:** The Drive API approach (listing folder contents via API calls) was the original implementation. It was extremely slow — loading `/library` took minutes because it required recursive API calls to build the folder tree. The Drive API has rate limits, latency, and no ability to do the kind of SQL queries needed for filtering, sorting, and searching.

**How it works:** Every photo row in the DB has a `folder_path` column (`2026/paris/_web`). `SELECT DISTINCT folder_path FROM photos` gives the complete folder tree. Immediate child folders are extracted in JavaScript by finding the next path segment after the parent prefix. This query is fast even at 200,000 photos because of the `idx_photos_folder` index.

**Implication:** The DB must be populated before Drive mode browsing works. EXIF scanning runs wherever `LOCAL_PHOTO_ROOT` is readable (see "EXIF scanning is gated on LOCAL_PHOTO_ROOT" below), then `data/exif.db` is copied or uploaded to the server.

---

## Drive mode and local mode behave identically regardless of filesystem availability

**Decision:** When `PHOTO_SOURCE=drive`, the filesystem is never used for browsing or photo URL resolution — even if `LOCAL_PHOTO_ROOT` exists and is accessible on disk.

**Why:** We want to be able to test cloud server behaviour on a local development machine. If Drive mode fell back to the filesystem when available, local testing would pass but cloud deployment would fail. By making Drive mode unconditionally DB-only, a local machine with `PHOTO_SOURCE=drive` behaves exactly like an AWS server with no photo directory.

**Implication:** `LOCAL_PHOTO_ROOT` is only used by local mode and EXIF scanning. Its default is `/LOCAL-PHOTO-ROOT-NOT-SET` — an obviously wrong path — so any accidental local-disk access in Drive mode produces a clear 404 and WARN log rather than silently serving files.

---

## EXIF scanning is gated on LOCAL_PHOTO_ROOT, not PHOTO_SOURCE

**Decision:** `npm run scan:exif` and the admin-UI scan button are gated on whether `LOCAL_PHOTO_ROOT` resolves to a readable directory (`localRootReadable()` in `photoSource.ts`), independent of `PHOTO_SOURCE`. The Drive file-ID mapping step runs whenever Google Drive is configured (`driveConfigured()`), also independent of `PHOTO_SOURCE`.

**Why:** An earlier design gated scanning on `PHOTO_SOURCE !== 'drive'`, which forced the photographer to flip their local server into local mode before every scan — even though the laptop had both the photos on disk *and* the Drive credentials. The mode flip added friction without preventing anything: scanning is only meaningful when the photos are on disk, which is exactly what `localRootReadable()` already tests for. Likewise, populating `drive_file_id` is useful whether the local machine happens to be in Drive mode or local mode — the resulting DB is valuable for any Drive-mode server.

**Correct workflow:**

1. On a machine that has the photos on local disk (typically the photographer's laptop) and has Drive credentials configured, run `npm run scan:exif` — or use the admin UI. It does not matter what `PHOTO_SOURCE` is set to on that machine.
2. The scan walks `LOCAL_PHOTO_ROOT` with exiftool; if Drive is also configured, it then walks `GOOGLE_DRIVE_ROOT_FOLDER_ID` and populates `drive_file_id` / `print_drive_file_id` / `poster_drive_file_id` on the rows it just wrote.
3. Upload the resulting `data/exif.db` to the cloud server from the Import Database page (or copy it with `rsync` / `scp`).

**Cloud server:** The scan is still effectively unavailable on a cloud server because there are no photos on disk, so `LOCAL_PHOTO_ROOT` cannot be made readable. The CLI exits with an error and the admin UI shows an explanatory panel pointing at Import Database.

---

## Companion JPEGs never get their own DB rows

**Decision:** When the EXIF scanner finds a JPEG with the same base name as a video in the same folder (e.g. `C0017.jpg` alongside `C0017.mp4`), it does not create a DB row for the JPEG. Instead, its Drive file ID is stored as `poster_drive_file_id` on the video row, and its local path is stored as `poster_url`.

**Why:** Companion JPEGs are not independent photos — they are poster frames for videos. If they had their own DB rows, they would appear as duplicate still images in gallery views alongside the video. They would also appear in rating and keyword searches.

**How they're used:** The `poster_drive_file_id` is used to serve the companion image via Drive proxy as the video thumbnail in gallery grids and as the gallery card cover photo for video-only folders. The companion removal filter in `getPhotosInFolderLocal` and `getPhotosInFolderFromDb` removes any `.jpg` whose base name matches a video in the same folder from the display list.

---

## `_print` folders are excluded at the SQL query level

**Decision:** All gallery, rating, and keyword queries include `WHERE folder_path NOT LIKE '%/_print' AND folder_path != '_print'`. The `deduplicatePreferWeb` function also checks `isPrint` as a secondary filter.

**Why:** `_print` folders contain high-resolution versions of photos intended for print ordering. They have the same metadata (rating, keywords, captions) as the `_web` versions because they're scanned from the same source files. Without explicit exclusion, they appear alongside the `_web` versions in all gallery views, doubling every photo.

**Why not filter in the route layer:** The filtering happens at the DB query level because it affects row counts (pagination), not just display. If we filtered after fetching, paginated galleries would show fewer items per page than expected.

**`_print` rows remain in the DB** because they need `print_drive_file_id` for print ordering functionality. They're just excluded from all public-facing queries.

---

## Gallery browsing uses slugified names; DB uses original folder names

**Decision:** Library URLs use slugified folder names (`/library/2026/2026-02-01-paris`). The DB stores original folder names with underscores and mixed case (`folder_path = '2026/2026-02-01_Paris/_web'`). The translation is done by `slugToFolderPathPrefix()`.

**Why:** URL slugs should be clean and URL-safe. Original folder names often contain underscores, spaces, and mixed case that look bad in URLs. Slugification converts `2026-02-01_Paris` to `2026-02-01-paris` (underscores to hyphens, lowercase).

**How translation works:** `slugToFolderPathPrefix()` fetches all distinct `folder_path` values from the DB, strips `_web`/`_print` suffixes, and finds the first path whose slugified segments match the requested slug. This is done in-memory after a single DB query, not with per-segment DB lookups.

---

## SQLite WAL mode

**Decision:** The database runs in WAL (Write-Ahead Log) mode, set via `db.pragma('journal_mode = WAL')` on every connection.

**Why:** SQLite's default journal mode locks the entire database file for writes, blocking all readers. During an EXIF scan (which writes thousands of rows), this would block every web request. WAL mode allows concurrent readers while a write is in progress. This is essential when the admin runs a scan while visitors are browsing the site.

**Note:** WAL mode creates two additional files alongside `exif.db`: `exif.db-wal` and `exif.db-shm`. These are normal and should be included when copying the database between machines. Do not delete them while the server is running.

---

## `site.json` is in `config/`, `galleries.json` is in `data/`

**Decision:** Site identity (name, copyright, logo, about page) is stored in `config/site.json`. Gallery configuration (passwords, photo order, sections) is stored in `data/galleries.json`.

**Why `config/` for site.json:** Site identity is semi-permanent configuration that changes rarely and is set by the photographer. It belongs with other configuration files. It's also less critical to back up than `galleries.json` (its content can be re-entered via the admin UI in a few minutes).

**Why `data/` for galleries.json:** Gallery configuration changes frequently through normal admin use — reordering photos, setting passwords, creating sections. It must be backed up and transferred together with `exif.db` when migrating servers. Keeping all runtime-mutable state in `data/` makes backup simple: `rsync data/`.

---

## HTTP range requests in the Drive proxy

**Decision:** `/drive-proxy/:fileId` supports `Range:` request headers, returning `206 Partial Content` responses.

**Why:** Without range support, video seeking is impossible — the browser would need to download the entire file from the beginning every time the user scrubs to a different position. For large video files (multi-GB), this makes videos effectively unusable. The Drive API supports range requests natively via the `Range` header in the download request.

---

## The `folderMode` system

**Decision:** Each library folder can have an explicit `folderMode` setting (`exports-only`, `exports-prefer`, `both`) that is inherited by descendants if not overridden. The effective mode for any folder is resolved by walking up the ancestor chain.

**Why:** Different parts of the library may have different structures. Some folders may have `_web` exports alongside originals; others may only have originals. The mode controls which files are shown to visitors. Inheritance means you set `exports-only` at the root and only override where needed, rather than configuring every folder.

**`exports-only` is the recommended default** for most photographers using the Lightroom export workflow — it ensures only curated web-resolution exports are shown, never originals.

---

## Curated galleries use stored criteria, not live queries

**Decision:** Curated galleries store their `minRating` and `keywords` in `galleries.json`. When a gallery is viewed, these criteria are queried against the DB at request time to produce the photo list.

**Why this is good:** Adding or re-rating photos automatically updates gallery contents without any admin action. The gallery always reflects the current state of the library.

**Implication:** Gallery contents can change between server restarts as the DB changes. `photoOrder` in `galleries.json` provides a stable ordering override for specific photos, but unordered photos use the gallery's `defaultOrder`.
