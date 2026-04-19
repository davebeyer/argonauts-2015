/**
 * galleryData.ts — public API for gallery and photo data.
 *
 * All functions are async. Internally they delegate to either the local
 * filesystem implementation or the Google Drive implementation depending
 * on PHOTO_SOURCE in .env.
 *
 * Sync helpers (loadData, saveData, updateGalleryMeta, etc.) remain sync
 * because they only touch galleries.json, which is always local.
 */

import fs from 'fs-extra';
import { defaultFolderMode, FolderMode } from './photoSource';
import path from 'path';
import { usingDrive } from './photoSource';

// ── Re-export so importers don't need to know about the split ─────────────────
export * from './galleryDataLocal'; // types, slugify, isImage, loadData, saveData, update* etc.

import {
    getGalleriesLocal,
    getGalleryBySlugLocal,
    getPhotosInFolderLocal,
    getHomepagePhotosLocal,
    getGalleryPhotosLocal,
    getAllDescendantPhotosLocal,
    getGalleriesFromDb,
    getGalleryBySlugFromDb,
    getPhotosInFolderFromDb,
    getAllDescendantPhotosFromDb,
} from './galleryDataLocal';

import type { Gallery, Photo } from './galleryDataLocal';

// ── Async public API ──────────────────────────────────────────────────────────

// In Drive mode: use DB-based functions (no filesystem access needed).
// In local mode: use filesystem-based functions.
// This means Drive mode works identically on a cloud server (no LOCAL_PHOTO_ROOT)
// and on a local machine, enabling full testing of cloud behavior locally.
export async function getGalleries(): Promise<Gallery[]> {
    return usingDrive() ? getGalleriesFromDb() : getGalleriesLocal();
}

export async function getGalleryBySlug(slugPath: string): Promise<Gallery | null> {
    return usingDrive() ? getGalleryBySlugFromDb(slugPath) : getGalleryBySlugLocal(slugPath);
}

export async function getPhotosInFolder(
    folderPath: string,
    scope: string,
    folderMode: FolderMode = defaultFolderMode(),
    data?: any,
): Promise<Photo[]> {
    return usingDrive()
        ? getPhotosInFolderFromDb(scope, data || {}, folderMode)
        : getPhotosInFolderLocal(folderPath, scope, data, folderMode);
}

// Returns photos for display, respecting childDisplay (flat vs grouped).
export async function getPhotosForDisplay(
    gallery: Gallery,
    _isAdmin = false,
): Promise<Photo[]> {
    const childDisplay = (gallery.childDisplay || 'grouped') as 'grouped' | 'flat';
    const folderMode   = (gallery.folderMode   || defaultFolderMode()) as FolderMode;

    if (childDisplay === 'flat') {
        if (usingDrive()) {
            const data = await import('./galleryDataLocal').then(m => m.loadData());
            return getAllDescendantPhotosFromDb(gallery.slug, data, folderMode);
        }
        return getAllDescendantPhotosLocal(gallery.folderPath, gallery.slug, undefined, folderMode);
    }

    return getPhotosInFolder(gallery.folderPath, gallery.slug, folderMode);
}

export async function getHomepagePhotos(): Promise<Photo[]> {
    // Homepage photos use DB-based criteria queries which work in both modes
    return getHomepagePhotosLocal();
}


