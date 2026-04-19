/**
 * Featured (keyword-filtered) gallery routes.
 * /gallery/Animals            → all photos tagged Animals or Animals|*
 * /gallery/Animals/Birds      → all photos tagged Animals|Birds or Animals|Birds|*
 */
import { loadSiteConfig } from '../config/siteConfig';
import { Router, Request, Response } from 'express';
import path from 'path';
import { getPhotoByLocalPath, getPhotosByKeyword, countPhotosByKeyword, getPhotosByCriteria, countPhotosByCriteria, travelCaptionForRow, applyPhotoOrder, applyDefaultOrder, computeGridSpan } from '../config/exifDb';
import { getDb } from '../config/exifDb';
import { logger } from '../config/logger';
import { photoRowToUrl, usingDrive, driveUrlForLocalPath, driveUrlForLocalPathAsync } from '../config/photoSource';
import { loadGalleries, loadSections, saveCuratedGalleryOrder, clearCuratedGalleryOrder } from '../config/galleryDataLocal';
import { requireAdmin } from '../middleware/auth';

function siteSuffix(): string {
    return ' | ' + (loadSiteConfig().siteName || "Dave's Gaze");
}

function autoLink(text: string): string {
    return text.replace(/https?:\/\/[^\s<>"']+/g, (url) =>
        `<a href="${url}" target="_blank" rel="noopener" class="desc-link">${url}</a>`
    );
}

const router = Router();
const VIDEO_EXTS_FT = new Set(['.mp4', '.mov', '.webm', '.ogg']);
function mediaType(fileName: string): 'photo' | 'video' {
    return VIDEO_EXTS_FT.has(path.extname(fileName || '').toLowerCase()) ? 'video' : 'photo';
}

// Convert a URL path like /featured/Animals/Birds → keyword "Animals|Birds"
function segmentsToKeyword(segments: string): string {
    return segments.split('/').filter(Boolean).join('|');
}

// /featured/rated/4  → all photos with rating >= 4
// /featured/rated/4/exact → photos with rating exactly 4
// /gallery?minRating=4&keywords=Venice+masqueraders,Landscapes
// Pure query-param route for homepage featured panel click-through
router.get('/', async (req: Request, res: Response) => {
    const minRating  = parseInt((req.query.minRating as string) || '0', 10) || 0;
    const kwParam    = (req.query.keywords as string) || '';
    const keywords   = kwParam ? kwParam.split(',').map((k: string) => k.trim()).filter(Boolean) : [];
    const page       = parseInt((req.query.page as string) || '1', 10);
    const perPage    = 200;
    const offset     = (page - 1) * perPage;
    const titleParam = (req.query.title as string) || '';

    // Look up matching curated gallery by id first, then by criteria
    const galleries      = loadGalleries();
    const idParam        = (req.query.id as string) || '';
    const matchedGallery = galleries.find(g =>
        (idParam && g.id === idParam) ||
        (!idParam && g.minRating === minRating &&
         g.keywords.length === keywords.length &&
         g.keywords.every((k, i) => k === keywords[i]))
    );

    // When gallery is found by id, use its stored criteria
    const effectiveRating   = idParam && matchedGallery ? matchedGallery.minRating   : minRating;
    const effectiveKeywords = idParam && matchedGallery ? matchedGallery.keywords     : keywords;

    const allRowsRaw = getPhotosByCriteria({ minRating: effectiveRating, keywords: effectiveKeywords }, 1000);

    const allRows = applyPhotoOrder(allRowsRaw, matchedGallery?.photoOrder || [], matchedGallery?.defaultOrder);
    const total   = allRows.length;
    const rows    = allRows.slice(offset, offset + perPage);
    const photos  = rows.map((row: any) => ({
        url:         photoRowToUrl(row),
        driveFileId: row.drive_file_id,
        caption:     row.caption || travelCaptionForRow(row) || '',
        title:       row.title   || '',
        filename:    row.file_name,
        folderPath:  row.folder_path,
        type:        mediaType(row.file_name),
        posterUrl:   (usingDrive() && row.poster_drive_file_id)
            ? `/drive-proxy/${encodeURIComponent(row.poster_drive_file_id)}`
            : (driveUrlForLocalPath(row.poster_url) || null),
        printUrl:    row.print_url   || null,
        gridRowSpan: computeGridSpan(row.width || null, row.height || null),
    }));

    const label       = matchedGallery?.title || titleParam || [
        minRating > 0 ? `${minRating}★+` : '',
        keywords.length ? keywords.join(', ') : '',
    ].filter(Boolean).join(' · ') || 'Gallery';
    const rawDesc = matchedGallery?.description || '';
    const description = rawDesc
        ? rawDesc.split(/\n\n+/).map((p: string) => `<p>${autoLink(p.replace(/\n/g, '<br>'))}</p>`).join('')
        : '';

    const totalPages = Math.ceil(total / perPage);
    const view       = (req.query.view as string) || 'lightbox';

    res.render('featured', {
        title:         `${label}${siteSuffix()}`,
        description:   description || label,
        keyword:       '',
        keywordLabel:  label,
        galleryDescription: description,
        galleryDescriptionRaw: rawDesc,
        breadcrumbs:   [],
        showBreadcrumb: false,
        galleryId:     matchedGallery?.id || null,
        defaultOrder:  matchedGallery?.defaultOrder || 'date',
        slideshowUrl:  (() => {
            const u = new URL(req.originalUrl, 'http://x');
            u.searchParams.set('view', 'slideshow');
            return u.pathname + u.search;
        })(),
        paginationBase: (() => {
            const u = new URL(req.originalUrl, 'http://x');
            u.searchParams.delete('page');
            u.searchParams.delete('view');
            return u.pathname + u.search; // e.g. /gallery?id=x&keywords=Travel&minRating=3&title=T
        })(),
        photos,
        slideshowJson: JSON.stringify(photos.map((p) => ({ url: p.url, caption: p.caption, title: p.title, type: p.type || 'photo' }))),
        slideTotal:    photos.length,
        total,
        page,
        totalPages,
        hasPrev:       page > 1,
        hasNext:       page < totalPages,
        prevPage:      page - 1,
        nextPage:      page + 1,
        isSlideshow:   view === 'slideshow',
        hasPhotos:     photos.length > 0,
        slideshowAudioUrl: matchedGallery?.audioFile
            ? (await driveUrlForLocalPathAsync('/photos/galleries/' + matchedGallery.audioFile))
            : null,
    });
});

router.get('/rated/:n', (req: Request, res: Response) => {
    const n       = parseInt(req.params.n, 10);
    if (isNaN(n) || n < 1 || n > 5) return res.status(404).render('404', { title: '404' });

    const page    = parseInt((req.query.page as string) || '1', 10);
    const exact   = req.query.exact === '1';
    const perPage = 60;
    const offset  = (page - 1) * perPage;

    const db      = getDb();
    const EXCL    = `folder_path NOT LIKE '%/_print' AND folder_path != '_print'`;
    const whereClause = exact ? `rating = ${n} AND ${EXCL}` : `rating >= ${n} AND ${EXCL}`;
    const total   = (db.prepare(`SELECT COUNT(*) as c FROM photos WHERE ${whereClause}`).get() as any).c;
    const rows    = db.prepare(
        `SELECT * FROM photos WHERE ${whereClause} ORDER BY rating DESC, folder_path, file_name LIMIT ? OFFSET ?`
    ).all(perPage, offset) as any[];

    const photos  = rows.map((row: any) => ({
        url:        photoRowToUrl(row),
        driveFileId: row.drive_file_id,
        caption:    row.caption || travelCaptionForRow(row) || '',
        title:      row.title   || '',
        filename:   row.file_name,
        folderPath: row.folder_path,
        type:       mediaType(row.file_name),
        posterUrl:  (row.poster_drive_file_id && usingDrive())
            ? `/drive-proxy/${encodeURIComponent(row.poster_drive_file_id)}`
            : (driveUrlForLocalPath(row.poster_url) || null),
        printUrl:   row.print_url   || null,
        gridRowSpan: computeGridSpan(row.width || null, row.height || null),
    }));

    const stars       = '★'.repeat(n) + '☆'.repeat(5 - n);
    const label       = exact ? `Rated ${stars}` : `Rated ${stars} or higher`;
    const totalPages  = Math.ceil(total / perPage);

    res.render('featured', {
        title:        `${label}${siteSuffix()}`,
        description:  `Photos ${exact ? 'rated' : 'rated at least'} ${n} star${n !== 1 ? 's' : ''}`,
        keyword:      `rated/${n}`,
        keywordLabel: label,
        breadcrumbs:  [{ label, href: `/gallery/rated/${n}`, last: true }],
        showBreadcrumb: true,
        slideshowUrl:  `/gallery/rated/${n}?exact=${exact ? '1' : '0'}&view=slideshow`,
        photos,
        slideshowJson: JSON.stringify(photos.map((p: any) => ({ url: p.url, caption: p.caption, title: p.title, type: p.type || 'photo' }))),
        slideTotal:   photos.length,
        total,
        page,
        totalPages,
        hasPrev:      page > 1,
        hasNext:      page < totalPages,
        prevPage:     page - 1,
        nextPage:     page + 1,
        isSlideshow:  (req.query.view as string) === 'slideshow',
        hasPhotos:    photos.length > 0,
    });
});


// GET /gallery/listing → curated gallery listing page with cover photos
router.get('/listing', (req: Request, res: Response) => {
    const _req = req;
    const galleries = loadGalleries();
    const items = galleries.map((g: any) => {
        // Fetch a small batch so we can find a usable cover image
        const rows  = getPhotosByCriteria({ minRating: g.minRating, keywords: g.keywords }, 10);
        const VIDEO_EXTS_L = new Set(['.mp4', '.mov', '.webm', '.ogg']);
        let cover: string | null = null;
        for (const row of rows) {
            const ext = (row.file_name || '').split('.').pop()?.toLowerCase() || '';
            if (!VIDEO_EXTS_L.has('.' + ext)) {
                // Prefer a photo row
                cover = photoRowToUrl(row);
                break;
            } else if (row.poster_drive_file_id && usingDrive()) {
                // Video with a companion poster — use Drive proxy
                cover = `/drive-proxy/${encodeURIComponent(row.poster_drive_file_id)}`;
                break;
            } else if (row.poster_url) {
                // Video with companion poster — local URL (warn if in Drive mode)
                if (usingDrive()) logger.warn(`Drive mode: gallery listing using local poster_url for ${row.local_path} — run PHOTO_SOURCE=drive scan`);
                cover = driveUrlForLocalPath(row.poster_url) || row.poster_url;
                break;
            }
        }
        // Fall back to first row's URL if nothing better found
        if (!cover && rows.length) {
            const r = rows[0];
            if (r.poster_drive_file_id && usingDrive()) {
                cover = `/drive-proxy/${encodeURIComponent(r.poster_drive_file_id)}`;
            } else {
                cover = r.poster_url ? (driveUrlForLocalPath(r.poster_url) || r.poster_url) : photoRowToUrl(r);
            }
        }
        // Override with manually chosen cover photo — fetch directly by local_path
        if (g.coverPhoto) {
            const coverRow = getPhotoByLocalPath(g.coverPhoto);
            if (coverRow) cover = coverRow.poster_url || photoRowToUrl(coverRow);
        }
        return { ...g, cover, href: `/gallery?id=${g.id}` };
    });
    const sections = loadSections();
    // Build section-grouped structure if sections exist
    const hasSections = sections.length > 0;
    const sectionedItems = hasSections ? sections.map((sec: any) => ({
        ...sec,
        galleries: items.filter((g: any) => g.sectionId === sec.id),
    })).filter((sec: any) => sec.galleries.length > 0) : [];
    const unsectioned = hasSections ? items.filter((g: any) => !g.sectionId || !sections.find((s: any) => s.id === g.sectionId)) : items;
    res.render('gallery-listing', {
        title:       `Galleries${siteSuffix()}`,
        description: 'Curated photo galleries.',
        isAdmin:     !!(_req as any).session?.isAdmin,
        galleries:   items,
        hasSections,
        sectionedItems,
        unsectioned,
    });
});

router.get('/keyword/:segments(*)', (req: Request, res: Response) => {
    const segments = req.params.segments || '';
    const keyword  = segmentsToKeyword(segments);

    if (!keyword) return res.status(400).render('404', { title: '404' });

    const page    = parseInt((req.query.page as string) || '1', 10);
    const perPage = 60;
    const offset  = (page - 1) * perPage;

    const total  = countPhotosByKeyword(keyword);
    const rows   = getPhotosByKeyword(keyword, perPage, offset);

    if (rows.length === 0 && page === 1) {
        return res.status(404).render('404', { title: '404' });
    }

    const photos = rows.map((row: any) => ({
        url:          photoRowToUrl(row),
        driveFileId:  row.drive_file_id,
        caption:      row.caption || travelCaptionForRow(row) || '',
        title:        row.title   || '',
        filename:     row.file_name,
        folderPath:   row.folder_path,
        type:         mediaType(row.file_name),
        posterUrl:    (row.poster_drive_file_id && usingDrive())
            ? `/drive-proxy/${encodeURIComponent(row.poster_drive_file_id)}`
            : (driveUrlForLocalPath(row.poster_url) || null),
        printUrl:     row.print_url || null,
        gridRowSpan:  computeGridSpan(row.width || null, row.height || null),
    }));

    // Build breadcrumb from keyword path
    const kwParts = keyword.split('|');
    const breadcrumbs = kwParts.map((part, i) => ({
        label: part,
        href:  '/gallery/keyword/' + kwParts.slice(0, i + 1).join('/'),
        last:  i === kwParts.length - 1,
    }));

    const totalPages = Math.ceil(total / perPage);
    const view = (req.query.view as string) || 'lightbox';

    res.render('featured', {
        title:        `${kwParts[kwParts.length - 1]}${siteSuffix()}`,
        description:  `Photos tagged with ${keyword}`,
        keyword,
        keywordLabel: kwParts[kwParts.length - 1],
        breadcrumbs,
        showBreadcrumb: true,
        slideshowUrl:  (() => {
            const u = new URL(req.originalUrl, 'http://x');
            u.searchParams.set('view', 'slideshow');
            return u.pathname + u.search;
        })(),
        photos,
        slideshowJson: JSON.stringify(photos.map((p: any) => ({ url: p.url, caption: p.caption, title: p.title, type: p.type || 'photo' }))),
        slideTotal:   photos.length,
        total,
        page,
        totalPages,
        hasPrev:      page > 1,
        hasNext:      page < totalPages,
        prevPage:     page - 1,
        nextPage:     page + 1,
        isSlideshow:  view === 'slideshow',
        hasPhotos:    photos.length > 0,
    });
});

export default router;
