/**
 * Central config for photo source selection.
 *
 * PHOTO_SOURCE=local   → serve photos from local filesystem (default)
 * PHOTO_SOURCE=drive   → serve photos via Google Drive proxy
 *
 * GOOGLE_DRIVE_ROOT_FOLDER_ID can be set in both modes — it is only
 * used for serving when PHOTO_SOURCE=drive, but the Drive mapping
 * script uses it regardless to populate drive_file_id in exif.db.
 */

export type PhotoSource = 'local' | 'drive';

import { logger } from './logger';
import fs from 'fs-extra';
import path from 'path';

export function getPhotoSource(): PhotoSource {
    const val = (process.env.PHOTO_SOURCE || 'local').toLowerCase().trim();
    return val === 'drive' ? 'drive' : 'local';
}

export function usingDrive(): boolean {
    return getPhotoSource() === 'drive';
}

/**
 * True if Google Drive is sufficiently configured to run the Drive mapping
 * step of an EXIF scan — i.e. we have both a root folder ID and a readable
 * service account key. This is independent of PHOTO_SOURCE: the photographer
 * can be running in local mode but still benefit from populating drive_file_id
 * rows so that the resulting exif.db will work on a Drive-mode server.
 */
export function driveConfigured(): boolean {
    const rootId  = (process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || '').trim();
    if (!rootId) return false;
    const keyFile = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE || './config/google-api-config.json';
    try {
        return fs.existsSync(path.resolve(keyFile));
    } catch (_) {
        return false;
    }
}

/**
 * True if the local filesystem can be scanned — LOCAL_PHOTO_ROOT is set to
 * a path that exists and is a directory. Used to gate EXIF scanning in both
 * the CLI script and the admin route; replaces the old PHOTO_SOURCE-based
 * check, which was too strict (it blocked scans on the photographer's own
 * machine when they happened to be testing in Drive mode).
 */
export function localRootReadable(): boolean {
    const root = (process.env.LOCAL_PHOTO_ROOT || '').trim();
    if (!root) return false;
    try {
        const abs = path.resolve(root);
        return fs.existsSync(abs) && fs.statSync(abs).isDirectory();
    } catch (_) {
        return false;
    }
}

/**
 * Build the correct URL for a photo row from exif.db.
 * Works regardless of which source is active.
 *
 * @param row  - A row from the photos table (has local_path and drive_file_id)
 * @param galleryStaticBase - The base URL for local static serving,
 *                            e.g. "/photos/galleries" or "/photos/homepage"
 */
export function photoRowToUrl(row: { local_path: string; drive_file_id: string | null }, galleryStaticBase = '/photos/galleries'): string {
    if (usingDrive()) {
        if (!row.drive_file_id) {
            // Drive ID not yet mapped — fall back to local URL with a warning
            logger.warn(`Drive mode: no drive_file_id for ${row.local_path} — falling back to local URL. Run: PHOTO_SOURCE=drive npm run scan:exif`);
        } else {
            return `/drive-proxy/${encodeURIComponent(row.drive_file_id)}`;
        }
    }
    // Local: local_path is relative to LOCAL_PHOTO_ROOT which mirrors the gallery folder
    return `${galleryStaticBase}/${row.local_path}`;
}

/**
 * Derive a local_path from a /photos/galleries/... or /photos/homepage/... URL.
 * Returns null for /drive-proxy/... URLs (caller should use drive_file_id lookup).
 */
export function urlToLocalPath(photoUrl: string): string | null {
    if (photoUrl.startsWith('/photos/galleries/')) {
        return photoUrl.slice('/photos/galleries/'.length);
    }
    if (photoUrl.startsWith('/photos/homepage/')) {
        return photoUrl.slice('/photos/homepage/'.length);
    }
    return null;
}

/**
 * Extract drive_file_id from a /drive-proxy/... URL.
 * Returns null for other URL forms.
 */

/** Convert a stored /photos/galleries/... URL to a drive-proxy URL if in Drive mode.
 *  Used for poster_url and audio file URLs that are stored as local paths. */
export function driveUrlForLocalPath(localPath: string | null, silent = false): string | null {
    if (!localPath) return null;
    if (!usingDrive()) return localPath;
    // Strip the /photos/galleries/ prefix to get the local_path for DB lookup
    const prefix = '/photos/galleries/';
    const relPath = localPath.startsWith(prefix) ? localPath.slice(prefix.length) : localPath;
    try {
        const db = require('./exifDb').getDb();
        const row = db.prepare('SELECT drive_file_id FROM photos WHERE local_path = ?').get(relPath) as any;
        if (row?.drive_file_id) return `/drive-proxy/${encodeURIComponent(row.drive_file_id)}`;
    } catch (_) {}
    if (!silent) logger.warn(`Drive mode: no drive_file_id found for "${relPath}" — falling back to local URL`);
    return localPath; // fallback to local
}

/** Async version of driveUrlForLocalPath — also resolves via Drive API for files not in the DB
 *  (e.g. audio files which are not scanned into exif.db). */
export async function driveUrlForLocalPathAsync(localPath: string | null): Promise<string | null> {
    if (!localPath) return null;
    if (!usingDrive()) return localPath;
    // Try DB first (fast), silently — async version will warn if Drive API also fails
    const sync = driveUrlForLocalPath(localPath, true);
    if (sync !== localPath) return sync; // DB hit
    // Fall back to Drive API path resolution
    const prefix = '/photos/galleries/';
    const relPath = localPath.startsWith(prefix) ? localPath.slice(prefix.length) : localPath;
    try {
        const { resolvePathToId } = await import('./drive');
        const id = await resolvePathToId(relPath);
        if (id) return `/drive-proxy/${encodeURIComponent(id)}`;
    } catch (_) {}
    logger.warn(`Drive mode: could not resolve Drive ID for "${relPath}" (not in DB or Drive API) — falling back to local URL`);
    return localPath;
}

export function urlToDriveId(photoUrl: string): string | null {
    if (photoUrl.startsWith('/drive-proxy/')) {
        return decodeURIComponent(photoUrl.slice('/drive-proxy/'.length));
    }
    return null;
}

/**
 * Default folder mode when not explicitly set per-gallery.
 * Controlled by DEFAULT_FOLDER_MODE in .env.
 * Valid values: 'exports-only' | 'exports-prefer' | 'both'
 * Falls back to 'exports-prefer' if unset or invalid.
 */
export type FolderMode = 'exports-only' | 'exports-prefer' | 'both';

export function defaultFolderMode(): FolderMode {
    const val = (process.env.DEFAULT_FOLDER_MODE || '').toLowerCase().trim();
    if (val === 'exports-only' || val === 'exports-prefer' || val === 'both') {
        return val;
    }
    return 'exports-prefer';
}

/**
 * Resolve the effective folder mode for a given library slug,
 * walking up the ancestor chain in galleries.json until a folderMode is found.
 * Falls back to defaultFolderMode() if nothing is set in the hierarchy.
 *
 * @param slug  - library slug, e.g. "2026/paris/_web" or "2026/paris"
 * @param library - the library record from galleries.json
 * @returns { mode, source } where source is 'own' | 'ancestor:<slug>' | 'default'
 */
export function resolveFolderMode(
    slug: string,
    library: Record<string, any>,
): { mode: FolderMode; source: 'own' | string } {
    // Strip _web suffix for lookup — folder mode is set on parent, not _web
    const cleanSlug = slug.replace(/\/_web$/, '').replace(/\\_web$/, '');

    const parts = cleanSlug.split('/').filter(Boolean);
    // Walk from most specific to root
    for (let i = parts.length; i > 0; i--) {
        const candidate = parts.slice(0, i).join('/');
        const meta = library[candidate];
        if (meta && meta.folderMode &&
            ['exports-only', 'exports-prefer', 'both'].includes(meta.folderMode)) {
            return {
                mode:   meta.folderMode as FolderMode,
                source: i === parts.length ? 'own' : `ancestor:${candidate}`,
            };
        }
    }
    return { mode: defaultFolderMode(), source: 'default' };
}
