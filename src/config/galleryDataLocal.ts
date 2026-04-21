/**
 * galleryDataLocal.ts — filesystem-based gallery data (sync).
 * Used when PHOTO_SOURCE=local (the default).
 */

import fs from 'fs-extra';
import { defaultFolderMode, FolderMode, resolveFolderMode, usingDrive, driveUrlForLocalPath, photoRowToUrl } from './photoSource';
import path from 'path';
import { getPhotoCaption, computeGridSpan, getFolderPathsUnderPrefix, getPhotosByFolderPaths, getCoverPhotoFromDb } from './exifDb';
import { logger } from './logger';

const DATA_FILE   = path.join(__dirname, '../../data/galleries.json');
export const homepageDir: string = process.env.HOMEPAGE_PHOTOS_DIR || './sample-photos/homepage';
export const galleryDir: string  = process.env.LOCAL_PHOTO_ROOT    || '/LOCAL-PHOTO-ROOT-NOT-SET';

// Browser-displayable image formats
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'];
// Browser-supported video formats
const VIDEO_EXTS = ['.mp4', '.mov', '.webm', '.ogg'];

// ── Types (shared with Drive implementation) ──────────────────────────────────

export interface Photo {
    filename:     string;
    url:          string;
    title:        string;
    caption:      string;
    order:        number;
    localPath:    string;   // relative to LOCAL_PHOTO_ROOT / gallery root
    driveFileId?: string | null;
    type:         'photo' | 'video';
    posterUrl?:   string | null;
    printUrl?:    string | null;
    width?:       number | null;
    height?:      number | null;
    gridRowSpan?: number;
}

export interface Gallery {
    slug:                string;
    folderPath:          string;   // absolute local path (or Drive folder ID when using Drive)
    urlPath:             string;
    title:               string;
    description:         string;
    password:            string | null;
    coverPhoto:          string | null;
    photoCount:          number;
    subGalleries:        Gallery[];
    visible:             boolean;
    slideshowAudio?:     string | null;
    folderMode?:      FolderMode; // default 'exports'
    photoOrder?:      string[];    // ordered filenames for pinned-first display
    defaultOrder?:    'date' | 'filename' | 'random'; // default sort for unordered photos
    childDisplay?:    'grouped' | 'flat'; // default 'grouped'
}

export interface GallerySection {
    id:          string;
    title:       string;
    description?: string;
}

export interface GalleryData {
    library:   Record<string, Partial<Gallery>>;  // keyed by slug
    galleries: CuratedGallery[];
    gallerySections?: GallerySection[];
    photos?:   Record<string, Partial<Photo>>;     // legacy; unused for local source
    homepage?: Partial<HomepageConfig>;
}
// ── Homepage configuration ────────────────────────────────────────────────────

// ── Curated gallery (formerly FeaturedEntry, now top-level) ─────────────────
export interface CuratedGallery {
    id:          string;
    title:       string;
    description: string;
    audioFile:   string;   // relative to GALLERY_PHOTOS_DIR
    minRating:   number;
    keywords:    string[];
    side:        'auto' | 'left' | 'right';
    isFeatured:  boolean;  // true = shown on home page scroll panels
    photoOrder?:    string[]; // ordered array of local_path values (manually pinned)
    defaultOrder?:  'date' | 'filename' | 'random'; // default sort for unordered photos
    sectionId?:     string;  // optional reference to GallerySection.id
    coverPhoto?:    string;  // local_path of manually chosen cover photo
}

export interface HomepageMediaCriteria {
    minRating: number;   // 0 = no rating filter
    keywords:  string[]; // empty = no keyword filter
}

export interface HomepageConfig {
    splash:   HomepageMediaCriteria;
    drift:    HomepageMediaCriteria;
}

const DEFAULT_HOMEPAGE_CONFIG: HomepageConfig = {
    splash: { minRating: 0, keywords: [] },
    drift:  { minRating: 0, keywords: [] },
};



// ── Utilities ─────────────────────────────────────────────────────────────────

export function isImage(filename: string): boolean {
    return IMAGE_EXTS.includes(path.extname(filename).toLowerCase());
}

export function isVideo(filename: string): boolean {
    return VIDEO_EXTS.includes(path.extname(filename).toLowerCase());
}

export function isMedia(filename: string): boolean {
    return isImage(filename) || isVideo(filename);
}

export function slugify(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

function folderToTitle(name: string): string {
    // Strip leading sort prefix: a single digit followed by _ or - (e.g. "1_Music" → "Music", "3-Travel" → "Travel")
    const stripped = name.replace(/^\d[_-]/, '');
    return stripped.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// ── JSON metadata store ───────────────────────────────────────────────────────

export function loadData(): GalleryData {
    try {
        const raw = fs.readJsonSync(DATA_FILE) as GalleryData;
        if (!raw.library)   raw.library   = {};
        if (!raw.galleries) raw.galleries = [];
        return raw;
    } catch (_) {
        return { library: {}, galleries: [] };
    }
}

export function saveData(data: GalleryData): void {
    fs.ensureDirSync(path.dirname(DATA_FILE));
    // Don't persist empty photos{} — legacy field no longer used for local source
    const toWrite: any = { ...data };
    if (toWrite.photos && Object.keys(toWrite.photos).length === 0) {
        delete toWrite.photos;
    }
    fs.writeJsonSync(DATA_FILE, toWrite, { spaces: 2 });
}

export function loadHomepage(): HomepageConfig {
    const data = loadData();
    const hp   = data.homepage || {};
    return {
        splash: { minRating: 0, keywords: [], ...(hp.splash || {}) },
        drift:  { minRating: 0, keywords: [], ...(hp.drift  || {}) },
    };
}

export function loadGalleries(): CuratedGallery[] {
    return loadData().galleries || [];
}


export function saveCuratedGalleryOrder(galleryId: string, photoOrder: string[]): void {
    const galleries = loadGalleries();
    const g = galleries.find((g) => g.id === galleryId);
    if (g) {
        g.photoOrder = photoOrder;
        saveGalleries(galleries);
    }
}

export function saveCuratedGalleryCover(galleryId: string, coverPhoto: string | null): void {
    const galleries = loadGalleries();
    const g = galleries.find(x => x.id === galleryId);
    if (g) {
        g.coverPhoto = coverPhoto || undefined;
        saveGalleries(galleries);
    }
}

export function clearCuratedGalleryOrder(galleryId: string): void {
    const galleries = loadGalleries();
    const g = galleries.find((g) => g.id === galleryId);
    if (g) {
        g.photoOrder = [];
        saveGalleries(galleries);
    }
}
export function loadSections(): GallerySection[] {
    return loadData().gallerySections || [];
}

export function saveSections(sections: GallerySection[]): void {
    const data = loadData();
    data.gallerySections = sections;
    saveData(data);
}

export function saveGalleries(galleries: CuratedGallery[]): void {
    const data    = loadData();
    data.galleries = galleries;
    saveData(data);
}

export function saveHomepage(config: HomepageConfig): void {
    const data    = loadData();
    data.homepage = config;
    saveData(data);
}


export function updateGalleryMeta(slug: string, updates: Partial<Gallery>): void {
    const data = loadData();
    data.library[slug] = { ...(data.library[slug] || {}), ...updates };
    saveData(data);
}

export function reorderPhotos(scope: string, orderedFilenames: string[]): void {
    const data = loadData();
    // Store as photoOrder array on the library entry
    if (!data.library[scope]) data.library[scope] = {};
    (data.library[scope] as any).photoOrder = orderedFilenames;
    saveData(data);
}

// ── Photo listing ─────────────────────────────────────────────────────────────

const WEB_FOLDER   = '_web';
const PRINT_FOLDER = '_print';
const SKIP_FOLDERS = new Set([WEB_FOLDER, PRINT_FOLDER]);

// Resolve which directory to read photos from for a gallery folder.
// If a _web subfolder exists, use it by default.
// folderMode controls whether to fall back to / also include the parent.
export function resolvePhotoFolder(
    folderPath: string,
    folderMode: FolderMode = defaultFolderMode(),
): { photoDirs: string[]; hasWeb: boolean } {
    const webDir    = path.join(folderPath, WEB_FOLDER);
    const webExists = (() => { try { return fs.statSync(webDir).isDirectory(); } catch { return false; } })();

    if (folderMode === 'exports-only') {
        // Show _web only; if no _web folder exists, show nothing
        return webExists
            ? { photoDirs: [webDir],    hasWeb: true  }
            : { photoDirs: [],          hasWeb: false };
    }

    if (folderMode === defaultFolderMode()) {
        // Show _web if it exists, otherwise show originals
        return webExists
            ? { photoDirs: [webDir],    hasWeb: true  }
            : { photoDirs: [folderPath], hasWeb: false };
    }

    // 'both': show originals + _web exports merged
    if (webExists) {
        return { photoDirs: [folderPath, webDir], hasWeb: true };
    }
    return { photoDirs: [folderPath], hasWeb: false };
}

export function getPhotosInFolderLocal(
    folderPath: string,
    scope: string,
    data?: GalleryData,
    folderMode: FolderMode = defaultFolderMode(),
    _isAdmin = false,
): Photo[] {
    const d = data || loadData();
    const { photoDirs } = resolvePhotoFolder(folderPath, folderMode);
    if (photoDirs.length === 0) return [];

    const galleryRootAbs = path.resolve(galleryDir);
    const allPhotos: Photo[] = [];
    const seenFiles = new Set<string>(); // deduplicate by filename across dirs

    // Build order map from library[scope].photoOrder
    const _libEntry    = (d.library[scope] as any) || {};
    const _photoOrder: string[] = _libEntry.photoOrder || [];
    const _orderMap    = new Map<string, number>(_photoOrder.map((fn: string, i: number) => [fn, i] as [string, number]));

    const _defaultOrder: string = _libEntry.defaultOrder || 'date';

    let orderOffset = 0;
    for (const photoDir of photoDirs) {
        let files: string[];
        try { files = fs.readdirSync(photoDir).filter(isMedia); }
        catch (_) { continue; }

        const relFolder     = path.relative(galleryRootAbs, photoDir).replace(/\\/g, '/');
        const parentRelFolder = path.relative(galleryRootAbs, folderPath).replace(/\\/g, '/');
        const urlBase       = '/photos/galleries/' + relFolder;

        for (let i = 0; i < files.length; i++) {
            const file = files[i]!;
            if (seenFiles.has(file)) continue; // skip duplicates when merging both dirs
            seenFiles.add(file);

            const MAX_ORDER = 999999;
            const localPath = relFolder ? `${relFolder}/${file}` : file;
            let title = '', caption = '', posterUrl: string | null = null, printUrl: string | null = null, width: number | null = null, height: number | null = null;
            let driveFileId: string | null = null;
            try {
                const exifMeta = getPhotoCaption(relFolder, file)
                              || getPhotoCaption(parentRelFolder, file);
                if (exifMeta) {
                    title = exifMeta.title || '';
                    caption = exifMeta.caption || '';
                    printUrl = exifMeta.printUrl || null;
                    width = exifMeta.width || null;
                    height = exifMeta.height || null;
                    driveFileId = exifMeta.driveFileId || null;
                    // Poster: resolve to Drive proxy if available
                    if (exifMeta.posterUrl) {
                        // Use poster_drive_file_id stored on the video row if available
                        if (usingDrive() && exifMeta.posterDriveFileId) {
                            posterUrl = `/drive-proxy/${encodeURIComponent(exifMeta.posterDriveFileId)}`;
                        } else {
                            if (usingDrive()) {
                                logger.warn(`Drive mode: no poster_drive_file_id for video ${localPath} — serving poster from local disk. Run: PHOTO_SOURCE=drive npm run scan:exif`);
                            }
                            posterUrl = exifMeta.posterUrl;
                        }
                    }
                }
            } catch (_) {}

            // In Drive mode use proxy URL; fall back to local
            const photoUrl = (usingDrive() && driveFileId)
                ? `/drive-proxy/${encodeURIComponent(driveFileId)}`
                : `${urlBase}/${file}`;

            allPhotos.push({
                filename:  file,
                url:       photoUrl,
                title,
                caption,
                order:     _orderMap.has(file) ? _orderMap.get(file)! : MAX_ORDER,
                localPath,
                type:      isVideo(file) ? 'video' : 'photo',
                posterUrl,
                printUrl,
                width,
                height,
                gridRowSpan: computeGridSpan(width, height),
            });
        }
        orderOffset += files.length;
    }

    // Remove companion JPEGs (same base name as a video in the same set)
    const videoBasenames = new Set(
        allPhotos.filter(p => p.type === 'video')
                 .map(p => path.basename(p.filename, path.extname(p.filename)).toLowerCase())
    );
    const finalPhotos = allPhotos.filter(p => {
            if (p.type !== 'photo') return true;
            const base = path.basename(p.filename, path.extname(p.filename)).toLowerCase();
            return !videoBasenames.has(base);
        });

    // Warn in Drive mode for any photo/video that ended up with a local URL
    if (usingDrive()) {
        for (const p of finalPhotos) {
            if (!p.url.startsWith('/drive-proxy/')) {
                logger.warn(`Drive mode: no drive_file_id for ${p.localPath} — serving from local disk. Run: PHOTO_SOURCE=drive npm run scan:exif`);
            }
        }
    }

    return finalPhotos
        .sort((a, b) => {
            if (a.order !== b.order) return a.order - b.order;
            // Tiebreaker for unordered photos: apply defaultOrder
            if (_defaultOrder === 'random') return Math.random() - 0.5;
            // Both 'date' and 'filename' fall back to filename (YYYYMMDD prefix = date order)
            return a.filename.toLowerCase() < b.filename.toLowerCase() ? -1 : 1;
        });
}

export function getHomepagePhotosLocal(): Photo[] {
    const dir = path.resolve(homepageDir);
    try {
        const files = fs.readdirSync(dir).filter(isMedia);
        const data  = loadData();
        return files.map((file, i) => {
            const key  = `homepage:${file}`;
            const meta = data.photos?.[key] || {};
            return {
                filename:  file,
                url:       `/photos/homepage/${file}`,
                title:     '',
                caption:   '',
                order:     meta.order !== undefined ? meta.order : i,
                localPath: file,
                type:      (isVideo(file) ? 'video' : 'photo') as 'photo' | 'video',
            };
        }).sort((a, b) => a.order - b.order);
    } catch (_) {
        return [];
    }
}


// ── Flat (merged) photo collection ───────────────────────────────────────────
// Recursively collects all photos from a folder and all its descendants.
// Results are merged and then re-ordered using the parent's custom order if set.
// Photos with no custom order entry sort by folderPath + filename.

function collectDescendantPhotos(
    folderPath: string,
    scope: string,       // parent gallery slug (for custom order lookup)
    data: GalleryData,
    folderMode: FolderMode,
    isAdmin: boolean,
): Photo[] {
    const photos: Photo[] = [];

    // Own photos
    const own = getPhotosInFolderLocal(folderPath, scope, data, folderMode);
    photos.push(...own);

    // Recurse into subfolders (excluding _web)
    try {
        const entries = fs.readdirSync(folderPath, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isDirectory() || SKIP_FOLDERS.has(entry.name)) continue;
            const childPath  = path.join(folderPath, entry.name);
            const childSlug  = scope + '/' + slugify(entry.name);
            const childMeta  = data.library[childSlug] || {};
            const childFolderMode = resolveFolderMode(childSlug, data.library).mode;
            const childPhotos = collectDescendantPhotos(childPath, childSlug, data, childFolderMode, isAdmin);
            photos.push(...childPhotos);
        }
    } catch (_) {}

    return photos;
}

export function getAllDescendantPhotosLocal(
    folderPath: string,
    scope: string,
    data?: GalleryData,
    folderMode: FolderMode = defaultFolderMode(),
    isAdmin = false,
): Photo[] {
    const d = data || loadData();

    // Collect all photos from this folder and all descendants
    const allPhotos = collectDescendantPhotos(folderPath, scope, d, folderMode, isAdmin);

    // Build order map from library[scope].photoOrder
    const photoOrderArr: string[] = (d.library[scope] as any)?.photoOrder || [];
    const orderMap = new Map<string, number>();
    photoOrderArr.forEach((filename: string, i: number) => orderMap.set(filename, i));

    if (orderMap.size > 0) {
        const MAX = 999999;
        allPhotos.sort((a, b) => {
            const oa = orderMap.has(a.filename) ? orderMap.get(a.filename)!
                     : orderMap.has(a.localPath) ? orderMap.get(a.localPath)!
                     : MAX;
            const ob = orderMap.has(b.filename) ? orderMap.get(b.filename)!
                     : orderMap.has(b.localPath) ? orderMap.get(b.localPath)!
                     : MAX;
            if (oa !== ob) return oa - ob;
            return (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0);
        });
    } else {
        // Default: sort by filename or random based on defaultOrder setting
        const defOrd = (d.library[scope] as any)?.defaultOrder || 'date';
        if (defOrd === 'random') {
            for (let i = allPhotos.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [allPhotos[i], allPhotos[j]] = [allPhotos[j]!, allPhotos[i]!];
            }
        } else {
            allPhotos.sort((a, b) => {
                const fa = a.filename.toLowerCase();
                const fb = b.filename.toLowerCase();
                return fa < fb ? -1 : fa > fb ? 1 : 0;
            });
        }
    }

    return allPhotos;
}

// ── Gallery building ──────────────────────────────────────────────────────────

function buildGalleryLocal(folderPath: string, slugPath: string, data: GalleryData): Gallery {
    const meta         = data.library[slugPath] || {};
    const folderName   = path.basename(folderPath);
    const folderMode = resolveFolderMode(slugPath, data.library).mode;
    const photos       = getPhotosInFolderLocal(folderPath, slugPath, data, folderMode);

    let subGalleries: Gallery[] = [];
    try {
        const entries = fs.readdirSync(folderPath, { withFileTypes: true });
        subGalleries = entries
            .filter((e) => e.isDirectory() && !SKIP_FOLDERS.has(e.name))
            .map((e) => buildGalleryLocal(
                path.join(folderPath, e.name),
                slugPath + '/' + slugify(e.name),
                data,
            ))
            .filter((g) => g.visible);
    } catch (_) {}

    let coverPhoto: string | null = null;
    if (meta.coverPhoto && String(meta.coverPhoto).trim() !== '') {
        const relFolder = path.relative(path.resolve(galleryDir), folderPath).replace(/\\/g, '/');
        // The cover photo may live in the _web subfolder — check both locations
        const inParent = path.join(folderPath, meta.coverPhoto as string);
        const inWeb    = path.join(folderPath, WEB_FOLDER, meta.coverPhoto as string);
        if (fs.existsSync(inWeb) && !fs.existsSync(inParent)) {
            const localUrl = '/photos/galleries/' + relFolder + '/' + WEB_FOLDER + '/' + meta.coverPhoto;
            coverPhoto = usingDrive() ? driveUrlForLocalPath(localUrl) || localUrl : localUrl;
        } else if (fs.existsSync(inParent)) {
            const localUrl = '/photos/galleries/' + relFolder + '/' + meta.coverPhoto;
            coverPhoto = usingDrive() ? driveUrlForLocalPath(localUrl) || localUrl : localUrl;
        }
        // If file no longer exists on disk, fall through to findCover below
    }
    if (!coverPhoto) {
        // Walk sub-galleries recursively to find the first non-video cover photo
        // BUILD: 2026-04-16-findCover
        const VIDEO_COVER_EXTS = new Set(['.mp4', '.mov', '.webm', '.ogg']);
        const isPhotoCover = (url: string | null, photo?: { filename?: string; type?: string }) => {
            if (!url) return false;
            // Prefer checking filename or type — Drive proxy URLs have no extension
            if (photo?.type === 'video') return false;
            if (photo?.filename) return !VIDEO_COVER_EXTS.has(path.extname(photo.filename).toLowerCase());
            return !VIDEO_COVER_EXTS.has(path.extname(url).toLowerCase());
        };
        const findCover = (galleries: Gallery[]): string | null => {
            for (const g of galleries) {
                if (isPhotoCover(g.coverPhoto)) return g.coverPhoto;
                const deep = findCover(g.subGalleries || []);
                if (deep) return deep;
            }
            return null;
        };
        const firstPhoto  = photos.find(p => isPhotoCover(p.url, p));
        const firstPoster = photos.find(p => p.posterUrl && isPhotoCover(p.posterUrl, { type: 'photo', filename: p.posterUrl }));
        coverPhoto = (isPhotoCover(photos[0]?.url ?? null, photos[0]) ? photos[0]?.url : null)
            ?? findCover(subGalleries)
            ?? firstPhoto?.url          // first non-video photo in this folder
            ?? firstPoster?.posterUrl   // companion JPEG for a video (video-only folder)
            ?? null;                    // truly no usable cover
    }

    return {
        slug:           slugPath,
        folderPath,
        urlPath:        slugPath,
        title:          meta.title || folderToTitle(folderName),
        description:    meta.description || '',
        password:       meta.password || null,
        coverPhoto:     coverPhoto ?? null,
        photoCount:     photos.length + subGalleries.reduce((n, g) => n + g.photoCount, 0),
        subGalleries,
        visible:        meta.visible !== false,
        slideshowAudio: (meta as any).slideshowAudio  ?? null,
        folderMode:    (((meta as any).folderMode   as string) || defaultFolderMode())  as FolderMode,
        childDisplay:  (((meta as any).childDisplay as string) || 'grouped') as 'grouped' | 'flat',
    };
}



// ── DB-based gallery building (Drive mode — no filesystem access) ──────────────

/** Convert a slug path like "2026/2026-02-01-paris" to a folder_path prefix.
 *  The slug uses slugified names; folder_path uses original names.
 *  We resolve by finding folder_paths whose slugified segments match the slug. */
function slugToFolderPathPrefix(slugPath: string, allFolderPaths: string[]): string | null {
    if (slugPath === '' || slugPath === '_root') return '';
    const slugSegs = slugPath.split('/').filter(Boolean);

    for (const fp of allFolderPaths) {
        const segs = fp.split('/');
        // Strip _web/_print suffix
        while (segs.length > 0 && (segs[segs.length-1] === '_web' || segs[segs.length-1] === '_print')) segs.pop();
        if (segs.length < slugSegs.length) continue;
        // Check that first N segments match
        const match = slugSegs.every((s, i) => slugify(segs[i]!) === s);
        if (match) {
            return segs.slice(0, slugSegs.length).join('/');
        }
    }
    return null;
}

/** Get immediate child folder original names under a given folder prefix from DB paths. */
function getImmediateChildFolders(prefix: string, allFolderPaths: string[]): string[] {
    const children = new Set<string>();
    for (const fp of allFolderPaths) {
        const segs = fp.split('/');
        // Strip _web/_print suffix
        while (segs.length > 0 && (segs[segs.length-1] === '_web' || segs[segs.length-1] === '_print')) segs.pop();

        let depth: number;
        if (prefix === '') {
            depth = 0;
        } else {
            const prefixSegs = prefix.split('/');
            if (segs.length <= prefixSegs.length) continue;
            // Check this path starts with prefix
            const matches = prefixSegs.every((s, i) => segs[i] === s);
            if (!matches) continue;
            depth = prefixSegs.length;
        }
        if (segs.length > depth && segs[depth]) {
            children.add(segs[depth]!);
        }
    }
    return Array.from(children).sort();
}

/** Build a Photo object from a DB row in Drive mode. */
function dbRowToPhoto(row: any): Photo {
    const driveFileId: string | null = row.drive_file_id || null;
    const posterDriveFileId: string | null = row.poster_drive_file_id || null;
    const isVid = ['.mp4', '.mov', '.webm', '.ogg'].includes(
        (row.file_name || '').split('.').pop()?.toLowerCase() ? '.' + (row.file_name || '').split('.').pop()?.toLowerCase() : ''
    );

    // Use photoRowToUrl so that drive-mode fallbacks (missing drive_file_id)
    // emit the informative WARN directing the photographer to re-scan with
    // PHOTO_SOURCE=drive, rather than silently producing local-disk URLs.
    const url = photoRowToUrl(row);

    let posterUrl: string | null = null;
    if (isVid && row.poster_url) {
        posterUrl = posterDriveFileId
            ? `/drive-proxy/${encodeURIComponent(posterDriveFileId)}`
            : row.poster_url;
    }

    return {
        filename:    row.file_name,
        url,
        title:       row.title || '',
        caption:     row.caption || '',
        order:       999999,
        localPath:   row.local_path,
        driveFileId,
        type:        isVid ? 'video' : 'photo',
        posterUrl,
        printUrl:    row.print_url || null,
        width:       row.width || null,
        height:      row.height || null,
        gridRowSpan: computeGridSpan(row.width || null, row.height || null),
    };
}

/** Get photos for a slug path from the DB — used in Drive mode. */
export function getPhotosInFolderFromDb(
    slugPath: string,
    data: GalleryData,
    folderMode: FolderMode = defaultFolderMode(),
): Photo[] {
    const d = (data && data.library) ? data : loadData();
    const allFolderPaths = getFolderPathsUnderPrefix('');
    const prefix = slugToFolderPathPrefix(slugPath, allFolderPaths);
    if (prefix === null) return [];

    // In exports-only mode, only show _web; in both, show _web + parent; in exports-prefer, _web or parent
    const webPath    = prefix ? prefix + '/_web' : '_web';
    const parentPath = prefix;

    let queryPaths: string[];
    if (folderMode === 'exports-only') {
        queryPaths = [webPath];
    } else if (folderMode === 'both') {
        queryPaths = [parentPath, webPath];
    } else { // exports-prefer
        const hasweb = allFolderPaths.includes(webPath);
        queryPaths = hasweb ? [webPath] : [parentPath];
    }

    const rows = getPhotosByFolderPaths(queryPaths);
    const libEntry = (d.library[slugPath] as any) || {};
    const photoOrder: string[] = libEntry.photoOrder || [];
    const orderMap = new Map<string, number>(photoOrder.map((f: string, i: number) => [f, i] as [string, number]));
    const defaultOrder: string = libEntry.defaultOrder || 'date';

    // Build photo objects, removing companion JPEGs
    const allPhotos = rows.map(dbRowToPhoto);
    const videoBasenames = new Set(
        allPhotos.filter(p => p.type === 'video')
                 .map(p => p.filename.replace(/\.[^.]+$/, '').toLowerCase())
    );
    const photos = allPhotos.filter(p => {
        if (p.type !== 'photo') return true;
        return !videoBasenames.has(p.filename.replace(/\.[^.]+$/, '').toLowerCase());
    });

    // Apply order
    const MAX = 999999;
    photos.forEach(p => {
        p.order = orderMap.has(p.filename) ? orderMap.get(p.filename)! :
                  orderMap.has(p.localPath) ? orderMap.get(p.localPath)! : MAX;
    });
    photos.sort((a, b) => {
        if (a.order !== b.order) return a.order - b.order;
        if (defaultOrder === 'random') return Math.random() - 0.5;
        return a.filename.toLowerCase() < b.filename.toLowerCase() ? -1 : 1;
    });

    return photos;
}

/** Build a Gallery object from the DB — used in Drive mode. */
function buildGalleryFromDb(
    folderOrigName: string,
    slugPath: string,
    prefix: string,
    allFolderPaths: string[],
    data: GalleryData,
): Gallery {
    const meta       = (data.library[slugPath] || {}) as any;
    const folderMode = resolveFolderMode(slugPath, data.library).mode;
    const photos     = getPhotosInFolderFromDb(slugPath, data, folderMode);

    // Build sub-galleries from immediate child folder names
    const childNames = getImmediateChildFolders(prefix, allFolderPaths);
    const subGalleries: Gallery[] = childNames
        .map(name => buildGalleryFromDb(
            name,
            slugPath === '_root' || slugPath === '' ? slugify(name) : slugPath + '/' + slugify(name),
            prefix ? prefix + '/' + name : name,
            allFolderPaths,
            data,
        ))
        .filter(g => g.visible);

    // Cover photo resolution
    let coverPhoto: string | null = null;
    if (meta.coverPhoto) {
        // Try stored coverPhoto — look up its Drive ID
        const webPrefix  = prefix ? prefix + '/_web' : '_web';
        const coverInWeb = webPrefix + '/' + meta.coverPhoto;
        const coverInParent = prefix ? prefix + '/' + meta.coverPhoto : meta.coverPhoto;
        const { getDb } = require('./exifDb');
        const db = getDb();
        const coverRow = db.prepare('SELECT drive_file_id FROM photos WHERE local_path = ?').get(coverInWeb)
                      || db.prepare('SELECT drive_file_id FROM photos WHERE local_path = ?').get(coverInParent) as any;
        if (coverRow?.drive_file_id) {
            coverPhoto = `/drive-proxy/${encodeURIComponent(coverRow.drive_file_id)}`;
        }
    }

    if (!coverPhoto) {
        // Auto-detect: first non-video from this folder or sub-galleries
        const VIDEO_COVER_EXTS = new Set(['.mp4', '.mov', '.webm', '.ogg']);
        const isPhotoCover = (url: string | null, photo?: { filename?: string; type?: string }) => {
            if (!url) return false;
            if (photo?.type === 'video') return false;
            if (photo?.filename) return !VIDEO_COVER_EXTS.has(('.' + photo.filename.split('.').pop()!).toLowerCase());
            return !VIDEO_COVER_EXTS.has(('.' + url.split('.').pop()!).toLowerCase());
        };
        const findCover = (galleries: Gallery[]): string | null => {
            for (const g of galleries) {
                if (isPhotoCover(g.coverPhoto)) return g.coverPhoto;
                const deep = findCover(g.subGalleries || []);
                if (deep) return deep;
            }
            return null;
        };
        const firstPhoto  = photos.find(p => isPhotoCover(p.url, p));
        const firstPoster = photos.find(p => p.posterUrl && isPhotoCover(p.posterUrl, { type: 'photo', filename: p.posterUrl }));
        coverPhoto = (isPhotoCover(photos[0]?.url ?? null, photos[0]) ? photos[0]?.url : null)
            ?? findCover(subGalleries)
            ?? firstPhoto?.url
            ?? firstPoster?.posterUrl
            ?? null;
    }

    return {
        slug:          slugPath,
        folderPath:    prefix,
        urlPath:       slugPath,
        title:         meta.title || folderToTitle(folderOrigName),
        description:   meta.description || '',
        password:      meta.password || null,
        coverPhoto:    coverPhoto ?? null,
        photoCount:    photos.length + subGalleries.reduce((n, g) => n + g.photoCount, 0),
        subGalleries,
        visible:       meta.visible !== false,
        slideshowAudio: meta.slideshowAudio ?? null,
        folderMode:    (meta.folderMode || defaultFolderMode()) as FolderMode,
        childDisplay:  (meta.childDisplay || 'grouped') as 'grouped' | 'flat',
    };
}

/** Get root-level galleries from DB — used in Drive mode. */
export function getGalleriesFromDb(): Gallery[] {
    const data           = loadData();
    const allFolderPaths = getFolderPathsUnderPrefix('');
    const topLevelNames  = getImmediateChildFolders('', allFolderPaths);
    return topLevelNames
        .map(name => buildGalleryFromDb(name, slugify(name), name, allFolderPaths, data))
        .filter(g => g.visible);
}

/** Get a specific gallery by slug from DB — used in Drive mode. */
export function getGalleryBySlugFromDb(slugPath: string): Gallery | null {
    const data           = loadData();
    const allFolderPaths = getFolderPathsUnderPrefix('');

    if (slugPath === '_root' || slugPath === '') {
        // Root: virtual gallery containing top-level folders
        return buildGalleryFromDb('_root', '_root', '', allFolderPaths, data);
    }

    const prefix = slugToFolderPathPrefix(slugPath, allFolderPaths);
    if (prefix === null) return null;

    const folderOrigName = prefix.split('/').pop() || slugPath;
    return buildGalleryFromDb(folderOrigName, slugPath, prefix, allFolderPaths, data);
}

/** Get all descendant photos from DB for flat display mode — used in Drive mode. */
export function getAllDescendantPhotosFromDb(
    slugPath: string,
    data: GalleryData,
    folderMode: FolderMode = defaultFolderMode(),
): Photo[] {
    const allFolderPaths = getFolderPathsUnderPrefix('');
    const prefix = slugToFolderPathPrefix(slugPath, allFolderPaths);
    if (prefix === null) return [];

    // Get all folder_paths under this prefix (including _web subfolders)
    const folderPaths = getFolderPathsUnderPrefix(prefix);
    const rows = getPhotosByFolderPaths(
        folderMode === 'exports-only' ? folderPaths.filter(f => f.endsWith('/_web') || f === prefix + '/_web') :
        folderMode === 'both'        ? folderPaths :
        /* exports-prefer */           folderPaths // includes _web, filter below
    );

    const allPhotos = rows.map(dbRowToPhoto);
    const videoBasenames = new Set(
        allPhotos.filter(p => p.type === 'video')
                 .map(p => p.filename.replace(/\.[^.]+$/, '').toLowerCase())
    );
    return allPhotos.filter(p => {
        if (p.type !== 'photo') return true;
        return !videoBasenames.has(p.filename.replace(/\.[^.]+$/, '').toLowerCase());
    });
}
export function getGalleriesLocal(): Gallery[] {
    const dir  = path.resolve(galleryDir);
    const data = loadData();
    try {
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.isDirectory() && !SKIP_FOLDERS.has(e.name))
            .map((e) => buildGalleryLocal(path.join(dir, e.name), slugify(e.name), data))
            .filter((g) => g.visible);
    } catch (_) {
        return [];
    }
}

export function getGalleryBySlugLocal(slugPath: string): Gallery | null {
    const data     = loadData();
    const rootDir  = path.resolve(galleryDir);
    // '_root' is the reserved slug for the root library folder
    if (slugPath === '_root' || slugPath === '') {
        return buildGalleryLocal(rootDir, '_root', data);
    }
    const segments = slugPath.split('/').filter(Boolean);
    let currentDir = rootDir;

    for (const segment of segments) {
        let found = false;
        try {
            const entries = fs.readdirSync(currentDir, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.isDirectory() && !SKIP_FOLDERS.has(entry.name) && slugify(entry.name) === segment) {
                    currentDir = path.join(currentDir, entry.name);
                    found = true;
                    break;
                }
            }
        } catch (_) {}
        if (!found) return null;
    }
    if (currentDir === rootDir) return null;
    return buildGalleryLocal(currentDir, slugPath, data);
}

export function getGalleryPhotosLocal(slug: string, isAdmin = false): Photo[] {
    const gallery = getGalleryBySlugLocal(slug);
    if (!gallery) return [];
    const d          = loadData();
    const folderMode = resolveFolderMode(slug, d.library).mode;
    return getPhotosInFolderLocal(gallery.folderPath, slug, d, folderMode);
}

