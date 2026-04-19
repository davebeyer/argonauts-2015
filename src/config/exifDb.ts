import Database from 'better-sqlite3';
import { resolveFolderMode, defaultFolderMode } from './photoSource';
import path from 'path';
import fs from 'fs-extra';

const DB_PATH = path.join(__dirname, '../../data/exif.db');

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
    if (_db) return _db;
    fs.ensureDirSync(path.dirname(DB_PATH));
    _db = new Database(DB_PATH);
    _db.pragma('journal_mode = WAL');
    _db.pragma('foreign_keys = ON');
    initSchema(_db);
    return _db;
}

function initSchema(db: Database.Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS photos (
            -- local_path is the stable primary key: always set from local scan.
            -- It is the file path relative to LOCAL_PHOTO_ROOT,
            -- e.g. "Trips/Iceland/img001.jpg"
            local_path      TEXT PRIMARY KEY,

            -- drive_file_id is populated separately by the Drive mapping step.
            -- NULL until that step has run for this file.
            drive_file_id   TEXT,

            file_name       TEXT NOT NULL,
            folder_path     TEXT NOT NULL,  -- parent portion of local_path
            title           TEXT,
            caption         TEXT,
            rating          INTEGER,
            label           TEXT,
            date_taken      TEXT,
            camera_make     TEXT,
            camera_model    TEXT,
            lens_model      TEXT,
            focal_length    TEXT,
            shutter_speed   TEXT,
            aperture        TEXT,
            iso             INTEGER,
            gps_lat         REAL,
            gps_lon         REAL,
            gps_alt         REAL,
            width           INTEGER,
            height          INTEGER,
            poster_url      TEXT,
            print_url       TEXT,
            print_drive_file_id TEXT,
            poster_drive_file_id TEXT,
            scanned_at      TEXT NOT NULL
        );

        -- Index to look up by Drive file ID (for Drive-proxy URL → EXIF lookups)
        CREATE INDEX IF NOT EXISTS idx_photos_drive_id ON photos(drive_file_id);

        -- Index for folder browsing and cover photo queries
        CREATE INDEX IF NOT EXISTS idx_photos_folder ON photos(folder_path);

        CREATE TABLE IF NOT EXISTS photo_keywords (
            local_path  TEXT NOT NULL REFERENCES photos(local_path) ON DELETE CASCADE,
            keyword     TEXT NOT NULL,
            is_leaf     INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (local_path, keyword)
        );
        CREATE INDEX IF NOT EXISTS idx_pk_keyword ON photo_keywords(keyword);
        CREATE INDEX IF NOT EXISTS idx_pk_path    ON photo_keywords(local_path);

        CREATE TABLE IF NOT EXISTS keywords (
            keyword     TEXT PRIMARY KEY,
            parent      TEXT,
            label       TEXT NOT NULL,
            photo_count INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_kw_parent ON keywords(parent);
    `);

    // Migrate old schema: if drive_file_id is still the primary key from a
    // previous build, rename and restructure transparently.
    const cols = (db.prepare(`PRAGMA table_info(photos)`).all() as any[]).map((r: any) => r.name);
    if (!cols.includes('local_path')) {
        db.exec(`
            ALTER TABLE photos RENAME COLUMN drive_file_id TO local_path;
            ALTER TABLE photos ADD COLUMN drive_file_id TEXT;
        `);
    }
    if (!cols.includes('poster_url')) {
        db.exec(`ALTER TABLE photos ADD COLUMN poster_url TEXT;`);
    }
    if (!cols.includes('print_url')) {
        db.exec(`ALTER TABLE photos ADD COLUMN print_url TEXT;`);
    }
    if (!cols.includes('print_drive_file_id')) {
        db.exec(`ALTER TABLE photos ADD COLUMN print_drive_file_id TEXT;`);
    }
    if (!cols.includes('poster_drive_file_id')) {
        db.exec(`ALTER TABLE photos ADD COLUMN poster_drive_file_id TEXT;`);
    }
}

// ── ExifRecord ────────────────────────────────────────────────────────────────

export interface ExifRecord {
    localPath:     string;   // relative to LOCAL_PHOTO_ROOT, e.g. "Trips/Iceland/img001.jpg"
    driveFileId?:  string | null;  // populated by Drive mapping step; null until then
    fileName:      string;
    folderPath:    string;   // parent directory portion of localPath
    title?:        string | null;
    caption?:      string | null;
    rating?:       number | null;
    label?:        string | null;
    dateTaken?:    string | null;
    cameraMake?:   string | null;
    cameraModel?:  string | null;
    lensModel?:    string | null;
    focalLength?:  string | null;
    shutterSpeed?: string | null;
    aperture?:     string | null;
    iso?:          number | null;
    gpsLat?:       number | null;
    gpsLon?:       number | null;
    gpsAlt?:       number | null;
    width?:        number | null;
    height?:       number | null;
    posterUrl?:    string | null;
    printUrl?:          string | null;
    printDriveFileId?:  string | null;
    posterDriveFileId?: string | null;
    keywords:      string[];
}

// ── Upsert ────────────────────────────────────────────────────────────────────

export function upsertPhoto(rec: ExifRecord): void {
    const db = getDb();

    const upsert = db.prepare(`
        INSERT INTO photos (
            local_path, drive_file_id, file_name, folder_path,
            title, caption, rating, label, date_taken,
            camera_make, camera_model, lens_model,
            focal_length, shutter_speed, aperture, iso,
            gps_lat, gps_lon, gps_alt, width, height, poster_url, print_url, print_drive_file_id, poster_drive_file_id, scanned_at
        ) VALUES (
            @localPath, @driveFileId, @fileName, @folderPath,
            @title, @caption, @rating, @label, @dateTaken,
            @cameraMake, @cameraModel, @lensModel,
            @focalLength, @shutterSpeed, @aperture, @iso,
            @gpsLat, @gpsLon, @gpsAlt, @width, @height, @posterUrl, @printUrl, @printDriveFileId, @posterDriveFileId, @scannedAt
        )
        ON CONFLICT(local_path) DO UPDATE SET
            drive_file_id=COALESCE(excluded.drive_file_id, photos.drive_file_id),
            file_name=excluded.file_name, folder_path=excluded.folder_path,
            title=excluded.title, caption=excluded.caption,
            rating=excluded.rating, label=excluded.label,
            date_taken=excluded.date_taken, camera_make=excluded.camera_make,
            camera_model=excluded.camera_model, lens_model=excluded.lens_model,
            focal_length=excluded.focal_length, shutter_speed=excluded.shutter_speed,
            aperture=excluded.aperture, iso=excluded.iso,
            gps_lat=excluded.gps_lat, gps_lon=excluded.gps_lon, gps_alt=excluded.gps_alt,
            width=excluded.width, height=excluded.height,
            poster_url=COALESCE(excluded.poster_url, photos.poster_url),
            print_url=COALESCE(excluded.print_url, photos.print_url),
            print_drive_file_id=COALESCE(excluded.print_drive_file_id, photos.print_drive_file_id),
            poster_drive_file_id=COALESCE(excluded.poster_drive_file_id, photos.poster_drive_file_id),
            scanned_at=excluded.scanned_at
    `);

    const delKw    = db.prepare(`DELETE FROM photo_keywords WHERE local_path = ?`);
    const insKw    = db.prepare(`
        INSERT OR REPLACE INTO photo_keywords (local_path, keyword, is_leaf) VALUES (?, ?, ?)
    `);
    const insKwMeta = db.prepare(`
        INSERT OR IGNORE INTO keywords (keyword, parent, label, photo_count) VALUES (?, ?, ?, 0)
    `);

    const run = db.transaction(() => {
        upsert.run({ ...rec, driveFileId: rec.driveFileId ?? null, scannedAt: new Date().toISOString() });
        delKw.run(rec.localPath);

        const seen = new Set<string>();
        for (const fullKw of rec.keywords) {
            const parts = fullKw.split('|');
            for (let i = 0; i < parts.length; i++) {
                const kwPath = parts.slice(0, i + 1).join('|');
                const isLeaf = i === parts.length - 1 ? 1 : 0;
                const parent = i > 0 ? parts.slice(0, i).join('|') : null;
                const label  = parts[i]!;
                if (!seen.has(kwPath)) {
                    insKw.run(rec.localPath, kwPath, isLeaf);
                    insKwMeta.run(kwPath, parent, label);
                    seen.add(kwPath);
                } else if (isLeaf) {
                    db.prepare(`UPDATE photo_keywords SET is_leaf=1 WHERE local_path=? AND keyword=?`)
                      .run(rec.localPath, kwPath);
                }
            }
        }
    });

    run();
}

// Update just the drive_file_id for an existing record (Drive mapping step)
export function updateDriveFileId(localPath: string, driveFileId: string): void {
    getDb().prepare(`UPDATE photos SET drive_file_id=? WHERE local_path=?`)
           .run(driveFileId, localPath);
}

// Returns true if the record existed and was updated, false if not in DB
export function setDriveFileId(localPath: string, driveFileId: string): boolean {
    const result = getDb().prepare(`UPDATE photos SET drive_file_id=? WHERE local_path=?`)
                          .run(driveFileId, localPath) as { changes: number };
    return result.changes > 0;
}

// Set poster_drive_file_id on the video row
export function setPosterDriveFileId(localPath: string, posterDriveFileId: string): void {
    getDb().prepare(`UPDATE photos SET poster_drive_file_id=? WHERE local_path=?`)
           .run(posterDriveFileId, localPath);
}

// Set print_drive_file_id on the web photo row identified by its local_path
export function setPrintDriveFileId(localPath: string, printDriveFileId: string): void {
    getDb().prepare(`UPDATE photos SET print_drive_file_id=? WHERE local_path=?`)
           .run(printDriveFileId, localPath);
}

// ── Queries ───────────────────────────────────────────────────────────────────

function rowToExif(row: any, db: Database.Database, isAdmin = false): Record<string, string> {
    const kws = (db.prepare(
        `SELECT keyword FROM photo_keywords WHERE local_path=? AND is_leaf=1 ORDER BY keyword`
    ).all(row.local_path) as any[]).map((r: any) => r.keyword);

    const result: Record<string, string> = {};

    if (isAdmin && row.local_path) result['File Path (admin only)'] = row.local_path;
    if (row.title)   result['Title']   = row.title;
    const caption = row.caption || travelCaptionFromKeywords(row.local_path, db) || null;
    if (caption) result['Caption'] = caption;

    const n = (row.rating !== null && row.rating !== undefined)
        ? Math.min(5, Math.max(0, row.rating)) : -1;
    result['Rating'] = n >= 0
        ? '★'.repeat(n) + '☆'.repeat(5 - n) + ` (${n}/5)`
        : '☆☆☆☆☆ (unrated)';

    result['Keywords'] = kws.length ? kws.join(', ') : 'None';

    if (row.label)         result['Label']         = row.label;
    if (row.date_taken)    result['Date Taken']     = row.date_taken;
    if (row.camera_make)   result['Camera Make']    = row.camera_make;
    if (row.camera_model)  result['Camera Model']   = row.camera_model;
    if (row.lens_model)    result['Lens']           = row.lens_model;
    if (row.focal_length)  result['Focal Length']   = row.focal_length;
    if (row.shutter_speed) result['Shutter Speed']  = row.shutter_speed;
    if (row.aperture)      result['Aperture']       = row.aperture;
    if (row.iso)           result['ISO']            = String(row.iso);
    if (row.gps_lat)       result['GPS Latitude']   = String(row.gps_lat);
    if (row.gps_lon)       result['GPS Longitude']  = String(row.gps_lon);
    if (row.gps_alt)       result['GPS Altitude']   = String(row.gps_alt);
    if (row.width && row.height) result['Dimensions'] = `${row.width} × ${row.height}`;

    return result;
}

// Look up by local_path (used when PHOTO_SOURCE=local)
export function getPhotoExifByLocalPath(localPath: string, isAdmin = false): Record<string, string> | null {
    const db  = getDb();
    const row = db.prepare(`SELECT * FROM photos WHERE local_path=?`).get(localPath) as any;
    if (!row) return null;
    return rowToExif(row, db, isAdmin);
}

// Look up by drive_file_id (used when PHOTO_SOURCE=drive)
export function getPhotoExifByDriveId(driveFileId: string, isAdmin = false): Record<string, string> | null {
    const db  = getDb();
    const row = db.prepare(`SELECT * FROM photos WHERE drive_file_id=?`).get(driveFileId) as any;
    if (!row) return null;
    return rowToExif(row, db, isAdmin);
}

// Convenience: try local_path first, then drive_file_id
export function getPhotoExif(id: string, isAdmin = false): Record<string, string> | null {
    return getPhotoExifByLocalPath(id, isAdmin) ?? getPhotoExifByDriveId(id, isAdmin);
}

export function getPhotoByLocalPath(localPath: string): any {
    return getDb().prepare(`SELECT * FROM photos WHERE local_path=?`).get(localPath);
}

export function getPhotoByFolderAndName(folderPath: string, fileName: string): any {
    const localPath = folderPath ? `${folderPath}/${fileName}` : fileName;
    return getDb().prepare(`SELECT * FROM photos WHERE local_path=?`).get(localPath);
}


// ── Caption fallback from Travel keyword ─────────────────────────────────────
// Public version for use in routes that map raw DB rows directly
export function travelCaptionForRow(row: any): string | null {
    if (!row?.local_path) return null;
    return travelCaptionFromKeywords(row.local_path, getDb());
}


// If a photo has no caption but has a hierarchical keyword under "Travel|",
// the last segment of that keyword is used as a location caption.
// e.g. "Travel|Europe|Italy|Venice" → "Venice"
function travelCaptionFromKeywords(localPath: string, db: Database.Database): string | null {
    const rows = db.prepare(
        `SELECT keyword FROM photo_keywords
         WHERE local_path = ?
           AND is_leaf = 1
           AND (keyword = 'Travel' OR keyword LIKE 'Travel|%')
         ORDER BY LENGTH(keyword) DESC
         LIMIT 1`
    ).all(localPath) as any[];
    if (!rows.length) return null;
    const kw = rows[0].keyword as string;
    const parts = kw.split('|');
    return parts[parts.length - 1] || null;
}

export function getPhotoCaption(folderPath: string, fileName: string): { title: string | null; caption: string | null; posterUrl: string | null; printUrl: string | null; width: number | null; height: number | null; driveFileId: string | null; printDriveFileId: string | null; posterDriveFileId: string | null } | null {
    const db  = getDb();
    const row = getPhotoByFolderAndName(folderPath, fileName) as any;
    if (!row) return null;
    const caption = row.caption || travelCaptionFromKeywords(row.local_path, db) || null;
    return { title: row.title || null, caption, posterUrl: row.poster_url || null, printUrl: row.print_url || null, width: row.width || null, height: row.height || null, driveFileId: row.drive_file_id || null, printDriveFileId: row.print_drive_file_id || null, posterDriveFileId: row.poster_drive_file_id || null };
}

// ── Keyword queries ───────────────────────────────────────────────────────────

export function getAllKeywords(): any[] {
    return getDb().prepare(`
        SELECT k.keyword, k.label, k.parent,
               COUNT(DISTINCT pk.local_path) as photo_count
        FROM keywords k
        LEFT JOIN photo_keywords pk ON pk.keyword=k.keyword OR pk.keyword LIKE k.keyword || '|%'
        GROUP BY k.keyword
        ORDER BY k.keyword
    `).all() as any[];
}

export function getPhotosByKeyword(keyword: string, limit = 60, offset = 0): any[] {
    return getDb().prepare(`
        SELECT DISTINCT p.*
        FROM photos p
        JOIN photo_keywords pk ON pk.local_path=p.local_path
        WHERE (pk.keyword=? OR pk.keyword LIKE ?)
          AND p.folder_path NOT LIKE '%/_print'
          AND p.folder_path != '_print'
        ORDER BY p.folder_path, p.file_name
        LIMIT ? OFFSET ?
    `).all(keyword, keyword + '|%', limit, offset) as any[];
}

export function countPhotosByKeyword(keyword: string): number {
    const r = getDb().prepare(`
        SELECT COUNT(DISTINCT p.local_path) as n
        FROM photos p
        JOIN photo_keywords pk ON pk.local_path=p.local_path
        WHERE (pk.keyword=? OR pk.keyword LIKE ?)
          AND p.folder_path NOT LIKE '%/_print'
          AND p.folder_path != '_print'
    `).get(keyword, keyword + '|%') as any;
    return r?.n ?? 0;
}

export function rebuildKeywordCounts(): void {
    const db = getDb();
    db.exec(`
        UPDATE keywords SET photo_count = (
            SELECT COUNT(DISTINCT local_path)
            FROM photo_keywords pk
            WHERE pk.keyword=keywords.keyword OR pk.keyword LIKE keywords.keyword || '|%'
        )
    `);
    // Remove keywords with zero photos — they are stale entries from deleted/moved photos
    db.exec(`DELETE FROM keywords WHERE photo_count = 0`);
}


// ── Rating + keyword combined query ──────────────────────────────────────────

export interface PhotoCriteria {
    minRating?: number;   // 0 = no rating filter
    keywords?:  string[]; // empty = no keyword filter; OR across keywords
}

/**
 * Returns up to `limit` photos matching the given criteria, in random order.
 * If both minRating and keywords are provided, both must be satisfied (AND).
 * If neither is provided, returns all photos (up to limit) in random order.
 */
// Sort by date_taken ascending, falling back to local_path
function sortByDate(rows: any[]): any[] {
    return [...rows].sort((a, b) => {
        const da = a.date_taken || '';
        const db = b.date_taken || '';
        if (da < db) return -1;
        if (da > db) return 1;
        return a.local_path < b.local_path ? -1 : 1;
    });
}

function sortByFilename(rows: any[]): any[] {
    return [...rows].sort((a, b) => {
        const fa = (a.file_name || '').toLowerCase();
        const fb = (b.file_name || '').toLowerCase();
        return fa < fb ? -1 : fa > fb ? 1 : 0;
    });
}

function sortRandom(rows: any[]): any[] {
    const arr = [...rows];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j]!, arr[i]!];
    }
    return arr;
}

export function applyDefaultOrder(rows: any[], defaultOrder?: string): any[] {
    if (defaultOrder === 'filename') return sortByFilename(rows);
    if (defaultOrder === 'random')   return sortRandom(rows);
    return sortByDate(rows); // 'date' is the default
}

// Apply manual photo order: pinned photos first (in order), then default-sorted remainder
export function applyPhotoOrder(rows: any[], photoOrder: string[], defaultOrder?: string): any[] {
    if (!photoOrder || photoOrder.length === 0) return applyDefaultOrder(rows, defaultOrder);
    const orderMap = new Map(photoOrder.map((p, i) => [p, i]));
    const pinned:   any[] = [];
    const rest:     any[] = [];
    for (const row of rows) {
        if (orderMap.has(row.local_path)) {
            pinned.push(row);
        } else {
            rest.push(row);
        }
    }
    pinned.sort((a, b) => orderMap.get(a.local_path)! - orderMap.get(b.local_path)!);
    return [...pinned, ...applyDefaultOrder(rest, defaultOrder)];
}


// Deduplicate and apply per-file hierarchical folder-mode filtering.
// Resolves folderMode for each file by walking its ancestor slugs in galleries.json.
function deduplicatePreferWeb(rows: any[]): any[] {
    const videoExts = new Set(['.mp4', '.mov', '.webm', '.ogg']);

    // Load library config once for slug lookups
    let library: Record<string, any> = {};
    try {
        const dataPath = require('path').join(__dirname, '../../data/galleries.json');
        library = (require('fs-extra').readJsonSync(dataPath, { throws: false }) || {}).library || {};
    } catch (_) {}

    // Collect base names of files that have a _web version (keyed by folder slug)
    // folderSlug -> Set of base names with _web versions
    const webByFolder = new Map<string, Set<string>>();
    for (const row of rows) {
        if (String(row.local_path).includes('/_web/')) {
            const folderSlug = String(row.folder_path).replace(/\/_web$/, '');
            if (!webByFolder.has(folderSlug)) webByFolder.set(folderSlug, new Set());
            webByFolder.get(folderSlug)!.add(row.file_name.replace(/\.[^.]+$/, '').toLowerCase());
        }
    }

    // Collect base names of videos per folder (to drop companion JPEGs)
    const videoByFolder = new Map<string, Set<string>>();
    for (const row of rows) {
        const ext = (row.file_name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
        if (videoExts.has(ext)) {
            const slug = String(row.folder_path);
            if (!videoByFolder.has(slug)) videoByFolder.set(slug, new Set());
            videoByFolder.get(slug)!.add(row.file_name.replace(/\.[^.]+$/, '').toLowerCase());
        }
    }

    // Cache resolved modes to avoid repeated ancestor walks
    const modeCache = new Map<string, string>();
    function getMode(folderPath: string): string {
        if (modeCache.has(folderPath)) return modeCache.get(folderPath)!;
        const mode = resolveFolderMode(folderPath, library).mode;
        modeCache.set(folderPath, mode);
        return mode;
    }

    return rows.filter(row => {
        const isWeb      = String(row.local_path).includes('/_web/');
        const isPrint    = String(row.folder_path).endsWith('/_print') || String(row.folder_path) === '_print';
        const folderSlug = String(row.folder_path);
        const parentSlug = isWeb ? folderSlug.replace(/\/_web$/, '') : folderSlug;
        const base       = row.file_name.replace(/\.[^.]+$/, '').toLowerCase();
        const ext        = (row.file_name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
        const isImg      = !videoExts.has(ext);

        // Always exclude _print folders
        if (isPrint) return false;

        // Drop companion JPEG if a video with same base exists in same folder
        if (isImg && videoByFolder.get(folderSlug)?.has(base)) return false;

        const mode = getMode(parentSlug);

        if (mode === 'exports-only') {
            return isWeb;
        } else if (mode === 'exports-prefer') {
            if (!isWeb && webByFolder.get(parentSlug)?.has(base)) return false;
        }
        return true;
    });
}

export function getPhotosByCriteria(
    criteria: PhotoCriteria,
    limit = 1000,
): any[] {
    const db = getDb();
    const { minRating = 0, keywords = [] } = criteria;

    const hasRating   = minRating > 0;
    const hasKeywords = keywords.length > 0;

    // Exclude _print folders — high-res originals not for web display
    const EXCL = `(p.folder_path NOT LIKE '%/_print' AND p.folder_path != '_print')`;

    // No ORDER BY RANDOM() — forces SQLite to scan + sort the full result,
    // which is very slow (15-20s). Fetch with fast indexed query, shuffle in JS.
    let rows: any[];

    if (!hasRating && !hasKeywords) {
        rows = db.prepare(`SELECT * FROM photos p WHERE ${EXCL} LIMIT ?`).all(limit) as any[];
    } else if (hasRating && !hasKeywords) {
        rows = db.prepare(
            `SELECT * FROM photos p WHERE p.rating >= ? AND ${EXCL} LIMIT ?`
        ).all(minRating, limit) as any[];
    } else if (!hasRating && hasKeywords) {
        rows = db.prepare(`
            SELECT DISTINCT p.* FROM photos p
            JOIN photo_keywords pk ON pk.local_path = p.local_path
            WHERE ${EXCL}
              AND (${keywords.map(() =>
                `(pk.keyword = ? OR pk.keyword LIKE ? || '|%')`
            ).join(' OR ')})
            LIMIT ?
        `).all(...keywords.flatMap(k => [k, k]), limit) as any[];
    } else {
        rows = db.prepare(`
            SELECT DISTINCT p.* FROM photos p
            JOIN photo_keywords pk ON pk.local_path = p.local_path
            WHERE p.rating >= ?
              AND ${EXCL}
              AND (${keywords.map(() =>
                  `(pk.keyword = ? OR pk.keyword LIKE ? || '|%')`
              ).join(' OR ')})
            LIMIT ?
        `).all(minRating, ...keywords.flatMap(k => [k, k]), limit) as any[];
    }

    return sortByDate(deduplicatePreferWeb(rows));
}
export function countPhotosByCriteria(criteria: PhotoCriteria): number {
    const db = getDb();
    const { minRating = 0, keywords = [] } = criteria;
    const hasRating   = minRating > 0;
    const hasKeywords = keywords.length > 0;

    if (!hasRating && !hasKeywords) {
        return (db.prepare('SELECT COUNT(*) as n FROM photos').get() as any).n;
    }
    if (hasRating && !hasKeywords) {
        return (db.prepare('SELECT COUNT(*) as n FROM photos WHERE rating >= ?').get(minRating) as any).n;
    }
    if (!hasRating && hasKeywords) {
        return (db.prepare(`
            SELECT COUNT(DISTINCT p.local_path) as n FROM photos p
            JOIN photo_keywords pk ON pk.local_path = p.local_path
            WHERE (${keywords.map(() => `(pk.keyword = ? OR pk.keyword LIKE ? || '|%')`).join(' OR ')})
        `).get(...keywords.flatMap(k => [k, k])) as any).n;
    }
    return (db.prepare(`
        SELECT COUNT(DISTINCT p.local_path) as n FROM photos p
        JOIN photo_keywords pk ON pk.local_path = p.local_path
        WHERE p.rating >= ?
          AND (${keywords.map(() => `(pk.keyword = ? OR pk.keyword LIKE ? || '|%')`).join(' OR ')})
    `).get(minRating, ...keywords.flatMap(k => [k, k])) as any).n;
}
export function closeDb(): void { _db?.close(); _db = null; }

// Compute CSS grid-row span for masonry layout.
// Uses a base row height of 10px and a reference column width of 300px.
// span = ceil((displayHeight + gap) / (rowHeight))
// where displayHeight = colWidth * (h/w), gap = 6px, rowHeight = 10px
export function computeGridSpan(width: number | null, height: number | null): number {
    const DEFAULT_SPAN = 25;
    if (!width || !height || width === 0) return DEFAULT_SPAN;
    const colWidth    = 300; // approximate column width in pixels
    const rowHeight   = 10;  // CSS grid-auto-rows value
    const gap         = 9;   // grid gap
    const displayH    = colWidth * (height / width);
    const span        = Math.ceil((displayH + gap) / rowHeight);
    return Math.max(10, Math.min(span, 80)); // clamp between 10 and 80
}

// ── Library stats for admin dashboard ────────────────────────────────────────
export function getLibraryStats(): { photoCount: number; videoCount: number; lastScanned: string | null } {
    const db = getDb();
    const row = db.prepare(`
        SELECT
            COUNT(CASE WHEN file_name NOT LIKE '%.mp4' AND file_name NOT LIKE '%.mov'
                           AND file_name NOT LIKE '%.webm' AND file_name NOT LIKE '%.ogg'
                       THEN 1 END) as photoCount,
            COUNT(CASE WHEN file_name LIKE '%.mp4' OR file_name LIKE '%.mov'
                           OR file_name LIKE '%.webm' OR file_name LIKE '%.ogg'
                       THEN 1 END) as videoCount,
            MAX(scanned_at) as lastScanned
        FROM photos
    `).get() as any;
    return {
        photoCount:  row?.photoCount  || 0,
        videoCount:  row?.videoCount  || 0,
        lastScanned: row?.lastScanned || null,
    };
}

// ── DB-based folder browsing (used in Drive mode when filesystem unavailable) ─

const VIDEO_EXTS_DB = new Set(['.mp4', '.mov', '.webm', '.ogg']);
const SKIP_SEGS_DB  = new Set(['_web', '_print']);

/** Return the immediate child folder names under a given parent slug path.
 *  Works entirely from folder_path values in the DB — no filesystem access.
 *  parentSlug = '' means root level. */
export function getSubfoldersFromDb(parentSlug: string): string[] {
    const db = getDb();
    // Fetch all distinct folder_path values under this parent
    let rows: any[];
    if (parentSlug === '' || parentSlug === '_root') {
        // Root: get all folder_paths, extract first segment
        rows = db.prepare(`SELECT DISTINCT folder_path FROM photos WHERE folder_path != ''`).all();
    } else {
        // Convert slug (e.g. "2026/2026-02-01-paris") to a folder_path prefix
        // folder_path uses original names with underscores/spaces; slug is slugified
        // We can't do a direct prefix match without knowing the original name mapping.
        // Instead fetch all paths and filter in JS (fast with index, all in memory).
        rows = db.prepare(`SELECT DISTINCT folder_path FROM photos`).all();
    }

    const paths: string[] = rows.map((r: any) => r.folder_path as string);

    // Build set of immediate children at this depth
    const children = new Set<string>();
    for (const fp of paths) {
        const segs = fp.split('/');
        // Strip trailing _web/_print segments to get the "logical" folder
        while (segs.length > 0 && SKIP_SEGS_DB.has(segs[segs.length - 1]!)) segs.pop();
        if (segs.length === 0) continue;

        if (parentSlug === '' || parentSlug === '_root') {
            // Root level: first segment
            children.add(segs[0]!);
        } else {
            // Match against parent slug segments
            // We match by segment count and position (slug-aware matching done in caller)
            // Here we just collect all paths and let caller filter by slug matching
            children.add(fp);
        }
    }

    return Array.from(children).sort();
}

/** Return photos for a folder identified by folder_path prefix from the DB.
 *  folderPaths: the actual folder_path values to query (e.g. ['2026/paris/_web']) */
export function getPhotosByFolderPaths(folderPaths: string[]): any[] {
    if (folderPaths.length === 0) return [];
    const db = getDb();
    const placeholders = folderPaths.map(() => '?').join(',');
    return db.prepare(
        `SELECT * FROM photos WHERE folder_path IN (${placeholders}) ORDER BY file_name`
    ).all(...folderPaths) as any[];
}

/** Return all distinct folder_path values that start with a given prefix. */
export function getFolderPathsUnderPrefix(prefix: string): string[] {
    const db = getDb();
    if (!prefix) {
        return (db.prepare(`SELECT DISTINCT folder_path FROM photos ORDER BY folder_path`).all() as any[])
            .map((r: any) => r.folder_path as string);
    }
    return (db.prepare(
        `SELECT DISTINCT folder_path FROM photos WHERE folder_path = ? OR folder_path LIKE ? ORDER BY folder_path`
    ).all(prefix, prefix + '/%') as any[]).map((r: any) => r.folder_path as string);
}

/** Get the first usable cover photo (non-video) for a given folder_path prefix. */
export function getCoverPhotoFromDb(folderPaths: string[]): any | null {
    if (folderPaths.length === 0) return null;
    const db = getDb();
    const placeholders = folderPaths.map(() => '?').join(',');
    // Prefer photos with a drive_file_id; prefer non-videos
    const rows = db.prepare(
        `SELECT * FROM photos WHERE folder_path IN (${placeholders})
         ORDER BY
           CASE WHEN file_name NOT LIKE '%.mp4' AND file_name NOT LIKE '%.mov'
                 AND file_name NOT LIKE '%.webm' AND file_name NOT LIKE '%.ogg'
                THEN 0 ELSE 1 END,
           drive_file_id IS NULL,
           file_name
         LIMIT 1`
    ).get(...folderPaths) as any;
    return rows || null;
}
