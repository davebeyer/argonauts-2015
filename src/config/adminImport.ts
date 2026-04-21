/**
 * adminImport.ts — server-side logic for the Admin "Import Database / Gallery
 * Config" feature.
 *
 * The photographer's canonical workflow is to maintain the EXIF database
 * (data/exif.db) and gallery configuration (data/galleries.json) on a local
 * machine that has the photo library on disk. Historically the only way to
 * get those files onto a public (e.g. cloud) server was to copy them with
 * rsync/scp and then restart the process.
 *
 * This module supports a simpler flow: the photographer uploads either or
 * both files through the admin UI. Each upload is validated, the existing
 * copy is archived under data/archive/ with a timestamp, the new file is
 * moved into place, and — for the DB — the open connection is closed so
 * subsequent queries lazily reopen against the new file.
 *
 * See doc/Decisions.md for why WAL mode matters here: we must remove any
 * stale -wal / -shm sidecars when swapping the database file, otherwise
 * SQLite may try to recover a write-ahead log that no longer corresponds
 * to the data in the main file.
 */

import path from 'path';
import fs from 'fs-extra';
import Database from 'better-sqlite3';
import { closeDb, getDb } from './exifDb';
import { usingDrive } from './photoSource';
import { logger } from './logger';

const DATA_DIR     = path.join(__dirname, '../../data');
const DB_PATH      = path.join(DATA_DIR, 'exif.db');
const GALLERIES    = path.join(DATA_DIR, 'galleries.json');
const ARCHIVE_DIR  = path.join(DATA_DIR, 'archive');
const INCOMING_DIR = path.join(DATA_DIR, 'incoming');

// How many timestamped archives of each file type to retain before pruning.
// Small enough to avoid disk bloat (DBs can be tens of MB), large enough to
// give rollback headroom if several bad imports happen in a row.
const ARCHIVE_KEEP = 10;

// SQLite WAL sidecar files — must be removed when swapping the main DB file,
// or a reopen will try to recover against stale journal data.
const WAL_SIDECARS = ['-wal', '-shm'];

// ── Paths (exported for the route layer to use with multer) ──────────────────
export const IMPORT_PATHS = {
    dataDir:     DATA_DIR,
    dbPath:      DB_PATH,
    galleries:   GALLERIES,
    archiveDir:  ARCHIVE_DIR,
    incomingDir: INCOMING_DIR,
} as const;

// ── Validation ───────────────────────────────────────────────────────────────

export interface ValidationResult {
    ok:      boolean;
    message: string;
    // For EXIF DBs: row count of photos table when ok; -1 otherwise.
    photoCount?: number;
    // For EXIF DBs: how many rows have a non-null drive_file_id.
    // Used to detect a DB that was scanned without the Drive mapping step,
    // which would cause every photo URL to silently fall back to local disk
    // when the server is running in Drive mode.
    driveIdCount?: number;
}

/**
 * Open the uploaded file read-only, verify SQLite integrity, confirm it
 * has a `photos` table, and that that table is non-empty. Returns a
 * structured result so the caller can surface a helpful error to the user.
 */
export function validateExifDb(filePath: string): ValidationResult {
    let db: Database.Database | null = null;
    try {
        db = new Database(filePath, { readonly: true, fileMustExist: true });

        // Fast integrity check. Returns 'ok' on a healthy DB; otherwise a
        // description of the corruption. `simple: true` collapses the rows
        // into a single string.
        const integrity = db.pragma('integrity_check', { simple: true }) as string;
        if (integrity !== 'ok') {
            return { ok: false, message: `SQLite integrity_check failed: ${integrity}` };
        }

        // Confirm it looks like one of our EXIF databases. Anything else —
        // say, a random SQLite file the photographer grabbed by mistake —
        // would be rejected here.
        const tableRow = db.prepare(
            `SELECT name FROM sqlite_master WHERE type='table' AND name='photos'`
        ).get() as { name?: string } | undefined;
        if (!tableRow?.name) {
            return { ok: false, message: `Uploaded file is a valid SQLite database but has no 'photos' table — this does not look like an EXIF database.` };
        }

        const { n } = db.prepare(`SELECT COUNT(*) AS n FROM photos`).get() as { n: number };
        if (!Number.isFinite(n) || n <= 0) {
            return { ok: false, message: `Uploaded database contains zero photos; refusing to overwrite the current database with an empty one.` };
        }

        const { d } = db.prepare(
            `SELECT COUNT(*) AS d FROM photos WHERE drive_file_id IS NOT NULL AND drive_file_id != ''`
        ).get() as { d: number };

        return {
            ok:           true,
            message:      `OK — ${n} photo rows (${d} with drive_file_id)`,
            photoCount:   n,
            driveIdCount: d,
        };
    } catch (err: any) {
        return { ok: false, message: `Could not open uploaded file as SQLite: ${err?.message || err}` };
    } finally {
        try { db?.close(); } catch (_) { /* ignore */ }
    }
}

/**
 * Parse the uploaded file as JSON and sanity-check that it has the shape
 * expected by galleryDataLocal.ts (`library` map and/or `galleries` array).
 * We don't deep-validate — just enough that dropping this file in place
 * won't immediately crash the server on next read.
 */
export function validateGalleriesJson(filePath: string): ValidationResult {
    try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, message: `galleries.json must be a JSON object at the top level.` };
        }
        const hasLibrary   = parsed.library   && typeof parsed.library   === 'object';
        const hasGalleries = Array.isArray(parsed.galleries);
        if (!hasLibrary && !hasGalleries) {
            return { ok: false, message: `galleries.json is missing both 'library' and 'galleries' — this does not look like a gallery configuration file.` };
        }
        return { ok: true, message: `OK — ${hasLibrary ? Object.keys(parsed.library).length : 0} library folders, ${hasGalleries ? parsed.galleries.length : 0} curated galleries` };
    } catch (err: any) {
        return { ok: false, message: `Could not parse uploaded file as JSON: ${err?.message || err}` };
    }
}

// ── Archive / swap pipeline ──────────────────────────────────────────────────

function timestamp(): string {
    // YYYYMMDD-HHMMSS in local time — avoids colons (illegal on Windows shares
    // if the data dir is ever synced there).
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** Copy `src` into ARCHIVE_DIR as `<stem>-TIMESTAMP<ext>`. No-op if src is
 *  missing (first-time import). Returns the archived path or null. */
function archiveExisting(src: string): string | null {
    if (!fs.existsSync(src)) return null;
    fs.ensureDirSync(ARCHIVE_DIR);
    const ext  = path.extname(src);                     // ".db" or ".json"
    const stem = path.basename(src, ext);               // "exif" / "galleries"
    const dest = path.join(ARCHIVE_DIR, `${stem}-${timestamp()}${ext}`);
    fs.copySync(src, dest);
    return dest;
}

/** Keep only the most recent N archives for a given stem+ext. Older ones
 *  are deleted. Best-effort: errors are logged, not thrown. */
function pruneArchives(stem: string, ext: string, keep: number = ARCHIVE_KEEP): void {
    try {
        if (!fs.existsSync(ARCHIVE_DIR)) return;
        const entries = fs.readdirSync(ARCHIVE_DIR)
            .filter(n => n.startsWith(stem + '-') && n.endsWith(ext))
            .map(n => ({
                name: n,
                full: path.join(ARCHIVE_DIR, n),
                mtime: fs.statSync(path.join(ARCHIVE_DIR, n)).mtimeMs,
            }))
            .sort((a, b) => b.mtime - a.mtime); // newest first
        for (const old of entries.slice(keep)) {
            fs.removeSync(old.full);
            logger.info(`Pruned old archive: ${old.name}`);
        }
    } catch (err: any) {
        logger.warn(`Archive pruning failed: ${err?.message || err}`);
    }
}

export interface ImportOutcome {
    imported:  boolean;        // true if a swap happened
    archived:  string | null;  // path of the archived previous file, if any
    message:   string;         // human-readable summary for flash
}

/**
 * Full pipeline for swapping in a new exif.db:
 *   1. validate the incoming file
 *   2. archive the current file (if any)
 *   3. close the open SQLite connection and remove stale WAL sidecars
 *   4. move the incoming file into place
 *   5. reopen the DB to confirm it loads cleanly
 *
 * If anything up through step 4 fails, the old DB remains on disk and the
 * connection is transparently re-opened by getDb() on the next query.
 */
export function importExifDb(incomingPath: string): ImportOutcome {
    const v = validateExifDb(incomingPath);
    if (!v.ok) {
        // Remove the rejected upload so we don't leak disk space.
        try { fs.removeSync(incomingPath); } catch (_) { /* ignore */ }
        return { imported: false, archived: null, message: `Rejected: ${v.message}` };
    }

    const archived = archiveExisting(DB_PATH);

    // Close the open handle before touching the file on disk. After close(),
    // getDb() will lazily reopen on the next call.
    try { closeDb(); } catch (_) { /* ignore */ }

    // Remove stale WAL/SHM sidecars — they belong to the old DB and must not
    // be applied to the new one on reopen.
    for (const sfx of WAL_SIDECARS) {
        const side = DB_PATH + sfx;
        if (fs.existsSync(side)) {
            try { fs.removeSync(side); } catch (err: any) {
                logger.warn(`Could not remove sidecar ${path.basename(side)}: ${err?.message || err}`);
            }
        }
    }

    // Atomic swap within the same filesystem. fs.moveSync with overwrite
    // covers the case where DB_PATH still exists (we never deleted it —
    // we only archived a copy).
    fs.moveSync(incomingPath, DB_PATH, { overwrite: true });

    // Eagerly reopen so any failure surfaces synchronously in the response
    // rather than showing up later on the first query.
    try {
        getDb();
    } catch (err: any) {
        logger.error(`DB reopen after import failed: ${err?.message || err}`);
        return {
            imported:  true,
            archived,
            message:   `Swapped in new exif.db (${v.photoCount} photos) but reopen threw: ${err?.message || err}. You may need to restart the server.`,
        };
    }

    pruneArchives('exif', '.db');

    logger.info(`Imported new exif.db via admin upload — ${v.photoCount} photos, ${v.driveIdCount} with drive_file_id${archived ? `; previous archived to ${path.basename(archived)}` : ''}`);

    // Drive-mode sanity check: a DB with zero populated drive_file_id values
    // means the Drive mapping step never ran. In Drive mode, every photo URL
    // will silently fall back to /photos/galleries/... (local disk), which is
    // exactly what this server is set up to avoid. Warn loudly but don't block
    // — the photographer may be replacing the DB intentionally and running
    // the mapping step separately.
    const unmapped = usingDrive() && v.driveIdCount === 0 && (v.photoCount ?? 0) > 0;
    if (unmapped) {
        logger.warn(`Imported DB has 0 drive_file_id values while server is in Drive mode — photo URLs will fall back to local disk. Re-scan locally with PHOTO_SOURCE=drive set and GOOGLE_DRIVE_ROOT_FOLDER_ID configured, then re-import.`);
    }

    const baseMsg = `Imported new exif.db (${v.photoCount} photos, ${v.driveIdCount} with drive_file_id)${archived ? `; previous archived as ${path.basename(archived)}` : ''}.`;
    const warnMsg = unmapped
        ? ` WARNING: this server is in Drive mode but the uploaded DB has no Drive file IDs mapped. Every photo URL will fall back to local disk. Re-scan locally with PHOTO_SOURCE=drive (and GOOGLE_DRIVE_ROOT_FOLDER_ID set), then re-import.`
        : '';
    return {
        imported: true,
        archived,
        message:  baseMsg + warnMsg,
    };
}

/**
 * Full pipeline for swapping in a new galleries.json.
 * Simpler than importExifDb because galleryDataLocal reads the file fresh
 * on every call — there is no in-memory cache to invalidate.
 */
export function importGalleriesJson(incomingPath: string): ImportOutcome {
    const v = validateGalleriesJson(incomingPath);
    if (!v.ok) {
        try { fs.removeSync(incomingPath); } catch (_) { /* ignore */ }
        return { imported: false, archived: null, message: `Rejected: ${v.message}` };
    }

    const archived = archiveExisting(GALLERIES);
    fs.moveSync(incomingPath, GALLERIES, { overwrite: true });

    pruneArchives('galleries', '.json');

    logger.info(`Imported new galleries.json via admin upload${archived ? `; previous archived to ${path.basename(archived)}` : ''}`);
    return {
        imported:  true,
        archived,
        message:   `Imported new galleries.json${archived ? `; previous archived as ${path.basename(archived)}` : ''}.`,
    };
}

// ── Archive listing (for the admin UI) ───────────────────────────────────────

export interface ArchiveEntry {
    name:    string;
    stem:    'exif' | 'galleries';
    sizeMb:  number;
    mtime:   string;   // ISO string
}

export function listArchives(): ArchiveEntry[] {
    if (!fs.existsSync(ARCHIVE_DIR)) return [];
    return fs.readdirSync(ARCHIVE_DIR)
        .map((name): ArchiveEntry | null => {
            const stem: 'exif' | 'galleries' | null =
                name.startsWith('exif-')      ? 'exif' :
                name.startsWith('galleries-') ? 'galleries' : null;
            if (!stem) return null;
            const full = path.join(ARCHIVE_DIR, name);
            const st   = fs.statSync(full);
            return {
                name,
                stem,
                sizeMb: Math.round((st.size / (1024 * 1024)) * 100) / 100,
                mtime:  new Date(st.mtimeMs).toISOString(),
            };
        })
        .filter((e): e is ArchiveEntry => e !== null)
        .sort((a, b) => (a.mtime < b.mtime ? 1 : -1)); // newest first
}
