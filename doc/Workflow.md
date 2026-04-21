# Photographer Workflow

This document covers everything a photographer needs to know to manage their library and publish to the web using Dave's Gaze — from Lightroom through to a live gallery.

---

## The Core Idea

Dave's Gaze is read-only. You never upload photos through the website or manage them there. Instead:

1. **Lightroom** is the single source of truth — ratings, keywords, titles, captions, and all metadata live here
2. **Google Drive for Desktop** syncs your photo folders to the cloud automatically
3. **Dave's Gaze** scans the synced folder to read metadata into a database, then serves galleries dynamically based on the keywords and ratings you already set

Updating the website after a shoot: develop → keyword → export → scan. Done.

---

## Folder Structure

Your photo library lives in a single root folder on your Mac (e.g. `~/Photos/Library`). This folder is synced to Google Drive using **Google Drive for Desktop** (stream mode or mirror mode — either works). Dave's Gaze points its `LOCAL_PHOTO_ROOT` environment variable at this folder.

Organise however you like — by year, trip, event, or any other scheme. A typical structure:

```
Library/
  2026/
    2026-02-10_Venice/
      _web/           ← exported web-size photos (served by the website)
      _print/         ← optional full-resolution prints
      DSC01234.jpg    ← original (not served unless folderMode=both)
  2025/
    2025-07-04_Iceland/
      _web/
  0_Music/            ← audio files for gallery slideshows
  Best Of/
```

Only the `_web` subfolders (and optionally `_print`) are served by the website in the default `exports-only` folder mode — originals stay private.

### Naming folders for display order

Folders are listed alphabetically by default. To control the order they appear in the Library, prefix the folder name with a single digit followed by `_` or `-`:

```
1_Best Of/
2_Travel/
3_Themes/
0_Music/
```

The prefix is stripped when showing the folder title to visitors — `1_Best Of` displays as **Best Of**, `0_Music` as **Music**. This works at any depth.

---

## Lightroom Workflow

### 1. Cull and develop as usual

Select keepers and apply your normal develop settings. Nothing special is needed here.

### 2. Set keywords and ratings

Keywords and ratings are what power the gallery system.

**Keywords** — build a hierarchy in Lightroom's Keyword List panel. Suggested structure:

```
Travel
  └─ France
       └─ Paris
       └─ Normandy
  └─ Mexico
       └─ Puerto Vallarta
Sports
Themes
  └─ Night scenes
  └─ Action
```

When you apply a leaf keyword like `Paris`, Lightroom automatically propagates it to `France` and `Travel`. A photo tagged `Paris` is automatically included in any gallery filtered by `Travel`, `France`, or `Paris`.

**Include a `Travel` top-level keyword** if you want captions derived automatically from location. A photo tagged `Travel|France|Paris` will display "Paris" as its slideshow caption with no separate caption field needed. It will also appear in `/gallery/keyword/Travel`, `/gallery/keyword/Travel/France`, and `/gallery/keyword/Travel/France/Paris` keyword galleries.

**Ratings** — press `1`–`5` in Library or Develop. A rating of 3 or higher is a reasonable threshold for website-worthy photos.

### 3. Optionally add a Title and/or Caption

In the Metadata panel (Library module):

- **Title** — shown as a headline in the photo info modal and slideshow
- **Caption** — shown in the slideshow corner overlay

If no caption is set but the photo has a `Travel|...|City` keyword, the city name is used automatically.

### 4. Export to `_web` subfolder

Export the photos you want on the website:

- **Export Location:** Same folder as original photo, subfolder: **`_web`**
- **File Naming:** keep original filename
- **Metadata:** All Metadata (ratings and keywords must be included)

**Tip:** After configuring once, use **Shift-Cmd-Option-E** (Mac) to re-export selected photos with the same settings — no dialog.

#### Recommended `_web` export settings

| Setting | Value |
|---|---|
| Long edge | 3000px |
| Don't Enlarge | ✓ checked |
| Quality | 80 |
| Resolution | 72 PPI |
| File size limit | off |
| Color space | **sRGB** |
| Sharpen for | Screen, Standard |

Always export as **sRGB** for web — browsers ignore AdobeRGB/ProPhoto profiles on most displays, producing shifted colors. File size limits degrade JPEG quality unpredictably; a consistent quality setting is better (typically 1–3MB per photo at quality 80).

#### A note on watermarks

Skip watermarks. A visible watermark is trivially removed with modern editing tools or simply cropped out — it provides no real protection while degrading every viewer's experience of the work. Export clean.

For print protection, `_print` exports (see below) are kept at full resolution but served only when explicitly requested — the downscaled `_web` versions aren't useful for large-format printing anyway.

### 5. Videos

Lightroom does not embed metadata (ratings, keywords) into MP4/MOV files on export. To include videos in keyword- and rating-based galleries:

1. Rate and keyword the video clip in Lightroom's Library module as usual
2. Right-click the video → **Capture Frame** — Lightroom saves a JPEG still with the same base filename (e.g. `clip.mp4` → `clip.jpg`), carrying the full catalogue metadata
3. **Verify the JPEG filename matches exactly** — same base name, no `-1` suffix. Rename if Lightroom appended anything
4. Export the video to `_web` as usual. The companion JPEG stays in place — it is not exported, only used by the scanner

During scanning, Dave's Gaze detects the companion JPEG, reads its rating/keywords/title/caption, and applies them to the video. The JPEG is excluded from gallery and library views and used as the video's poster thumbnail.

### 6. Export to `_print` subfolder (optional)

For photos you want to make available for ordering as prints, export a full-resolution copy to a `_print` subfolder:

- **Export Location:** Same folder as original, subfolder: **`_print`**
- **File Naming:** keep original filename

#### Recommended `_print` export settings

| Setting | Value |
|---|---|
| Long edge | None — full original resolution |
| Don't Enlarge | N/A |
| Quality | 100 |
| Resolution | 300 PPI |
| File size limit | off |
| Color space | **AdobeRGB (1998)** |
| Sharpen for | None |

Export at full resolution — a modern 24–61MP sensor produces files large enough for 20×26" prints at 300 PPI, covering all practical sizes. Use **AdobeRGB** for print (professional labs can use the wider gamut; sRGB would leave quality on the table). Apply no sharpening — labs apply their own output sharpening.

During scanning, Dave's Gaze detects `_print` files and stores their URL. A print icon appears on those photos in the gallery grid, linking to an order page.

### 7. Run the EXIF scan

```bash
npm run scan:exif                               # scan everything
npm run scan:exif:folder -- "2026/Venice"       # scan one folder
```

Or trigger from `/admin/database` in the browser.

**Scanned formats:** `.jpg .jpeg .png .webp .avif .gif .mp4 .mov .webm .ogg`

At INFO log level, one line is logged per folder entered and completed, plus companion JPEG and `_print` detection results. Set `LOG_LEVEL=DEBUG` in `.env` for per-file logging.

After scanning, copy the database to your server:

```bash
rsync -avz --progress data/exif.db user@server:~/daves-gaze/data/exif.db
```

---

## Keyword-Based Captions

If a photo has no explicit caption, Dave's Gaze uses the last segment of its deepest `Travel|...` keyword as a location caption:

- `Travel|France|Paris` → **"Paris"**
- `Travel|Mexico|Isla Mujeres` → **"Isla Mujeres"**

If a real caption is set in Lightroom, it always takes precedence. In slideshows, title and caption are shown together in the bottom-right corner as `Title — Caption`.

---

## Galleries vs Library

**Galleries** (`/gallery`) — curated collections defined by keyword + rating criteria. Each gallery shows all matching photos from across your entire library, regardless of folder structure. Add and configure galleries in the admin panel at `/admin/galleries`.

Photos in a gallery are ordered by capture date by default. You can pin specific photos to appear first using the **Order Photos** button on the gallery management page — drag photos between the **Custom Order** (pinned) and **Date Order** sections. New photos that match the gallery criteria automatically appear at the end in date order without requiring any changes.

Gallery descriptions support paragraphs — blank lines between paragraphs are honoured on both the gallery page and the home page featured panels. Long descriptions scroll within their container.

**Library** (`/library`) — a direct mirror of your folder structure on disk. Browse any folder and see its photos and sub-folders exactly as organised. Photos within a folder are shown in filename order (which is capture-date order for camera-named files) by default. You can pin photos to specific positions using the **Cover Photo & Order** section of the folder's manage page.

---

## Photo Folder Mode

Controls which files are shown when a `_web` exports subfolder exists. Set site-wide in `.env` and overridden per-folder in the Manage Library Folder settings. Child folders inherit from their nearest configured ancestor.

| Mode | Behaviour |
|---|---|
| `exports-prefer` | Show `_web` exports if they exist, otherwise show originals |
| `exports-only` | Show `_web` exports only; nothing shown if no `_web` folder |
| `both` | Show originals and `_web` exports merged |

`DEFAULT_FOLDER_MODE` in `.env` sets the site-wide default (recommended: `exports-only` for a clean production site).
