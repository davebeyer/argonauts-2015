/**
 * EXIF Scanner — reads photo metadata from local disk and upserts into data/exif.db.
 *
 * Usage:
 *   npm run scan:exif                             # scan entire LOCAL_PHOTO_ROOT
 *   npm run scan:exif:folder -- "Trips/Iceland"   # scan one subfolder
 *
 * Logging is written to data/davesgaze.log and stdout.
 * Set LOG_LEVEL=DEBUG in .env to log every photo; INFO logs folders only.
 */

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import { exiftool, Tags } from 'exiftool-vendored';
import { upsertPhoto, rebuildKeywordCounts, closeDb, getDb, ExifRecord, setDriveFileId, setPrintDriveFileId, setPosterDriveFileId } from '../config/exifDb';
import { driveConfigured, localRootReadable } from '../config/photoSource';
import { logger } from '../config/logger';

const LOCAL_ROOT = process.env.LOCAL_PHOTO_ROOT || '';

// The real precondition for scanning is "can we read photo files off the
// local disk?" — not "what is PHOTO_SOURCE set to?". Keying the guard on
// LOCAL_PHOTO_ROOT lets the photographer run scans from whichever mode they
// happen to be in; the Drive mapping step below runs independently whenever
// Google Drive credentials are configured (see driveConfigured()).
if (!localRootReadable()) {
    console.error('ERROR: EXIF scanning requires LOCAL_PHOTO_ROOT to point at a readable directory.');
    console.error(`  LOCAL_PHOTO_ROOT=${LOCAL_ROOT || '(unset)'}`);
    console.error('Set LOCAL_PHOTO_ROOT in .env to the root of your photo library and try again.');
    process.exit(1);
}
// Only scan browser-displayable formats — DNG, TIFF, HEIC cannot render in browsers
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.ogg']);
const MEDIA_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS]);
const XMP_EXT   = '.xmp';

// ── Argument parsing ──────────────────────────────────────────────────────────
const args       = process.argv.slice(2);
const folderIdx  = args.indexOf('--folder');
const subFolder  = folderIdx !== -1 ? args[folderIdx + 1] || '' : '';
const scanRoot   = subFolder ? path.join(LOCAL_ROOT, subFolder) : LOCAL_ROOT;
const folderBase = subFolder || '';

// ── Stats ─────────────────────────────────────────────────────────────────────
let scanned = 0;
let errors  = 0;
const start = Date.now();

// ── Filesystem walker ─────────────────────────────────────────────────────────
// Yields individual photo files AND emits a folder-entered event via the
// onFolder callback so we can log at INFO level per folder.

async function* walkLocal(
    dir: string,
    relBase: string,
    onFolder: (relPath: string, absPath: string) => void,
): AsyncGenerator<{ filePath: string; folderPath: string; fileName: string }> {
    let entries: fs.Dirent[];
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err: any) {
        logger.warn(`Cannot read directory: ${dir} — ${err.message}`);
        return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    // Emit folder event for this directory
    onFolder(relBase, dir);

    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);

        if (entry.isDirectory()) {
            const childRel = relBase ? `${relBase}/${entry.name}` : entry.name;
            yield* walkLocal(fullPath, childRel, onFolder);
        } else if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            if (MEDIA_EXTS.has(ext)) {
                yield { filePath: fullPath, folderPath: relBase, fileName: entry.name };
            }
        }
    }
}

// ── EXIF reading ──────────────────────────────────────────────────────────────
async function readExif(filePath: string): Promise<Tags> {
    const xmpPath = filePath.replace(/\.[^.]+$/, XMP_EXT);
    const target  = await fs.pathExists(xmpPath) ? xmpPath : filePath;
    return exiftool.read(target);
}

// ── Format helpers ────────────────────────────────────────────────────────────
function formatShutter(val: unknown): string | null {
    const n = Number(val);
    if (isNaN(n)) return null;
    return n < 1 ? `1/${Math.round(1 / n)}s` : `${n}s`;
}

function formatAperture(val: unknown): string | null {
    const n = Number(val);
    return isNaN(n) ? null : `f/${n.toFixed(1)}`;
}

function formatFocal(val: unknown): string | null {
    if (val === null || val === undefined) return null;
    const s = String(val);
    return s.includes('mm') ? s : `${s} mm`;
}

function toDateStr(val: unknown): string | null {
    if (!val) return null;
    try {
        const d = (val as any).toDate?.() ?? new Date(String(val));
        return d.toISOString();
    } catch { return String(val); }
}

function extractKeywords(tags: Tags): string[] {
    const kws = new Set<string>();
    const subject = (tags as any).Subject;
    if (subject) {
        const arr = Array.isArray(subject) ? subject : [subject];
        for (const k of arr) kws.add(String(k).trim());
    }
    const hier = (tags as any).HierarchicalSubject;
    if (hier) {
        const arr = Array.isArray(hier) ? hier : [hier];
        for (const k of arr) kws.add(String(k).trim());
    }
    return [...kws];
}

function makeLocalPath(folderPath: string, fileName: string): string {
    return (folderPath ? folderPath + '/' : '') + fileName;
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
    if (!LOCAL_ROOT) {
        logger.error('LOCAL_PHOTO_ROOT is not set in .env');
        process.exit(1);
    }
    if (!await fs.pathExists(scanRoot)) {
        logger.error(`Scan root does not exist: ${scanRoot}`);
        process.exit(1);
    }

    logger.info(`EXIF scan started — root: ${scanRoot}`);

    let lastFolder   = '';
    let folderScanned = 0;
    let folderErrors  = 0;

    function logFolderDone(): void {
        if (lastFolder) {
            logger.info(`Finished folder: ${lastFolder} — scanned: ${folderScanned}, errors: ${folderErrors}`);
        }
    }

    const onFolder = (relPath: string, _absPath: string): void => {
        const display = relPath || '(root)';
        if (display !== lastFolder) {
            logFolderDone();
            lastFolder    = display;
            folderScanned = 0;
            folderErrors  = 0;
            logger.info(`Scanning folder: ${display}`);
        }
    };

    // Track companion JPEG paths so we can skip them as standalone entries
    // (a companion JPEG is a JPEG with the same base name as a video file)
    const companionJpegs = new Set<string>();

    // First pass: collect all video files and find their companion JPEGs
    const videoFiles: Array<{ filePath: string; folderPath: string; fileName: string }> = [];
    const allFiles:   Array<{ filePath: string; folderPath: string; fileName: string }> = [];

    for await (const item of walkLocal(scanRoot, folderBase, onFolder)) {
        allFiles.push(item);
        if (VIDEO_EXTS.has(path.extname(item.fileName).toLowerCase())) {
            videoFiles.push(item);
        }
    }

    // Build companion set: for each video, check if a same-base-name JPEG exists
    const companionMap = new Map<string, string>(); // videoLocalPath → companionFilePath
    const posterLocalPathMap = new Map<string, string>(); // videoLocalPath → companionLocalPath
    for (const { filePath, folderPath, fileName } of videoFiles) {
        const base      = path.basename(fileName, path.extname(fileName));
        const dir       = path.dirname(filePath);
        const localPath = makeLocalPath(folderPath, fileName);
        let found = false;
        for (const imgExt of ['.jpg', '.jpeg']) {
            const candidateName = base + imgExt;
            const candidatePath = path.join(dir, candidateName);
            if (fs.existsSync(candidatePath)) {
                companionMap.set(localPath, candidatePath);
                const companionLocal = makeLocalPath(folderPath, candidateName);
                companionJpegs.add(companionLocal);
                posterLocalPathMap.set(localPath, companionLocal);
                logger.info(`Companion JPEG found for video ${fileName}: ${candidateName}`);
                found = true;
                break;
            }
        }
        if (!found) {
            logger.debug(`No companion JPEG for video: ${localPath} (checked ${base}.jpg / ${base}.jpeg in ${dir})`);
        }
    }

    // Build print map: for each media file, check if a _print version exists.
    // For files inside a _web subfolder, also check _print as a sibling of _web
    // (e.g. 2026/paris/_web/photo.jpg → look in 2026/paris/_print/photo.jpg)
    // localPath → { url: string, printLocalPath: string }
    const printMap = new Map<string, { url: string; printLocalPath: string }>();
    for (const { filePath, folderPath, fileName } of allFiles) {
        const localPath = makeLocalPath(folderPath, fileName);
        if (companionJpegs.has(localPath)) continue; // companions don't get print detection
        const base      = path.basename(fileName, path.extname(fileName));
        const dir       = path.dirname(filePath);

        // Candidate directories to check for _print version:
        // 1. _print sibling of current dir (works for files not in _web)
        // 2. _print sibling of _web (works for files inside _web)
        const isInWeb   = path.basename(dir) === '_web';
        const printDirs: Array<{ absDir: string; slugBase: string }> = [
            { absDir: path.join(dir, '_print'),                   slugBase: folderPath },
            ...(isInWeb ? [{ absDir: path.join(path.dirname(dir), '_print'), slugBase: folderPath.replace(/\/_web$/, '') }] : []),
        ];

        let found = false;
        for (const { absDir, slugBase } of printDirs) {
            if (found) break;
            for (const imgExt of ['.jpg', '.jpeg', path.extname(fileName)]) {
                const candidateName = base + imgExt;
                const candidatePath = path.join(absDir, candidateName);
                if (fs.existsSync(candidatePath)) {
                    const printLocalPath = makeLocalPath(slugBase ? slugBase + '/_print' : '_print', candidateName);
                    printMap.set(localPath, { url: '/photos/galleries/' + printLocalPath, printLocalPath });
                    logger.info(`Print version found for ${fileName}: ${printLocalPath}`);
                    found = true;
                    break;
                }
            }
        }
    }

    for (const { filePath, folderPath, fileName } of allFiles) {
        const localPath = makeLocalPath(folderPath, fileName);

        // Skip companion JPEGs — their metadata is applied to the video, not stored standalone
        if (companionJpegs.has(localPath)) {
            logger.debug(`Skipping companion JPEG: ${localPath}`);
            continue;
        }

        try {
            const tags = await readExif(filePath);
            let keywords  = extractKeywords(tags);

            // For video files, overlay metadata from companion JPEG if available
            const isVid = VIDEO_EXTS.has(path.extname(fileName).toLowerCase());
            let companionTags: any = null;
            if (isVid && companionMap.has(localPath)) {
                try {
                    companionTags = await readExif(companionMap.get(localPath)!);
                    const companionKw = extractKeywords(companionTags);
                    if (companionKw.length > 0) keywords = companionKw;
                    logger.debug(`Applied companion JPEG metadata to video: ${localPath} — rating: ${companionTags.Rating ?? 'none'}, keywords: ${keywords.join(', ') || 'none'}`);
                } catch (ce: any) {
                    logger.warn(`Failed to read companion JPEG for ${localPath}: ${ce.message}`);
                }
            }

            // Helper: use companion value if video tag is missing/null
            function overlay(videoVal: any, companionVal: any): any {
                return (videoVal != null && videoVal !== '') ? videoVal : (companionVal ?? null);
            }
            const ct = companionTags as any;

            // Build poster URL for videos that have a companion JPEG
            let posterUrl: string | null = null;
            if (isVid && companionMap.has(localPath)) {
                const companionPath = companionMap.get(localPath)!;
                const companionFile = path.basename(companionPath);
                posterUrl = `/photos/galleries/${folderPath ? folderPath + '/' : ''}${companionFile}`;
            }

            const rec: ExifRecord = {
                localPath,
                driveFileId:  null,
                fileName,
                folderPath,
                title:        overlay(
                              (tags as any).Title || (tags as any)['XMP:Title'],
                              ct && (ct.Title || ct['XMP:Title'])),
                caption:      overlay(
                              (tags as any).Description || (tags as any)['XMP:Description'] ||
                              (tags as any).Caption || (tags as any)['IPTC:Caption-Abstract'] ||
                              (tags as any).Comment,
                              ct && (ct.Description || ct['XMP:Description'] || ct.Caption || ct['IPTC:Caption-Abstract'])),
                rating:       overlay(
                              (tags as any).Rating != null ? Math.round(Number((tags as any).Rating)) : null,
                              ct && ct.Rating != null ? Math.round(Number(ct.Rating)) : null),
                label:        overlay((tags as any).Label, ct && ct.Label),
                dateTaken:    toDateStr((tags as any).DateTimeOriginal || (tags as any).CreateDate ||
                              (tags as any).MediaCreateDate || (tags as any).TrackCreateDate),
                cameraMake:   (tags as any).Make || null,
                cameraModel:  (tags as any).Model || null,
                lensModel:    (tags as any).LensModel || null,
                focalLength:  formatFocal((tags as any).FocalLength),
                shutterSpeed: formatShutter((tags as any).ExposureTime),
                aperture:     formatAperture((tags as any).FNumber),
                iso:          typeof (tags as any).ISO === 'number' ? (tags as any).ISO : null,
                gpsLat:       typeof (tags as any).GPSLatitude  === 'number' ? (tags as any).GPSLatitude  : null,
                gpsLon:       typeof (tags as any).GPSLongitude === 'number' ? (tags as any).GPSLongitude : null,
                gpsAlt:       typeof (tags as any).GPSAltitude  === 'number' ? (tags as any).GPSAltitude  : null,
                width:        typeof (tags as any).ImageWidth    === 'number' ? (tags as any).ImageWidth    :
                              typeof (tags as any).SourceImageWidth === 'number' ? (tags as any).SourceImageWidth : null,
                height:       typeof (tags as any).ImageHeight   === 'number' ? (tags as any).ImageHeight   :
                              typeof (tags as any).SourceImageHeight === 'number' ? (tags as any).SourceImageHeight : null,
                posterUrl,
                printUrl:     printMap.get(localPath)?.url || null,
                printDriveFileId: null,
                posterDriveFileId: null,
                keywords,
            };

            upsertPhoto(rec);
            scanned++;
            folderScanned++;
            logger.debug(`Scanned: ${localPath}`);

        } catch (err: any) {
            errors++;
            folderErrors++;
            logger.warn(`Failed to read EXIF: ${filePath} — ${err.message}`);
        }
    }

    // Log the last folder
    logFolderDone();

    // Remove stale DB entries — files that were in the scan scope but no longer exist on disk.
    // Build the set of local_paths we actually scanned (excluding companion JPEGs which are never inserted).
    const scannedPaths = new Set<string>();
    for (const { folderPath, fileName } of allFiles) {
        const lp = makeLocalPath(folderPath, fileName);
        if (!companionJpegs.has(lp)) scannedPaths.add(lp);
    }

    // Find all DB rows whose local_path starts with the scan prefix
    const db = getDb();
    const prefix = folderBase ? folderBase + '/' : '';
    const dbRows = db.prepare(
        `SELECT local_path FROM photos WHERE local_path LIKE ?`
    ).all(prefix + '%') as Array<{ local_path: string }>;

    let removed = 0;
    for (const { local_path } of dbRows) {
        // Only remove if it was within our scan scope but not found on disk
        // Skip _print and _web companion paths which may not be scanned directly
        if (!scannedPaths.has(local_path) && !local_path.includes('/_print/')) {
            db.prepare(`DELETE FROM photos WHERE local_path = ?`).run(local_path);
            db.prepare(`DELETE FROM photo_keywords WHERE local_path = ?`).run(local_path);
            removed++;
            logger.info(`Removed stale entry: ${local_path}`);
        }
    }
    if (removed > 0) logger.info(`Removed ${removed} stale DB entries`);


    // ── Drive file ID mapping ─────────────────────────────────────────────────
    // Walk the Drive tree and populate drive_file_id / print_drive_file_id /
    // poster_drive_file_id for every photo the scan touched. This runs whenever
    // Google Drive is configured (root folder ID + service account key file),
    // regardless of PHOTO_SOURCE — a local-mode scan on the photographer's
    // laptop still produces a DB that will serve correctly on a Drive-mode
    // server. Skipped only when Drive isn't configured at all (pure local
    // deployments).
    if (driveConfigured()) {
        logger.info('Drive is configured: mapping Drive file IDs...');
        try {
            const { walkTree, rootFolderId } = await import('../config/drive');
            const rootId = rootFolderId();
            if (!rootId) {
                logger.warn('GOOGLE_DRIVE_ROOT_FOLDER_ID not set — skipping Drive ID mapping');
            } else {
                const scope = subFolder || '';
                let driveStart = rootId;
                let driveWalkPath = scope;
                // If scoped to a _web folder, walk the parent instead so we also
                // pick up the sibling _print folder for print_drive_file_id mapping
                let parentScope = scope;
                if (scope.endsWith('/_web')) {
                    parentScope = scope.slice(0, -5); // strip /_web
                }
                if (parentScope) {
                    const { resolvePathToId } = await import('../config/drive');
                    const resolved = await resolvePathToId(parentScope);
                    if (!resolved) {
                        logger.warn(`Could not resolve Drive path for scope: ${parentScope}`);
                    } else {
                        driveStart = resolved;
                        driveWalkPath = parentScope;
                    }
                }
                // Build a map of localPath → driveFileId from Drive tree
                const driveIdMap = new Map<string, string>();
                for await (const { folderPath, items } of walkTree(driveStart, driveWalkPath)) {
                    for (const item of items) {
                        if (item.isFolder) continue;
                        const localPath = folderPath ? `${folderPath}/${item.name}` : item.name;
                        driveIdMap.set(localPath, item.id);
                    }
                }

                // Update drive_file_id for web photos
                let mapped = 0, missing = 0;
                for (const [localPath, driveFileId] of driveIdMap) {
                    const updated = setDriveFileId(localPath, driveFileId);
                    if (updated) mapped++; else missing++;
                }

                // Update print_drive_file_id for web photos that have a print companion
                let printMapped = 0;
                for (const [webLocalPath, { printLocalPath }] of printMap) {
                    const printDriveId = driveIdMap.get(printLocalPath);
                    if (printDriveId) {
                        setPrintDriveFileId(webLocalPath, printDriveId);
                        printMapped++;
                    }
                }

                // Update poster_drive_file_id for videos with companion JPEGs
                let posterMapped = 0;
                for (const [videoLocalPath, companionLocalPath] of posterLocalPathMap) {
                    const posterDriveId = driveIdMap.get(companionLocalPath);
                    logger.debug(`Poster mapping: video=${videoLocalPath} companion=${companionLocalPath} driveId=${posterDriveId || 'NOT FOUND'}`);
                    if (posterDriveId) {
                        setPosterDriveFileId(videoLocalPath, posterDriveId);
                        posterMapped++;
                    }
                }

                logger.info(`Drive ID mapping complete — web: ${mapped} mapped, ${missing} not in DB; print: ${printMapped} mapped; posters: ${posterMapped} mapped`);
            }
        } catch (err: any) {
            logger.error(`Drive ID mapping failed: ${err.message}`);
        }
    }

    logger.info('Rebuilding keyword counts...');
    rebuildKeywordCounts();

    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    logger.info(`EXIF scan complete — scanned: ${scanned}, errors: ${errors}, elapsed: ${elapsed}s`);
}

main()
    .catch((err) => { logger.error(`Fatal scan error: ${err.message}`); process.exit(1); })
    .finally(() => { exiftool.end(); closeDb(); });
