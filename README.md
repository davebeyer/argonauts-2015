# Dave's Gaze Photography

A self-hosted photography portfolio that turns your existing Lightroom library into a live website — with no duplicate effort.

Most photography websites require manual uploads, separate captioning, and constant synchronisation as your library grows. Dave's Gaze takes a different approach: it reads directly from the folder structure you already use in Lightroom and Google Drive, serving galleries dynamically based on the ratings and keywords you set as part of your normal editing workflow.

**The photographer's workflow stays the same.** Rate your photos. Apply keywords. Export to a `_web` subfolder. Run a scan. The website updates automatically — new photos appear in every matching gallery, captions are derived from location keywords, and the home page populates itself.

**No vendor lock-in.** Photos stay in your own Google Drive. The database is a single SQLite file regenerated at any time by rescanning. The site runs on any Linux server.

---

## Documentation

### [Workflow](doc/Workflow.md)
The complete photographer's guide: Lightroom keywording and rating conventions, export settings for `_web` and `_print` subfolders, video handling with companion JPEGs, running the EXIF scan, and how galleries and captions work.

### [Installation](doc/Installation.md)
Setting up the server: environment variables, Google Drive integration, EXIF scanning, and the database.

### [Deployment](doc/Deployment.md)
Step-by-step deployment to AWS EC2 (Amazon Linux 2023) with nginx, pm2, and Let's Encrypt — including running multiple Node sites on the same instance.

### [Administering](doc/Administering.md)
The admin panel reference: homepage configuration, gallery management, EXIF scanning, the ratings and keyword browsers, per-folder settings, diagnostic API endpoints, log levels, and database management.

### [Printing](doc/Printing.md)
Making photos available to order as fine art prints: the `_print` subfolder workflow, current placeholder UI, and the planned Prodigi + Stripe integration for Phase 2.

### [Technical Reference](doc/Technical.md)
Stack, build system, project structure, URL reference, database schema, `galleries.json` format, Handlebars helpers, and folder mode resolution.

---

## Quick Start

```bash
cp .env.example .env   # set LOCAL_PHOTO_ROOT and admin credentials at minimum
npm install
npm run build
npm start
```

See [Installation](doc/Installation.md) for full setup instructions.
