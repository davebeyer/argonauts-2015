/**
 * galleryDataDrive.ts — Google Drive-based gallery data (async).
 * Used when PHOTO_SOURCE=drive.
 *
 * Folder structure on Drive mirrors the local disk.
 * folderPath on Gallery objects holds the Drive folder ID (not a local path).
 */

import { listFolder, rootFolderId, DriveItem } from './drive';
import { loadData, slugify, Gallery, Photo, galleryDir } from './galleryDataLocal';
import { getPhotoCaption } from './exifDb';
import path from 'path';

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.ogg']);

function isImageItem(item: DriveItem): boolean {
    const ext = path.extname(item.name).toLowerCase();
    return item.isImage || IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext);
}

function isVideoItem(item: DriveItem): boolean {
    return VIDEO_EXTS.has(path.extname(item.name).toLowerCase());
}

function folderToTitle(name: string): string {
    return name.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function driveProxyUrl(driveFileId: string): string {
    return `/drive-proxy/${encodeURIComponent(driveFileId)}`;
}

// Build a Photo from a Drive file item
function driveItemToPhoto(
    item: DriveItem,
    index: number,
    slugPath: string,
    folderRelPath: string,   // relative path for exif.db lookup
    order?: number,
): Photo {
    // Try to get title/caption from exif.db (keyed by local_path)
    const folderPart = folderRelPath;
    let title = '', caption = '';
    try {
        const meta = getPhotoCaption(folderPart, item.name);
        if (meta) { title = meta.title || ''; caption = meta.caption || ''; }
    } catch (_) {}

    return {
        filename:    item.name,
        url:         driveProxyUrl(item.id),
        title,
        caption,
        order:       order !== undefined ? order : index,
        localPath:   folderRelPath ? `${folderRelPath}/${item.name}` : item.name,
        driveFileId: item.id,
        type:        isVideoItem(item) ? 'video' : 'photo',
    };
}

// ── Core async builder ────────────────────────────────────────────────────────

async function buildGalleryDrive(
    folderId: string,
    folderName: string,
    slugPath: string,
    folderRelPath: string,  // relative path from Drive root (for exif.db lookups)
    data: ReturnType<typeof loadData>,
): Promise<Gallery> {
    const meta  = data.library[slugPath] || {};
    const items = await listFolder(folderId);

    const imageItems  = items.filter(isImageItem);
    const folderItems = items.filter((i) => i.isFolder);

    // Apply custom order from galleries.json
    const orderedPhotos = imageItems.map((item, i) => {
        const key   = `${slugPath}:${item.name}`;
        const order = data.photos?.[key]?.order;
        return driveItemToPhoto(item, i, slugPath, folderRelPath, order);
    }).sort((a, b) => a.order - b.order);

    // Recurse into sub-folders
    const subGalleries: Gallery[] = [];
    for (const folder of folderItems) {
        const childSlug    = slugPath + '/' + slugify(folder.name);
        const childRelPath = folderRelPath ? `${folderRelPath}/${folder.name}` : folder.name;
        const child        = await buildGalleryDrive(folder.id, folder.name, childSlug, childRelPath, data);
        if (child.visible) subGalleries.push(child);
    }

    // Cover photo
    let coverPhoto: string | null = null;
    if (meta.coverPhoto) {
        const coverItem = imageItems.find((i) => i.name === meta.coverPhoto);
        if (coverItem) coverPhoto = driveProxyUrl(coverItem.id);
    }
    if (!coverPhoto) {
        coverPhoto = orderedPhotos[0]?.url ?? subGalleries[0]?.coverPhoto ?? null;
    }

    return {
        slug:           slugPath,
        folderPath:     folderId,   // Drive folder ID stored as folderPath
        urlPath:        slugPath,
        title:          meta.title || folderToTitle(folderName),
        description:    meta.description || '',
        password:       meta.password || null,
        coverPhoto,
        photoCount:     orderedPhotos.length + subGalleries.reduce((n, g) => n + g.photoCount, 0),
        subGalleries,
        visible:        meta.visible !== false,
        slideshowAudio: (meta as any).slideshowAudio ?? null,
    };
}

// ── Public async API ──────────────────────────────────────────────────────────

export async function getGalleriesDrive(): Promise<Gallery[]> {
    const data    = loadData();
    const rootId  = rootFolderId();
    if (!rootId) return [];

    const items = await listFolder(rootId);
    const results: Gallery[] = [];
    for (const item of items.filter((i) => i.isFolder)) {
        const slug    = slugify(item.name);
        const gallery = await buildGalleryDrive(item.id, item.name, slug, item.name, data);
        if (gallery.visible) results.push(gallery);
    }
    return results;
}

export async function getGalleryBySlugDrive(slugPath: string): Promise<Gallery | null> {
    const data     = loadData();
    const rootId   = rootFolderId();
    if (!rootId) return null;

    const segments = slugPath.split('/').filter(Boolean);
    let currentId  = rootId;
    let folderName = '';
    const relParts: string[] = [];

    for (const segment of segments) {
        const items  = await listFolder(currentId);
        const match  = items.find((i) => i.isFolder && slugify(i.name) === segment);
        if (!match) return null;
        currentId  = match.id;
        folderName = match.name;
        relParts.push(match.name);
    }

    if (!folderName) return null;
    return buildGalleryDrive(currentId, folderName, slugPath, relParts.join('/'), data);
}

export async function getPhotosInFolderDrive(folderId: string, scope: string): Promise<Photo[]> {
    const data  = loadData();
    const items = await listFolder(folderId);

    // folderId here is the Drive folder ID stored in gallery.folderPath
    // We need the relPath for exif.db lookup — derive from scope (which is the slug path)
    // The slug uses slugified names, but exif.db uses original names.
    // Best effort: use scope as a proxy for the folder relative path.
    const folderRelPath = scope;

    return items
        .filter(isImageItem)
        .map((item, i) => {
            const key   = `${scope}:${item.name}`;
            const order = data.photos?.[key]?.order;
            return driveItemToPhoto(item, i, scope, folderRelPath, order);
        })
        .sort((a, b) => a.order - b.order);
}

export async function getHomepagePhotosDrive(): Promise<Photo[]> {
    // Homepage photos are always local (they're uploaded via admin, not from Drive)
    const { getHomepagePhotosLocal } = await import('./galleryDataLocal');
    return getHomepagePhotosLocal();
}

export async function deletePhotoDrive(scope: string, filename: string): Promise<void> {
    // Drive files are read-only via the service account (viewer role).
    // Deletion is not supported — log a warning and only remove from galleries.json.
    const { loadData, saveData } = await import('./galleryDataLocal');
    const data = loadData();
    if (data.photos) delete data.photos[`${scope}:${filename}`];
    saveData(data);
    console.warn(`[Drive] Photo deletion not supported for Drive source. Removed from metadata only: ${scope}/${filename}`);
}
