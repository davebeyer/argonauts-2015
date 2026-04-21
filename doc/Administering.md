# Administering Dave's Gaze

---

## Signing In

A ghost sign-in button (person icon, 80px circle) appears in the bottom-right corner of every page — completely invisible until hovered, then fades in. Click it to go to the login page. Pressing Enter submits the form.

When signed in, the same position shows a ghost sign-out button (door-arrow icon). Hovering for one second reveals a tooltip. A **Logout** button also appears on the `/admin` dashboard.

Credentials are set via `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env`.

---

## Admin Pages

All admin pages are under `/admin` and require login.

### `/admin` — Dashboard

Links to all admin sections. Shows four stat tiles: photos indexed, videos indexed, curated gallery count, and last EXIF scan time (relative, e.g. "3 hours ago").

### `/admin/homepage` — Homepage Configuration

Configure what appears on the home page:

- **Splash background** — photos selected by keyword + rating criteria, crossfading behind the site title
- **Drifting photos** — photos floating across the splash screen, selected by their own criteria
- **Galleries** — link to `/admin/galleries` for managing featured gallery scroll panels

### `/admin/galleries` — Manage Galleries

This page manages gallery organisation — sections, ordering, and section assignment. Each gallery appears as a compact row showing its title, home page badge, and controls.

**Sections** — at the top of the page. Sections group galleries into headed groups on the `/gallery` listing page. Add sections with **+ Add Section**, each requiring a title and optional description. Drag the handle (⠿) to reorder sections. Remove a section to move its galleries to Unsectioned. If no sections are defined, galleries appear as a flat list.

**Gallery rows** — one per gallery, grouped under their section. Drag the handle (⠿) to reorder within a section. Use the **Section** dropdown on each row to reassign a gallery to a different section. Click **Manage** to open the full gallery settings page. Click **Remove** to delete a gallery.

Click **Save All** to persist section definitions and gallery ordering/assignment. Individual gallery settings (title, criteria, audio, etc.) are saved separately from the manage page.

#### Gallery IDs

Each gallery has a stable unique ID in the form `gal-<timestamp>`, assigned automatically the first time it is saved. IDs never change after assignment. Duplicate IDs are resolved automatically on save.

### `/admin/gallery/gal-xxx` — Manage Individual Gallery

Full management page for a single curated gallery, reached by clicking **Manage** on the galleries page or **Manage Gallery** when viewing the gallery. Two panels:

**Settings** — title, description, audio file, minimum rating, keywords, section assignment, photo side (for home page panels), default ordering, and home page toggle. Saved via **Save Settings**.

**Cover Photo & Order** — two-section photo ordering interface identical to the library folder manage page:

**Custom Order** (gold-tinted) — photos pinned to the top. Drag within to rearrange. Click ↓ to demote.

**Default Order** — remaining matching photos in configured order. Click ↑ to promote.

**Set Cover** — click on any photo's Set Cover button to designate it as the card image on the gallery listing page. The current cover path is shown at the top; click **Clear Cover** to remove it. Cover changes save immediately without a page reload.

**Clear Custom Order** — removes all manual ordering with confirmation.

Changes to photo order save automatically.

### `/admin/site` — Site Settings

Two panels:

**Identity** — site name (used in header, footer, browser tabs), copyright name, copyright start year (the end year is always the current year, updated automatically), logo image path, favicon path, and a checkbox to show/hide the site name beside the logo. All paths are relative to `LOCAL_PHOTO_ROOT`.

**About Page** — Quill rich-text editor for the About page bio content. Supports H1, H2, H3, bold, italic, links, and ordered/unordered lists. The H1 heading is centre-aligned to match the rest of the site. Changes take effect immediately on save.

A **Site Settings** card on the dashboard links here.

### `/admin/database` — Database Management

Everything that gets data *into* the server lives on one page.

**Current state** — photo/video counts indexed, on-disk sizes of `exif.db` and `galleries.json`, and the configured `LOCAL_PHOTO_ROOT`.

**Scan EXIF metadata** — trigger a full scan of `LOCAL_PHOTO_ROOT` or select a specific subfolder from the dropdown. Progress is logged to `data/davesgaze.log`. The scan is disabled when `LOCAL_PHOTO_ROOT` is missing or unreadable (e.g. on a cloud server with no local photos) — upload a pre-built DB instead.

**Upload database & config** — drop a new `exif.db` and/or `galleries.json` directly onto the server. Each file is validated before it replaces the live copy; the previous version is archived under `data/archive/` with a timestamp. The SQLite connection is reopened automatically; no server restart needed.

**Recent archives** — lists the last 10 versions of each file kept under `data/archive/`. Roll back by copying an archive file over the current one and restarting the server.

Old URLs `/admin/exif` and `/admin/import` permanently redirect here.

### `/admin/data-explorer` — Data Explorer

Read-only browser over the indexed library.

**Ratings Browser** — photo counts per star rating (1–5). Each row has:
- *Exactly* — only photos with that exact rating
- *Or higher* — that rating and above

**Keyword Browser** — all indexed keywords with photo counts. Click any keyword to open a filtered gallery view.

### `/admin/library/:slug` — Manage Library Folder

Reached by clicking the **Manage Folder** button when browsing any library folder while logged in as admin. Works at any folder depth (e.g. `/admin/library/2026/venice`).

**Folder title display:** Folder names are converted to display titles by replacing hyphens and underscores with spaces and capitalising each word. A single-digit sort prefix (e.g. `1_` or `3-`) is automatically stripped — `1_Best Of` displays as **Best Of**, `0_Music` as **Music**. This applies at all levels of the library hierarchy.

**Settings:**
- Password protection (leave blank for public)
- Visibility toggle
- **Folder mode** — `exports-prefer`, `exports-only`, or `both`. Shows which mode is currently effective and whether it comes from this folder's own setting, an ancestor folder, or the site default
- **Default ordering** — By capture date / By filename / Random
- Child galleries display — `grouped` (sub-gallery cards shown above photos) or `flat` (all descendant photos merged)

**Audio** — set slideshow background audio via a text field in the Settings panel. Enter a path relative to `LOCAL_PHOTO_ROOT` (e.g. `0_Music/track.mp3`). Leave blank for no audio.

**Cover Photo & Order** — two-section interface:

**Custom Order** (gold-tinted) — photos pinned to the top of the folder view. Drag within to rearrange. Click ↓ or drag down to unpin.

**Default Order** — remaining photos in the configured default order. Click ↑ or drag up to pin.

**Clear Custom Order** — clears all manual ordering with confirmation.

Click **Set Cover** on any photo to make it the folder's representative image in library listings. Cover changes save immediately. Ordering saves automatically. Settings require the **Save Settings** button.

---

## Diagnostic Tools

### `npm run inspect -- "/path/to/file"`

Reads any photo or video file using the same exiftool library as the EXIF scanner and prints two sections:

1. **Scanner-extracted fields** — exactly what the scanner stores: title, caption, rating, label, date, dimensions, keywords
2. **All tags returned by exiftool** — every non-null tag alphabetically

```bash
npm run inspect -- "/Users/dave/Photos/2026/venice/_web/DSC01234.jpg"
```

### `GET /api/exif?url=/photos/galleries/path/to/photo.jpg`

Returns all stored EXIF metadata for a photo from the database. This is what the **ⓘ** info button calls when viewing a photo. Public endpoint — no login required.

### `GET /api/exif/debug?prefix=2026/venice` (admin only)

Returns up to 20 database rows matching the given path prefix. Useful for verifying a scan ran correctly.

### `GET /api/exif/criteria?minRating=3&keywords=Travel` (admin only)

Tests the exact query used by criteria-based galleries. Returns rating counts, keyword match counts, and combined query results.

---

## Log File

The server logs to `data/davesgaze.log`. Set `LOG_LEVEL` in `.env`:

| Level | What's logged |
|---|---|
| `ERROR` | Errors only |
| `WARN` | Errors and warnings |
| `INFO` | Normal operation — one line per folder scanned, scan completion |
| `DEBUG` | Every individual file scanned |

`INFO` is recommended for production. Use `DEBUG` temporarily when diagnosing scan issues.

---

## Database Management

The EXIF database lives at `data/exif.db`. It is a standard SQLite file.

**Copying to a remote server:**
```bash
rsync -avz --progress data/exif.db user@server:~/daves-gaze/data/exif.db
```

**Starting fresh:** delete `data/exif.db` and run `npm run scan:exif`. The schema is recreated automatically.

**Upgrading versions:** the database can be copied directly between versions — schema migrations run automatically on startup and add any new columns without data loss.

---

## `galleries.json`

Gallery configuration is stored at `data/galleries.json`. It is created automatically and updated via the admin UI. It should not be committed to git.

When upgrading to a new version, this file can be copied directly — it is backward-compatible unless a version's release notes say otherwise.

Structure overview: see [Technical Reference](Technical.md#galleriesjson-structure).

---

## About & Contact

The About page (`/about`) contains both the bio section and the contact form. The bio content is managed via `/admin/site` → About Page using the Quill rich-text editor — the photographer controls the heading and all body content.

`/contact` (GET) redirects to `/about`. The contact form POST still works at `/contact`.

---

## Password Protection

Any library folder can be password-protected via its **Manage Folder** settings page. Leave the password field blank to make a folder public.

### Hierarchy

Password protection is **hierarchical** — setting a password on a folder automatically protects all of its descendant folders that don't have their own password set.

The rule is: when a visitor requests a folder, the system walks up the ancestor chain (from the requested folder toward the root) and finds the **nearest ancestor with a password set**. That ancestor's password is what the visitor must enter. Examples:

| Folder requested | Password set on | Result |
|---|---|---|
| `/Travel/Venice` | `/Travel` | Prompted for `/Travel` password |
| `/Travel/Venice` | `/Travel/Venice` | Prompted for `/Travel/Venice` password (own password takes precedence) |
| `/Travel/Venice` | Both `/Travel` and `/Travel/Venice` | Prompted for `/Travel/Venice` password (nearest ancestor wins) |
| `/Travel/Venice` | `_root` only | Prompted for `_root` password |
| `/Travel/Venice` | None | No password required |

### Session behaviour

Once a visitor correctly enters a password for a folder (e.g. `/Travel`), their browser session records that the `/Travel` password has been entered. They can then freely browse any descendant folder (`/Travel/Venice`, `/Travel/Paris`, etc.) without being prompted again, for the lifetime of their browser session.

If a visitor navigates directly to a deep descendant (e.g. `/Travel/Venice/Carnival`) that is protected by an ancestor (`/Travel`), they are shown the password prompt for `/Travel`. After entering it correctly they are returned directly to the page they originally requested — not just to `/Travel`.

### Admin bypass

Logged-in admins are never shown password prompts, regardless of folder protection settings. This applies to all folders including the `_root` library folder.

### Root library folder

The root Library page (`/library`) can also be password-protected via `/admin/library/_root`. Its password is stored under the `_root` key in `galleries.json` and participates in the same hierarchy — it is the last ancestor checked for any library folder that has no other password set on an ancestor.
