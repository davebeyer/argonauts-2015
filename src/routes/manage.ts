/**
 * manage.ts — Library folder management routes at /admin/library/:galleryPath(*)
 *
 * Examples:
 *   GET  /admin/library/trips/venice          → manage page for trips/venice
 *   POST /admin/library/trips/venice/settings → save settings
 *   POST /admin/library/trips/venice/audio    → upload audio
 *   POST /admin/library/trips/venice/cover    → set cover photo
 *   POST /admin/library/trips/venice/reorder  → save photo order
 */

import { Router, Request, Response } from 'express';
import { defaultFolderMode, resolveFolderMode } from '../config/photoSource';
import path from 'path';
import { requireAdmin } from '../middleware/auth';
import { getGalleries, getGalleryBySlug, loadData, updateGalleryMeta, reorderPhotos } from '../config/galleryData';
import { getGalleryBySlugLocal, getPhotosInFolderLocal, getAllDescendantPhotosLocal } from '../config/galleryDataLocal';
import { logger } from '../config/logger';

const router = Router();

const galleryDir: string = process.env.LOCAL_PHOTO_ROOT   || './sample-photos/galleries';


// ── GET manage page ───────────────────────────────────────────────────────────
// Bare /admin/library → manage the root gallery folder via reserved _root slug
router.get('/', requireAdmin, (_req: Request, res: Response) => {
    res.redirect('/admin/library/_root');
});

router.get('/:galleryPath(*)', requireAdmin, async (req: Request, res: Response) => {
    const rawSlug   = req.params.galleryPath;
    // _root is a reserved alias for the root library folder (empty slug)
    const slug      = rawSlug;  // '_root' is stored as-is in galleries.json
    const galleries = await getGalleries();
    const gallery   = galleries.find((g) => g.slug === slug)
                   || await getGalleryBySlug(slug)
                   || { slug, urlPath: slug, folderPath: '', title: slug, description: '',
                        password: null, visible: true, coverPhoto: null, photoCount: 0, subGalleries: [] };

    // Single loadData() call — reuse throughout this handler
    const data          = loadData();
    const libEntry      = data.library[slug] || {} as any;
    const galleryMeta   = libEntry;
    const galleryObj    = getGalleryBySlugLocal(slug);
    const childDisplay  = (libEntry as any).childDisplay || 'grouped';
    const resolvedMode  = resolveFolderMode(slug, data.library);
    const folderMode    = resolvedMode.mode as 'exports-only' | 'exports-prefer' | 'both';
    const folderModeNote = (libEntry as any).folderMode ? '' : resolvedMode.source === 'default' ? 'default' : `inherited from ${resolvedMode.source.replace('ancestor:', '')}`;
    const allPhotos = galleryObj
        ? (childDisplay === 'flat'
            ? getAllDescendantPhotosLocal(galleryObj.folderPath, slug, data, folderMode, true)
            : getPhotosInFolderLocal(galleryObj.folderPath, slug, data, folderMode, true))
        : [];

    const photoOrderArr: string[] = (libEntry as any).photoOrder || [];
    const orderMap3     = new Map<string, number>(photoOrderArr.map((fn: string, i: number) => [fn, i]));
    const hasPinned     = orderMap3.size > 0;

    // Pinned: photos with explicit order, sorted by order value
    const pinnedPhotos = hasPinned
        ? [...allPhotos]
            .filter(p => orderMap3.has(p.filename) || orderMap3.has(p.localPath))
            .sort((a, b) => {
                const oa = orderMap3.has(a.filename) ? orderMap3.get(a.filename)! : orderMap3.get(a.localPath) ?? 999999;
                const ob = orderMap3.has(b.filename) ? orderMap3.get(b.filename)! : orderMap3.get(b.localPath) ?? 999999;
                return oa - ob;
            })
        : [];

    // Date-sorted: not pinned, sorted by dateTaken then localPath
    const pinnedPaths = new Set(pinnedPhotos.map(p => p.localPath));
    const dateSortedPhotos = allPhotos
        .filter(p => !pinnedPaths.has(p.localPath))
        .sort((a, b) => {
            // dateTaken not on Photo type — use filename as proxy (YYYYMMDD prefix)
            const fa = a.filename || '';
            const fb = b.filename || '';
            return fa < fb ? -1 : fa > fb ? 1 : 0;
        });

    // Legacy: pass combined photos for cover photo selection (uses all)
    const photos = allPhotos;

    // Build breadcrumbs from slug path segments
    const breadcrumbs = slug === '_root'
        ? []
        : slug.split('/').map((part: string, i: number, arr: string[]) => ({
            label: part.replace(/^\d[_-]/, '').replace(/[-_]/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()),
            href:  '/library/' + arr.slice(0, i + 1).join('/'),
          }));

    const managePath = slug === '' ? '_root' : slug;
    res.render('admin/gallery-edit', {
        title:              (gallery as any).title + ' | Manage',
        layout:             'admin',
        adminJs:            true,
        gallery,
        photos,
        slug:               managePath,
        breadcrumbs,
        slideshowAudio:     (libEntry as any).slideshowAudio || null,
        coverPhoto:         (libEntry as any).coverPhoto || null,
        folderMode,
        folderModeNote,
        childDisplay,
        managePath,
        pinnedPhotos,
        dateSortedPhotos,
        defaultOrder:       (libEntry as any).defaultOrder || 'date',
    });
});

// ── POST settings ─────────────────────────────────────────────────────────────
router.post('/:galleryPath(*)/settings', requireAdmin, (req: Request, res: Response) => {
    const slug = req.params.galleryPath;  // '_root' stored as-is
    const { password, visible, folderMode, childDisplay, defaultOrder, slideshowAudio } = req.body as Record<string, string>;
    const updates: any = {
        password:      password || null,
        defaultOrder:  (['date', 'filename', 'random'].includes(defaultOrder) ? defaultOrder : undefined),
        visible:       visible === 'on',
        folderMode:    ((['exports-only', 'exports-prefer', 'both'].includes(folderMode) ? folderMode : defaultFolderMode())),
        childDisplay:  (['grouped', 'flat'].includes(childDisplay) ? childDisplay : 'grouped'),
        slideshowAudio: slideshowAudio?.trim() || null,
    };
    updateGalleryMeta(slug, updates);
    req.flash('success', 'Gallery settings saved.');
    res.redirect('/admin/library/' + (slug === '' ? '_root' : slug));
});


// ── POST cover ────────────────────────────────────────────────────────────────
router.post('/:galleryPath(*)/cover', requireAdmin, (req: Request, res: Response) => {
    const slug         = req.params.galleryPath;  // '_root' stored as-is
    const { filename } = req.body as Record<string, string>;
    updateGalleryMeta(slug, { coverPhoto: filename || null } as any);
    req.flash('success', filename ? 'Cover photo set.' : 'Cover photo cleared.');
    res.redirect('/admin/library/' + (slug === '' ? '_root' : slug));
});

// ── POST reorder ──────────────────────────────────────────────────────────────
router.post('/:galleryPath(*)/reorder', requireAdmin, (req: Request, res: Response) => {
    reorderPhotos(req.params.galleryPath, req.body.order as string[]);
    res.json({ ok: true });
});

export default router;
