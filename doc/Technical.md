# Technical Reference

---

## Stack

| Layer | Technology |
|---|---|
| Server | Node.js + Express, TypeScript (compiled, no bundler) |
| Templates | Handlebars (`.hbs`) via `express-handlebars` |
| Client JS | TypeScript → plain ES2017 |
| Database | SQLite via `better-sqlite3` (`data/exif.db`) |
| Sessions | `session-file-store` → `data/sessions/` |
| Styling | Plain CSS with CSS custom properties |
| Lightbox / video | GLightbox |
| EXIF reading | `exiftool-vendored` |

---

## Build System

| Command | What it does |
|---|---|
| `npm run build:server` | Compiles `src/` → `dist/` via `tsconfig.json` |
| `npm run build:client` | Compiles `src/client/` → `public/js/` via `tsconfig.client.json` |
| `npm run build` | Runs both |
| `npm run dev` | Build then start with nodemon |
| `npm run scan:exif` | EXIF scan of `LOCAL_PHOTO_ROOT` |
| `npm run scan:exif:folder -- "path"` | Scan a specific subfolder |
| `npm run inspect -- "/path/to/file"` | Print all metadata from a file using exiftool |

---

## Project Structure

```
src/
  server.ts                   — Express app entry point
  config/
    exifDb.ts                 — SQLite schema, queries, upsert, computeGridSpan
    galleryDataLocal.ts       — Local filesystem photo/gallery logic
    galleryDataDrive.ts       — Google Drive photo logic
    galleryData.ts            — Dispatcher (local vs Drive)
    photoSource.ts            — PHOTO_SOURCE helpers, folder mode resolution, Drive URL helpers
    siteConfig.ts             — site.json loader/saver, copyrightNotice()
    logger.ts                 — File logger → data/davesgaze.log
  routes/
    main.ts                   — Home page
    gallery.ts                — /library/* folder browsing
    featured.ts               — /gallery/* criteria-based galleries
    admin.ts                  — All admin routes (/admin/*)
    manage.ts                 — /admin/library/:slug folder management
    exif.ts                   — /api/exif (public) + diagnostic endpoints (admin)
    driveProxy.ts             — /drive-proxy/:fileId — streams Drive files with range support
    sitemap.ts
  middleware/auth.ts
  scripts/
    scanExif.ts               — EXIF scanner (run via npm run scan:exif)
    inspectExif.ts            — Diagnostic metadata inspector
  client/
    main.ts                   — Header, slideshow, EXIF modal, homepage panels
    splash.ts                 — Floating photo drift animation
    admin.ts                  — Two-section drag-to-reorder for photo ordering
views/
  index.hbs                   — Home page
  gallery.hbs                 — Library folder view + slideshow
  featured.hbs                — Criteria gallery view + slideshow
  gallery-listing.hbs         — /gallery listing page
  galleries.hbs               — /library listing page
  print.hbs                   — Print order page
  partials/
    header.hbs, footer.hbs
    photo-card.hbs            — Public photo card (used in gallery.hbs, featured.hbs)
    admin-order-card.hbs      — Admin order card (used in gallery-edit.hbs, gallery-order.hbs)
  admin/
    dashboard.hbs
    homepage.hbs
    exif.hbs
    gallery-edit.hbs          — Library folder manage page
    gallery-edit-curated.hbs  — Individual curated gallery manage page
    gallery-manage.hbs        — Curated gallery list (sections + ordering)
    login.hbs
public/
  css/style.css
  vendor/glightbox/
data/
  exif.db                     — SQLite database (gitignored)
  galleries.json              — Gallery/library config (gitignored)
  # (site.json is in config/)
  davesgaze.log               — Server log
```

---

## URL Structure

### Public routes

| URL | Description |
|---|---|
| `/` | Home page |
| `/gallery` | Curated gallery listing |
| `/gallery?id=x&keywords=Travel&minRating=3` | Criteria-based gallery view |
| `/gallery/keyword/Travel` | Keyword-path gallery |
| `/gallery/rated/4` | Rating gallery (4★ or higher) |
| `/gallery/rated/4?exact=1` | Exactly 4★ |
| `/library` | Library folder listing |
| `/library/trips/venice` | Library folder view |
| `/about` | About page + contact form |
| `/contact` | 301 redirect to `/about` |
| `/print?url=...` | Print order page |
| `/sitemap.xml` | Auto-generated sitemap |
| `/drive-proxy/:id` | Streams a file from Google Drive (Drive mode only); supports HTTP range requests |

### Admin routes (login required)

| URL | Description |
|---|---|
| `/admin` | Admin dashboard |
| `/admin/homepage` | Homepage configuration (splash, drift, featured galleries) |
| `/admin/database` | Database management — EXIF scan, upload `exif.db`/`galleries.json`, archives |
| `/admin/data-explorer` | Browse indexed photos by rating or keyword |
| `/admin/galleries` | Manage curated galleries — sections, ordering, section assignment |
| `/admin/gallery/gal-xxx` | Manage individual curated gallery (settings, cover photo, photo order) |
| `/admin/library/trips/venice` | Manage library folder (settings, cover, order) |
| `/admin/library/_root` | Manage root library folder |
| `/admin/site` | Site settings (name, logo, favicon, copyright, about page) |

### API routes

| URL | Access | Description |
|---|---|---|
| `/api/exif?url=...` | Public | EXIF metadata lookup (used by ⓘ button) |
| `/api/exif/debug?prefix=...` | Admin | DB diagnostic — rows matching path prefix |
| `/api/exif/criteria?minRating=3&keywords=Travel` | Admin | Query diagnostic |

---

## Database Schema

The SQLite database at `data/exif.db` has three tables. Schema migrations run automatically on startup — existing databases are updated safely without data loss.

### `photos`

One row per scanned file, keyed by `local_path` (path relative to `LOCAL_PHOTO_ROOT`).

| Column | Type | Description |
|---|---|---|
| `local_path` | TEXT PK | Relative path from `LOCAL_PHOTO_ROOT`, e.g. `2026/paris/_web/DSC01234.jpg` |
| `drive_file_id` | TEXT | Google Drive file ID — populated by Drive mapping step when `PHOTO_SOURCE=drive` |
| `file_name` | TEXT | Bare filename, e.g. `DSC01234.jpg` |
| `folder_path` | TEXT | Parent portion of `local_path`, e.g. `2026/paris/_web` |
| `title` | TEXT | EXIF/XMP title tag |
| `caption` | TEXT | EXIF/XMP description or caption tag |
| `rating` | INTEGER | Star rating 1–5 (from Lightroom/XMP) |
| `label` | TEXT | Colour label (Red, Yellow, Green, etc.) |
| `date_taken` | TEXT | ISO 8601 capture date/time |
| `camera_make` | TEXT | Camera manufacturer |
| `gps_lat` | REAL | GPS latitude |
| `gps_lon` | REAL | GPS longitude |
| `gps_alt` | REAL | GPS altitude in metres |
| `width` | INTEGER | Image width in pixels |
| `height` | INTEGER | Image height in pixels |
| `poster_url` | TEXT | For videos: URL of companion JPEG poster frame |
| `print_url` | TEXT | Local URL of high-res `_print` version if one exists |
| `print_drive_file_id` | TEXT | Drive file ID of the `_print` version (Drive mode only) |
| `poster_drive_file_id` | TEXT | Drive file ID of the companion JPEG poster for videos (Drive mode only) |
| `scanned_at` | TEXT | ISO 8601 timestamp of last EXIF scan |

### `photo_keywords`

One row per keyword per photo, including both leaf keywords and all their ancestors.

| Column | Type | Description |
|---|---|---|
| `local_path` | TEXT FK | References `photos.local_path` |
| `keyword` | TEXT | Full keyword path, e.g. `Themes\|Night scenes` or just `Travel` |
| `is_leaf` | INTEGER | 1 if this is a leaf keyword; 0 if it's an ancestor |

### `keywords`

One row per unique keyword across the entire library, maintained by `rebuildKeywordCounts()`.

| Column | Type | Description |
|---|---|---|
| `keyword` | TEXT PK | Full keyword path |
| `parent` | TEXT | Parent keyword path (null for root keywords) |
| `label` | TEXT | Display label (last segment of the path) |
| `photo_count` | INTEGER | Number of photos tagged with this exact keyword |

---

### Useful queries

**Photos with the highest ratings:**
```bash
sqlite3 data/exif.db "SELECT local_path, rating FROM photos WHERE rating >= 4 ORDER BY rating DESC, date_taken DESC LIMIT 10;"
```

**Check Drive IDs are populated for a folder:**
```bash
sqlite3 data/exif.db "SELECT local_path, drive_file_id FROM photos WHERE folder_path LIKE '2026/paris/%' LIMIT 10;"
```

**Photos that have a print version with a Drive ID:**
```bash
sqlite3 data/exif.db "SELECT local_path, print_drive_file_id FROM photos WHERE print_drive_file_id IS NOT NULL LIMIT 10;"
```

**Videos and their companion poster Drive IDs:**
```bash
sqlite3 data/exif.db "SELECT local_path, poster_url, poster_drive_file_id FROM photos WHERE poster_url IS NOT NULL LIMIT 10;"
```

**All leaf keywords and their photo counts:**
```bash
sqlite3 data/exif.db "SELECT keyword, photo_count FROM keywords WHERE photo_count > 0 ORDER BY photo_count DESC LIMIT 20;"
```

**Photos tagged with a specific keyword:**
```bash
sqlite3 data/exif.db "SELECT p.local_path, p.rating FROM photos p JOIN photo_keywords k ON p.local_path = k.local_path WHERE k.keyword = 'Themes|Night scenes' AND k.is_leaf = 1 ORDER BY p.date_taken;"
```

**Summary stats:**
```bash
sqlite3 data/exif.db "SELECT COUNT(*) as total, SUM(CASE WHEN drive_file_id IS NOT NULL THEN 1 ELSE 0 END) as has_drive_id, SUM(CASE WHEN print_url IS NOT NULL THEN 1 ELSE 0 END) as has_print FROM photos;"
```

---

## `site.json` Structure

Stored at `data/site.json`. Not committed to git. Created automatically with defaults on first run.

```json
{
  "siteName":           "Dave's Gaze",
  "copyrightName":      "Dave's Gaze Photography",
  "copyrightStartYear": 2005,
  "logoUrl":            null,
  "faviconUrl":         null,
  "showSiteName":       true,
  "aboutHtml":          "<h1>About</h1><p>...</p>"
}
```

**`siteName`** — used in the header logo text, footer, browser tab titles, and the splash screen.

**`copyrightName`** — the name in the `©` notice in the footer.

**`copyrightStartYear`** — the start year for the copyright range. Combined with the current year to produce e.g. `© 2005–2026 Dave's Gaze Photography. All rights reserved.` If equal to the current year, renders as `© 2026` with no range.

**`logoUrl`** / **`faviconUrl`** — path relative to `LOCAL_PHOTO_ROOT` for a custom logo image or favicon. If null, the built-in SVG eye logo and SVG favicon are used. E.g. `site/logo.png` → served at `/photos/galleries/site/logo.png`.

**`showSiteName`** — if `false`, only the logo image (or SVG) is shown in the header with no text beside it.

**`aboutHtml`** — HTML content for the About page bio section. Edited via a Quill rich-text editor at `/admin/site`. Supports H1–H3, bold, italic, links, and ordered/unordered lists.

All values are editable at `/admin/site` — no need to edit the file directly.

---

## `galleries.json` Structure

Stored at `data/galleries.json`. Not committed to git.

```json
{
  "library": {
    "_root": {
      "password": "secret",
      "visible": true,
      "folderMode": "exports-only",
      "childDisplay": "grouped",
      "defaultOrder": "date"
    },
    "trips/venice": {
      "password": null,
      "visible": true,
      "folderMode": "exports-only",
      "childDisplay": "grouped",
      "defaultOrder": "date",
      "coverPhoto": "DSC01234.jpg",
      "photoOrder": [
        "DSC01234.jpg",
        "DSC01235.jpg"
      ]
    }
  },
  "galleries": [
    {
      "id": "gal-1776326105579",
      "title": "Venice Carnival",
      "description": "Masks and costumes.\n\nA second paragraph.",
      "audioFile": "0_Music/waltz.mp3",
      "minRating": 4,
      "keywords": ["Travel|Italy|Venice"],
      "side": "auto",
      "isFeatured": true,
      "defaultOrder": "date",
      "sectionId": "sec-1234567890-0",
      "coverPhoto": "trips/venice/_web/DSC01234.jpg",
      "photoOrder": [
        "trips/venice/_web/DSC01234.jpg",
        "trips/venice/_web/DSC01235.jpg"
      ]
    }
  ],
  "gallerySections": [
    {
      "id": "sec-1234567890-0",
      "title": "Travel",
      "description": "Camera, Laptop, and Towel — I'm ready."
    }
  ],
  "homepage": {
    "splash": { "minRating": 3, "keywords": [] },
    "drift":  { "minRating": 4, "keywords": ["Travel"] }
  }
}
```

### Key field notes

**`library[slug].coverPhoto`** — bare filename of the cover photo for this folder. The server resolves the full path at runtime, checking the `_web` subfolder first.

**`library[slug].photoOrder`** — ordered array of bare filenames. Photos in this list appear first (in order); remaining photos follow in `defaultOrder`. An empty array means all photos use the default order.

**`library[slug].defaultOrder`** — `"date"` (default), `"filename"`, or `"random"`. Controls how unordered photos are sorted. `"date"` and `"filename"` are identical for camera-named files (YYYYMMDD prefix).

**`galleries[].id`** — stable unique identifier in the form `gal-<timestamp>`. Generated automatically on first save. Never changes after assignment.

**`galleries[].audioFile`** — path to an audio file relative to `LOCAL_PHOTO_ROOT`. Plays during the gallery slideshow and during the home page featured panel mini-slideshow (auto-plays when panel is scrolled into view, muted by default with a toggle button next to "Go to Gallery").

**`galleries[].photoOrder`** — ordered array of `local_path` values (relative to `LOCAL_PHOTO_ROOT`). Photos in this list appear first; remaining matching photos follow in `defaultOrder`.

**`galleries[].defaultOrder`** — same as library folders. Controls sort order for unordered photos.

**`galleries[].sectionId`** — optional reference to a `gallerySections` entry by `id`. Controls which section this gallery appears under on the `/gallery` listing page. Galleries with no `sectionId` appear in an "Other" group at the bottom.

**`galleries[].coverPhoto`** — `local_path` of the photo to use as the card cover image on the gallery listing page. Set via the gallery manage page. Falls back to the first matching photo if not set or if the photo no longer matches the gallery criteria.

**`gallerySections[]`** — optional array of section definitions. If present, the gallery listing page groups galleries under section headers. Sections have a required `title` and optional `description`. Ordered array — sections appear in the order listed. If empty or absent, galleries are shown as a flat list.

**`library["_root"]`** — settings for the root library folder (`/library`), including optional password protection, folder mode, and default ordering. Uses the reserved slug `_root` to avoid ambiguity.

---

## Photo Grid Layout

Gallery and library folder photo grids use CSS Grid masonry layout. Each photo card gets a `grid-row: span N` value computed server-side from the photo's stored `width` and `height` dimensions:

```
span = ceil((colWidth * h/w + gap) / rowHeight)
```

where `colWidth = 300px`, `gap = 9px`, `rowHeight = 10px`. Photos without stored dimensions default to span 25 (~250px). This produces a left-to-right reading order while accommodating different aspect ratios naturally.

---

## Custom Handlebars Helpers

| Helper | Usage | Description |
|---|---|---|
| `eq` | `{{#if (eq a b)}}` | Strict equality |
| `neq` | `{{#if (neq a b)}}` | Strict inequality |
| `not` | `{{#if (not val)}}` | Logical NOT |
| `gt` | `{{#if (gt a b)}}` | Greater than |
| `ternary` | `{{ternary cond a b}}` | Inline conditional |
| `isEven` | `{{#if (isEven @index)}}` | Even index check |
| `inc` | `{{inc @index}}` | Increment (1-based counter) |
| `json` | `{{json obj}}` | JSON stringify |
| `year` | `{{year}}` | Current year |

---

## Folder Mode Resolution

Each library folder can have its own `folderMode` setting. The effective mode for any folder is resolved by walking up the ancestor chain:

1. Check the folder's own setting in `galleries.json`
2. Check parent folder, grandparent, etc.
3. Fall back to `DEFAULT_FOLDER_MODE` env var (default: `exports-prefer`)

This applies to both the Library browser and criteria-based Gallery queries.

| Mode | Behaviour |
|---|---|
| `exports-prefer` | Show `_web` exports if they exist, otherwise originals |
| `exports-only` | `_web` exports only; nothing shown if no `_web` folder |
| `both` | Originals and `_web` exports merged |
