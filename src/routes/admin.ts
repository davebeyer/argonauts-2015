import { Router, Request, Response } from 'express';
import { defaultFolderMode } from '../config/photoSource';
import multer from 'multer';
import path from 'path';
import fs from 'fs-extra';
import { requireAdmin } from '../middleware/auth';
import {
    getGalleries, getGalleryBySlug, getPhotosInFolder,
    updateGalleryMeta, reorderPhotos, loadData, slugify,
} from '../config/galleryData';
import { clearCuratedGalleryOrder, loadGalleries, loadHomepage, loadSections, saveCuratedGalleryCover, saveCuratedGalleryOrder, saveGalleries, saveHomepage, saveSections } from '../config/galleryDataLocal';
import { getAllKeywords, countPhotosByCriteria, getLibraryStats, applyPhotoOrder, getPhotosByCriteria, travelCaptionForRow } from '../config/exifDb';
import { photoRowToUrl } from '../config/photoSource';

function mediaType(fileName: string): 'photo' | 'video' {
    const ext = (fileName || '').split('.').pop()?.toLowerCase() || '';
    return ['mp4', 'mov', 'webm', 'ogg'].includes(ext) ? 'video' : 'photo';
}
import { getGalleryBySlugLocal, getPhotosInFolderLocal, getAllDescendantPhotosLocal } from '../config/galleryDataLocal';
import { logger } from '../config/logger';
import { loadSiteConfig, saveSiteConfig, copyrightNotice } from '../config/siteConfig';

function siteSuffix(): string {
    return ' | ' + (loadSiteConfig().siteName || "Dave's Gaze");
}

const router = Router();

// Build a flat list of up to two levels of folders under LOCAL_PHOTO_ROOT
// for the EXIF scan dropdown. Format: "" = full library, "Trips" = top-level,
// "Trips/Iceland" = second-level subfolder.
function getScanFolderChoices(): { value: string; label: string }[] {
    const root = process.env.LOCAL_PHOTO_ROOT || '';
    const choices: { value: string; label: string }[] = [
        { value: '', label: 'Full Library' },
    ];
    if (!root) return choices;
    try {
        const fs2   = require('fs-extra') as typeof import('fs-extra');
        const path2 = require('path')     as typeof import('path');
        const top   = fs2.readdirSync(root, { withFileTypes: true })
                        .filter((e: any) => e.isDirectory())
                        .sort((a: any, b: any) => a.name.localeCompare(b.name));
        for (const dir of top) {
            choices.push({ value: dir.name, label: dir.name });
            try {
                const sub = fs2.readdirSync(path2.join(root, dir.name), { withFileTypes: true })
                              .filter((e: any) => e.isDirectory())
                              .sort((a: any, b: any) => a.name.localeCompare(b.name));
                for (const child of sub) {
                    const rel = dir.name + '/' + child.name;
                    choices.push({ value: rel, label: '    ' + child.name });
                }
            } catch (_) {}
        }
    } catch (_) {}
    return choices;
}

const galleryDir: string = process.env.LOCAL_PHOTO_ROOT   || './sample-photos/galleries';

const AUDIO_EXTS = ['.mp3', '.ogg', '.wav', '.m4a', '.flac', '.aac'];

function audioFilter(_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback): void {
    const ext = path.extname(file.originalname).toLowerCase();
    if (AUDIO_EXTS.includes(ext)) cb(null, true);
    else cb(new Error('Only audio files are allowed'));
}

const uploadAudio = multer({
    storage: multer.diskStorage({
        destination: (req, _file, cb) => {
            // params.slug used by /galleries/:slug(*)/audio
            // params.galleryPath used by /:galleryPath(*)/audio
            const slug = req.params.slug || req.params.galleryPath || '';
            const g = getGalleryBySlugLocal(slug);
            if (g) return cb(null, g.folderPath);
            cb(null, path.resolve(galleryDir));
        },
        filename: (_req, file, cb) => {
            const ext = path.extname(file.originalname).toLowerCase();
            cb(null, 'slideshow-audio' + ext);
        },
    }),
    fileFilter: audioFilter,
    limits: { fileSize: 50 * 1024 * 1024 },
});

// ── Auth ──────────────────────────────────────────────────────────────────────
router.get('/login', (req: Request, res: Response) => {
    if ((req.session as any).isAdmin) return res.redirect('/admin');
    const returnTo = (req.query.returnTo as string) || '';
    res.render('admin/login', { title: `Admin Login${siteSuffix()}`, layout: 'admin', adminJs: true, returnTo });
});

router.post('/login', (req: Request, res: Response) => {
    const { username, password, returnTo } = req.body as Record<string, string>;
    if (username === (process.env.ADMIN_USERNAME || 'admin') &&
            password === (process.env.ADMIN_PASSWORD || 'changeme123')) {
        (req.session as any).isAdmin = true;
        // Explicitly save session before redirect so file store flushes to disk
        req.session.save((err) => {
            if (err) console.error('Session save error:', err);
            // Validate returnTo is a local path (prevent open redirect)
            const dest = returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/admin';
            res.redirect(dest);
        });
    } else {
        req.flash('error', 'Invalid credentials.');
        const qs = returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : '';
        res.redirect('/admin/login' + qs);
    }
});

router.get('/logout', (req: Request, res: Response) => {
    req.session.destroy(() => res.redirect('/'));
});

// ── Dashboard ─────────────────────────────────────────────────────────────────
router.get('/', requireAdmin, async (_req: Request, res: Response) => {
    const { getHomepagePhotosLocal, loadGalleries } = await import('../config/galleryDataLocal');
    const [homePhotos] = await Promise.all([
        Promise.resolve(getHomepagePhotosLocal()),
    ]);
    const curatedGalleries = loadGalleries();
    const stats = getLibraryStats();
    // Format lastScanned as relative time
    let lastScannedDisplay = 'Never';
    if (stats.lastScanned) {
        const scannedMs = new Date(stats.lastScanned).getTime();
        const diffMs    = Date.now() - scannedMs;
        const diffMins  = Math.floor(diffMs / 60000);
        const diffHours = Math.floor(diffMins / 60);
        const diffDays  = Math.floor(diffHours / 24);
        if (diffMins < 2)        lastScannedDisplay = 'Just now';
        else if (diffMins < 60)  lastScannedDisplay = `${diffMins} minutes ago`;
        else if (diffHours < 24) lastScannedDisplay = `${diffHours} hour${diffHours !== 1 ? 's' : ''} ago`;
        else if (diffDays < 7)   lastScannedDisplay = `${diffDays} day${diffDays !== 1 ? 's' : ''} ago`;
        else                     lastScannedDisplay = new Date(stats.lastScanned).toLocaleDateString();
    }
    res.render('admin/dashboard', {
        title:              `Admin Dashboard${siteSuffix()}`,
        layout:             'admin', adminJs: true,
        photos:             homePhotos,
        photoCount:         homePhotos.length,
        galleryCount:       curatedGalleries.length,
        dbPhotoCount:       stats.photoCount,
        dbVideoCount:       stats.videoCount,
        lastScannedDisplay,
    });
});

// ── Homepage config ───────────────────────────────────────────────────────────
router.get('/homepage', requireAdmin, (_req: Request, res: Response) => {
    const hp       = loadHomepage();
    const keywords = getAllKeywords();

    // Build rating options for select dropdowns
    const ratingOptions = [
        { value: 0, label: 'Any rating' },
        { value: 1, label: '★ or higher' },
        { value: 2, label: '★★ or higher' },
        { value: 3, label: '★★★ or higher' },
        { value: 4, label: '★★★★ or higher' },
        { value: 5, label: '★★★★★ only' },
    ].map(o => ({ ...o, selected: o.value === (hp.splash.minRating || 0) }));

    const galleries = loadGalleries();
    const featuredEntries = galleries.map(e => ({
        ...e,
        keywordsJson: JSON.stringify(e.keywords || []),
    }));

    res.render('admin/homepage', {
        title:            'Homepage Config | Admin',
        layout:           'admin',
        adminJs:          true,
        ratingOptions,
        splashMinRating:  hp.splash.minRating || 0,
        splashKeywordsJson: JSON.stringify(hp.splash.keywords || []),
        driftMinRating:   hp.drift.minRating || 0,
        driftKeywordsJson: JSON.stringify(hp.drift.keywords || []),
        featuredEntries,
        featuredCount:    featuredEntries.length,
        allKeywordsJson:  JSON.stringify(keywords),
    });
});

router.post('/homepage/splash', requireAdmin, (req: Request, res: Response) => {
    const hp = loadHomepage();
    const { minRating, keywords } = req.body as Record<string, string>;
    hp.splash = {
        minRating: parseInt(minRating) || 0,
        keywords:  keywords ? keywords.split(',').map(k => k.trim()).filter(Boolean) : [],
    };
    saveHomepage(hp);
    req.flash('success', 'Splash config saved.');
    res.redirect('/admin/homepage');
});

router.post('/homepage/drift', requireAdmin, (req: Request, res: Response) => {
    const hp = loadHomepage();
    const { minRating, keywords } = req.body as Record<string, string>;
    hp.drift = {
        minRating: parseInt(minRating) || 0,
        keywords:  keywords ? keywords.split(',').map(k => k.trim()).filter(Boolean) : [],
    };
    saveHomepage(hp);
    req.flash('success', 'Drift config saved.');
    res.redirect('/admin/homepage');
});

router.post('/homepage/featured', requireAdmin, (req: Request, res: Response) => {
    const { entries, sections: rawSections } = req.body as { entries: any[]; sections?: any[] };
    // Save sections if provided
    if (Array.isArray(rawSections)) {
        const ts = Date.now();
        saveSections(rawSections
            .map((s: any, i: number) => ({
                id:          (s.id && !/^new-/.test(s.id)) ? s.id : `sec-${ts}-${i}`,
                title:       (s.title || '').trim(),
                description: (s.description || '').trim() || undefined,
            }))
            .filter((s: any) => s.title)
        );
    }
    // Preserve existing photoOrder arrays when saving
    const existingGalleries = loadGalleries();
    const existingById = new Map(existingGalleries.map((g: any) => [g.id, g]));
    // Collect ids being saved so we can detect collisions
    const usedIds = new Set<string>();
    const makeStableId = () => {
        let n = Date.now();
        while (usedIds.has('gal-' + n)) n++;
        return 'gal-' + n;
    };
    const galleries = (entries || []).map((e: any, i: number) => {
        const existing = existingById.get(e.id);
        // Replace any temporary new-N id with a stable unique one
        const rawId = e.id || '';
        const needsStableId = !rawId || /^new-\d+$/.test(rawId) || usedIds.has(rawId);
        const id = needsStableId ? makeStableId() : rawId;
        usedIds.add(id);
        // If only id+sectionId passed (from manage-galleries compact save), merge with existing
        const isOrderOnly = existing && Object.keys(e).every(k => ['id','sectionId'].includes(k));
        if (isOrderOnly && existing) {
            return { ...existing, id, sectionId: e.sectionId || undefined };
        }
        return {
            id,
            title:       e.title || existing?.title || '',
            description: e.description ?? existing?.description ?? '',
            audioFile:   e.audioFile ?? existing?.audioFile ?? '',
            minRating:   e.minRating != null ? parseInt(e.minRating) || 0 : (existing?.minRating || 0),
            keywords:    Array.isArray(e.keywords) ? e.keywords : (existing?.keywords || []),
            side:        (['left', 'right', 'auto'].includes(e.side) ? e.side : (existing?.side || 'auto')),
            isFeatured:  e.isFeatured !== undefined ? (e.isFeatured === true || e.isFeatured === 'true') : (existing?.isFeatured || false),
            defaultOrder: (['date', 'filename', 'random'].includes(e.defaultOrder) ? e.defaultOrder : (existing?.defaultOrder || 'date')) as 'date' | 'filename' | 'random',
            sectionId:   e.sectionId || undefined,
            ...(existing?.photoOrder ? { photoOrder: existing.photoOrder } : {}),
            ...(existing?.coverPhoto  ? { coverPhoto: existing.coverPhoto  } : {}),
        };
    });
    // Safety guard: never save fewer galleries than we started with
    if (galleries.length === 0 && existingGalleries.length > 0) {
        return res.status(400).json({ error: 'Refusing to save empty gallery list.' });
    }
    saveGalleries(galleries);
    res.json({ ok: true });
});

// ── Galleries ─────────────────────────────────────────────────────────────────
router.post('/galleries/:slug(*)/settings', requireAdmin, (req: Request, res: Response) => {
    const { slug } = req.params;
    const { title, description, password, visible, removeAudio, folderMode } = req.body as Record<string, string>;
    const updates: any = {
        title:          title || undefined,
        description:    description || '',
        password:       password || null,
        visible:        visible === 'on',
        folderMode:  ((['exports-only', 'exports-prefer', 'both'].includes(folderMode) ? folderMode : defaultFolderMode())),
    };
    if (removeAudio === 'on') {
        const data2     = loadData();
        const audioFile = (data2.library[slug] as any)?.slideshowAudio as string | null;
        if (audioFile) {
            const g = getGalleryBySlugLocal(slug);
            if (g) {
                const fp = path.join(g.folderPath, audioFile);
                if (fs.existsSync(fp)) fs.removeSync(fp);
            }
        }
        updates.slideshowAudio = null;
    }
    updateGalleryMeta(slug, updates);
    req.flash('success', 'Gallery settings saved.');
    res.redirect('/admin/library/' + slug);
});

router.post('/galleries/:slug(*)/audio', requireAdmin, uploadAudio.single('audio'), (req: Request, res: Response) => {
    const { slug } = req.params;
    const file = req.file as Express.Multer.File | undefined;
    if (file) {
        updateGalleryMeta(slug, { slideshowAudio: file.filename } as any);
        req.flash('success', 'Slideshow audio saved.');
    } else {
        req.flash('error', 'No audio file received.');
    }
    res.redirect('/admin/library/' + slug);
});

router.post('/galleries/:slug(*)/cover', requireAdmin, (req: Request, res: Response) => {
    const { slug }     = req.params;
    const { filename } = req.body as Record<string, string>;
    updateGalleryMeta(slug, { coverPhoto: filename || null } as any);
    req.flash('success', filename ? 'Cover photo set.' : 'Cover photo cleared.');
    res.redirect('/admin/library/' + slug);
});

// Gallery manage page (also reachable via /admin/:galleryPath(*))
router.get('/galleries/:slug(*)', requireAdmin, async (req: Request, res: Response) => {
    const { slug }     = req.params;
    const galleries    = await getGalleries();
    const gallery      = galleries.find((g) => g.slug === slug)
                      || await getGalleryBySlug(slug)
                      || { slug, urlPath: slug, folderPath: '', title: slug, description: '', password: null, visible: true, coverPhoto: null, photoCount: 0, subGalleries: [] };
    const galleryMeta  = loadData().library[slug] || {};
    const galleryObj   = getGalleryBySlugLocal(slug);
    const _childDisplay = (galleryMeta as any).childDisplay || 'grouped';
    const _folderMode   = ((galleryMeta as any).folderMode  || defaultFolderMode()) as 'exports-only' | 'exports-prefer' | 'both';
    const photos = galleryObj
        ? (_childDisplay === 'flat'
            ? getAllDescendantPhotosLocal(galleryObj.folderPath, slug, undefined, _folderMode, true)
            : getPhotosInFolderLocal(galleryObj.folderPath, slug, undefined, _folderMode, true))
        : [];

    res.render('admin/gallery-edit', {
        title:              "Cover & Order | Admin",
        layout:             'admin', adminJs: true,
        gallery,
        photos,
        slug,
        slideshowAudio:     (galleryMeta as any).slideshowAudio     || null,
        coverPhoto: (galleryMeta as any).coverPhoto || null,
        folderMode:      (galleryMeta as any).folderMode          || defaultFolderMode(),
        childDisplay:    (galleryMeta as any).childDisplay         || 'grouped',
    });
});

router.post('/galleries/:slug(*)/reorder', requireAdmin, (req: Request, res: Response) => {
    reorderPhotos(req.params.slug, req.body.order as string[]);
    res.json({ ok: true });
});

// ── EXIF scan ─────────────────────────────────────────────────────────────────
router.get('/exif', requireAdmin, (_req: Request, res: Response) => {
    let keywords: any[] = [];
    let ratings: any[] = [];
    let totalPhotos = 0;
    try {
        const { getAllKeywords, getDb } = require('../config/exifDb');
        const { logger: lg } = require('../config/logger');
        keywords    = getAllKeywords();
        const db    = getDb();
        const row   = db.prepare('SELECT COUNT(*) as n FROM photos').get() as any;
        totalPhotos = row?.n ?? 0;
        // Build ratings summary — simple query without CAST to avoid SQLite quirks
        const ratingRows = db.prepare(
            `SELECT rating, COUNT(*) as n FROM photos
             WHERE rating >= 1 AND rating <= 5
             GROUP BY rating ORDER BY rating DESC`
        ).all() as any[];
        lg.debug(`Ratings query returned ${ratingRows.length} rows: ${JSON.stringify(ratingRows)}`);
        ratings = ratingRows.map((r: any) => {
            const n = Number(r.rating);
            return {
                rating: n,
                count:  r.n,
                stars:  '★'.repeat(n) + '☆'.repeat(5 - n),
            };
        });
    } catch (err: any) {
        const { logger: lg } = require('../config/logger');
        lg.error('Admin exif page error: ' + err.message);
    }
    res.render('admin/exif', {
        title:         'EXIF Database | Admin',
        layout:        'admin',
        adminJs:       true,
        keywords,
        ratings,
        totalPhotos,
        folderChoices: getScanFolderChoices(),
        localRoot:     process.env.LOCAL_PHOTO_ROOT || '(LOCAL_PHOTO_ROOT not set)',
        driveMode:     (process.env.PHOTO_SOURCE || '').toLowerCase() === 'drive',
    });
});

router.post('/exif/scan', requireAdmin, (req: Request, res: Response) => {
    const { usingDrive } = require('../config/photoSource');
    if (usingDrive()) {
        req.flash('error', 'EXIF scanning is not available in Drive mode. Run the scan in local mode on a machine with access to LOCAL_PHOTO_ROOT, then copy data/exif.db to this server.');
        return res.redirect('/admin/exif');
    }
    const { folder } = req.body as Record<string, string>;
    const { spawn }  = require('child_process') as typeof import('child_process');
    const args       = ['dist/scripts/scanExif.js'];
    if (folder) args.push('--folder', folder);
    const child = spawn('node', args, {
        detached: false,
        stdio:    ['ignore', 'ignore', 'ignore'],
        cwd:      require('path').join(__dirname, '../..'),
    });
    child.on('close', (code: number | null) => {
        const msg = `EXIF scan completed${folder ? ' for "' + folder + '"' : ' (full library)'} — exit code: ${code ?? 0}`;
        logger.info(msg);
        process.stdout.write('\n✓ ' + msg + '\n\n');
    });
    child.unref();
    logger.info(`EXIF scan triggered via Admin UI — folder: ${folder || '(full library)'}`);
    req.flash('success', `EXIF scan started${folder ? ' for "' + folder + '"' : ' (full library)'}. Progress is written to data/davesgaze.log.`);
    res.redirect('/admin/exif');
});

// GET /admin/galleries
router.get('/galleries', requireAdmin, (_req: Request, res: Response) => {
    const galleries = loadGalleries();
    const sections  = loadSections();
    const { getAllKeywords } = require('../config/exifDb');
    const keywords = getAllKeywords();
    const featuredEntries = galleries.map((e: any) => ({
        ...e,
        keywordsJson: JSON.stringify(e.keywords || []),
    }));
    res.render('admin/gallery-manage', {
        title:           'Manage Galleries | Admin',
        layout:          'admin',
        adminJs:         true,
        featuredEntries,
        featuredCount:   featuredEntries.length,
        sectionsJson:    JSON.stringify(sections),
        galleriesJson:   JSON.stringify(galleries),
        allKeywordsJson: JSON.stringify(keywords),
    });
});


// GET /admin/gallery/:id — full manage page for a curated gallery
router.get('/gallery/:id', requireAdmin, (req: Request, res: Response) => {
    const id = req.params.id;
    // Redirect old order route for compatibility
    if (id === 'order') {
        const qid = (req.query.id as string) || '';
        return res.redirect('/admin/gallery/' + qid);
    }
    const galleries = loadGalleries();
    const g = galleries.find((x: any) => x.id === id);
    if (!g) return res.status(404).render('404', { title: '404' });

    const allRows  = applyPhotoOrder(
        getPhotosByCriteria({ minRating: g.minRating, keywords: g.keywords }, 1000),
        g.photoOrder || [],
        g.defaultOrder
    );
    const photoOrder = new Set(g.photoOrder || []);

    const pinned = allRows
        .filter((r: any) => photoOrder.has(r.local_path))
        .map((r: any) => ({
            url:       photoRowToUrl(r),
            localPath: r.local_path,
            filename:  r.file_name,
            title:     r.title || '',
            caption:   r.caption || travelCaptionForRow(r) || '',
            type:      mediaType(r.file_name),
            posterUrl: r.poster_url || null,
        }));

    const dateOrdered = allRows
        .filter((r: any) => !photoOrder.has(r.local_path))
        .map((r: any) => ({
            url:       photoRowToUrl(r),
            localPath: r.local_path,
            filename:  r.file_name,
            title:     r.title || '',
            caption:   r.caption || travelCaptionForRow(r) || '',
            type:      mediaType(r.file_name),
            posterUrl: r.poster_url || null,
        }));

    // Pass stored coverPhoto directly — it was valid when set
    const coverPhotoValid = !!g.coverPhoto;
    const sections  = loadSections();
    const { getAllKeywords } = require('../config/exifDb');
    const keywords  = getAllKeywords();
    res.render('admin/gallery-edit-curated', {
        title:        `Manage: ${g.title} | Admin`,
        layout:       'admin',
        adminJs:      true,
        gallery:      g,
        pinned,
        dateOrdered,
        total:        allRows.length,
        defaultOrder: g.defaultOrder || 'date',
        coverPhoto:   coverPhotoValid ? g.coverPhoto : null,
        sections,
        allKeywordsJson: JSON.stringify(keywords),
        keywordsJson:    JSON.stringify(g.keywords || []),
    });
});

// POST /admin/gallery/order — save photo order
router.post('/gallery/order', requireAdmin, (req: Request, res: Response) => {
    const { id, photoOrder } = req.body as { id: string; photoOrder: string[] };
    saveCuratedGalleryOrder(id, Array.isArray(photoOrder) ? photoOrder : []);
    res.json({ ok: true });
});

// POST /gallery/order/clear
router.post('/gallery/order/clear', requireAdmin, (req: Request, res: Response) => {
    const { id } = req.body as { id: string };
    clearCuratedGalleryOrder(id);
    res.json({ ok: true });
});

// POST /admin/gallery/:id/settings — save title, description, criteria, etc.
router.post('/gallery/:id/settings', requireAdmin, (req: Request, res: Response) => {
    const { id }    = req.params;
    const galleries = loadGalleries();
    const existing  = galleries.find((g: any) => g.id === id);
    if (!existing) return res.status(404).json({ error: 'Not found' });
    const b = req.body as Record<string, string>;
    const updates: Record<string, any> = {
        title:        b.title || '',
        description:  b.description || '',
        audioFile:    b.audioFile || '',
        minRating:    parseInt(b.minRating) || 0,
        keywords:     b.keywords ? b.keywords.split(',').map((k: string) => k.trim()).filter(Boolean) : [],
        side:         (['left','right','auto'].includes(b.side) ? b.side : 'auto'),
        isFeatured:   b.isFeatured === 'on',
        defaultOrder: (['date','filename','random'].includes(b.defaultOrder) ? b.defaultOrder : 'date') as any,
        sectionId:    b.sectionId || undefined,
    };
    Object.assign(existing, updates);
    saveGalleries(galleries);
    req.flash('success', 'Gallery settings saved.');
    res.redirect('/admin/gallery/' + id);
});

// POST /admin/gallery/:id/cover — set or clear cover photo
router.post('/gallery/:id/cover', requireAdmin, (req: Request, res: Response) => {
    const { id }        = req.params;
    const localPath     = (req.body as any).localPath as string | undefined;
    saveCuratedGalleryCover(id, localPath || null);
    // Support both JSON (from JS fetch) and form POST
    if (req.headers['content-type']?.includes('application/json')) {
        return res.json({ ok: true });
    }
    req.flash('success', localPath ? 'Cover photo set.' : 'Cover photo cleared.');
    res.redirect('/admin/gallery/' + id);
});;


// ── Site settings ─────────────────────────────────────────────────────────────
router.get('/site', requireAdmin, (_req: Request, res: Response) => {
    const siteConfig = loadSiteConfig();
    res.render('admin/site', {
        title:            'Site Settings | Admin',
        layout:           'admin',
        adminJs:          false,
        siteConfig,
        copyright:        copyrightNotice(siteConfig),
        quillInitialJson: JSON.stringify(siteConfig.aboutHtml || ''),
    });
});

router.post('/site', requireAdmin, (req: Request, res: Response) => {
    const b = req.body as Record<string, string>;
    saveSiteConfig({
        siteName:           b.siteName?.trim()           || undefined,
        copyrightName:      b.copyrightName?.trim()      || undefined,
        copyrightStartYear: b.copyrightStartYear ? parseInt(b.copyrightStartYear) : undefined,
        logoUrl:            b.logoUrl?.trim()            || null,
        faviconUrl:         b.faviconUrl?.trim()        || null,
        showSiteName:       b.showSiteName === 'on',
    });
    req.flash('success', 'Site identity saved.');
    res.redirect('/admin/site');
});

router.post('/site/about', requireAdmin, (req: Request, res: Response) => {
    const { aboutHtml } = req.body as Record<string, string>;
    saveSiteConfig({ aboutHtml: aboutHtml || '' });
    req.flash('success', 'About page saved.');
    res.redirect('/admin/site');
});

export default router;
