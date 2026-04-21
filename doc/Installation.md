# Installation & Configuration

---

## Requirements

- Node.js 18 or later
- npm
- A Linux/macOS server (or local machine for development)

---

## Quick Start

```bash
git clone <repo>
cd daves-gaze
cp .env.example .env   # edit values as needed
npm install
npm run build
npm start
```

The site is now running at `http://localhost:3000`.

## Development

```bash
npm run dev   # build then start with nodemon (watches dist/ only)
```

---

## Environment Variables

Copy `.env.example` to `.env` and edit. Required variables are marked.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `SESSION_SECRET` | `daves-gaze-secret` | Express session secret — **change this** |
| `ADMIN_USERNAME` | `admin` | Admin login username |
| `ADMIN_PASSWORD` | `changeme123` | Admin login password — **change this** |
| `PHOTO_SOURCE` | `local` | `local` or `drive` |
| `DEFAULT_FOLDER_MODE` | `exports-prefer` | Site-wide folder mode (`exports-prefer`, `exports-only`, or `both`) |
| `LOCAL_PHOTO_ROOT` | `./sample-photos/galleries` | **Required.** Root photo directory — used for both serving and EXIF scanning |
| `GOOGLE_SERVICE_ACCOUNT_KEY_FILE` | `./config/google-api-config.json` | Drive service account key (Drive mode only) |
| `GOOGLE_DRIVE_ROOT_FOLDER_ID` | _(none)_ | Drive root folder ID (Drive mode only) |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARN`, or `ERROR` |
| `SITE_URL` | `http://localhost:3000` | Used in sitemap generation |

---

## Photo Serving: Local vs Google Drive

`PHOTO_SOURCE` controls how photos are served to visitors.

```
PHOTO_SOURCE=local   # serve files directly from LOCAL_PHOTO_ROOT (default, fastest)
PHOTO_SOURCE=drive   # serve via Google Drive API proxy
```

EXIF scanning always reads from `LOCAL_PHOTO_ROOT` regardless of `PHOTO_SOURCE`. For a production server where files are synced from Google Drive to local disk, `local` is the right choice — files are already on disk, no API calls needed.

In `drive` mode, photos are streamed from Google Drive via the `/drive-proxy/:id` route which supports HTTP range requests (enabling video seeking). Drive file IDs must be populated in the database first by running the EXIF scan with `PHOTO_SOURCE=drive`.

---

## Google Drive Setup

### 1. Create a Google Cloud project

Go to [console.cloud.google.com](https://console.cloud.google.com) → New Project → name it (e.g. `daves-gaze`).

### 2. Enable the Drive API

APIs & Services → Library → search **Google Drive API** → Enable.

### 3. Create a service account

APIs & Services → Credentials → Create Credentials → Service Account.

- Name: e.g. `daves-gaze-reader`
- Role: **Viewer**
- Under the service account's **Keys** tab → Add Key → Create New Key → JSON
- Save the downloaded file as `config/google-api-config.json`
- **Never commit this file to git** — add it to `.gitignore`

### 4. Share your photos folder

In Google Drive, right-click your top-level photos folder → Share → paste the service account email (e.g. `name@project.iam.gserviceaccount.com`) → Viewer.

### 5. Get the folder ID

Open the folder in Google Drive and look at the URL. It will look like:

```
https://drive.google.com/drive/folders/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs
```

The folder ID is the long alphanumeric string at the end of the URL — everything after `/folders/`. In this example the folder ID is `1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs`. Copy it into your `.env` file as `GOOGLE_DRIVE_ROOT_FOLDER_ID`.

### 6. Configure `.env`

```
PHOTO_SOURCE=drive
GOOGLE_SERVICE_ACCOUNT_KEY_FILE=./config/google-api-config.json
GOOGLE_DRIVE_ROOT_FOLDER_ID=1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs
LOCAL_PHOTO_ROOT=/Users/yourname/Library/CloudStorage/GoogleDrive-you@gmail.com/My Drive/Photos
```

### Notes

- The folder structure on Drive must mirror `LOCAL_PHOTO_ROOT` for paths to match
- Drive API has rate limits; the server caches folder listings for 5 minutes
- Photo management is done outside the app (service account is read-only)

---

## EXIF Scanning

```bash
npm run scan:exif                               # scan entire LOCAL_PHOTO_ROOT
npm run scan:exif:folder -- "2026/Venice"       # scan one subfolder
```

Or trigger from `/admin/database`. The database (`data/exif.db`) is a single SQLite file. It can be safely copied between server versions — schema migrations run automatically on startup. Delete it and rescan to start completely fresh.

### Drive mode scanning

When `PHOTO_SOURCE=drive`, the scan also walks the Google Drive tree after the EXIF scan to populate `drive_file_id`, `print_drive_file_id`, and `poster_drive_file_id` for each photo:

```bash
PHOTO_SOURCE=drive npm run scan:exif
PHOTO_SOURCE=drive npm run scan:exif:folder -- "2026/Venice/_web"
```

The Drive mapping step runs automatically after the local EXIF scan. The log reports how many files were mapped:

```
Drive ID mapping complete — web: 385 mapped, 650 not in DB; print: 12 mapped; posters: 3 mapped
```

"Not in DB" files are those in Drive but not scanned locally (raw files, originals in exports-only mode, etc.) — this is expected.

**Note:** when scoping with `--folder` to a `_web` subfolder, the Drive walk automatically expands to the parent folder so that sibling `_print` files and video companion JPEGs are also mapped.

### Copying the database to a remote server

```bash
rsync -avz --progress data/exif.db user@server:~/daves-gaze/data/exif.db
```

---

## Data Files

| File | Description |
|---|---|
| `data/exif.db` | SQLite database — photo metadata, keywords, Drive file IDs |
| `data/galleries.json` | Gallery and library configuration — passwords, order, sections |
| `data/site.json` | Site identity — name, logo, copyright, about page HTML |
| `data/sessions/` | Session files for logged-in users |
| `data/davesgaze.log` | Server log |

All files in `data/` are gitignored. They persist across deploys and must be backed up separately. The database can be copied directly between versions — migrations run automatically on startup.


---

## Diagnostic Tools

### `npm run inspect -- "/path/to/file.jpg"`

Reads any photo or video file using the same exiftool library as the scanner and prints:
1. **Scanner-extracted fields** — exactly what the scanner stores
2. **All tags returned by exiftool** — every non-null tag alphabetically

Use this to diagnose why a photo's metadata isn't appearing as expected.

### `GET /api/exif/debug?prefix=2026/Venice`

Returns up to 20 DB rows matching the path prefix with stored metadata and keywords.

### `GET /api/exif/criteria?minRating=3&keywords=Travel`

Tests the exact query used by criteria-based galleries. Shows matching counts and samples — useful for diagnosing why a photo or video is or isn't appearing in a gallery.
