import { driveUrlForLocalPathAsync } from '../config/photoSource';
import { loadSiteConfig } from '../config/siteConfig';
import { Router, Request, Response } from 'express';
import path from 'path';

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.ogg']);
function isPhotoRow(r: any): boolean {
    const ext = path.extname((r.file_name || '') as string).toLowerCase();
    return !VIDEO_EXTS.has(ext);
}
import { getGalleries } from '../config/galleryData';
import { loadHomepage, loadGalleries } from '../config/galleryDataLocal';
function shuffleArray<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j]!, arr[i]!];
    }
    return arr;
}

function autoLink(text: string): string {
    return text.replace(/https?:\/\/[^\s<>"']+/g, (url) =>
        `<a href="${url}" target="_blank" rel="noopener" class="desc-link">${url}</a>`
    );
}

import { getPhotosByCriteria } from '../config/exifDb';
import { photoRowToUrl } from '../config/photoSource';

function siteSuffix(): string {
    return ' | ' + (loadSiteConfig().siteName || loadSiteConfig().siteName);
}

const router = Router();

const galleryDir = process.env.LOCAL_PHOTO_ROOT   || './sample-photos/galleries';

// Convert a DB row to a URL
function rowToUrl(row: any): string {
    return photoRowToUrl({ local_path: row.local_path, drive_file_id: row.drive_file_id || null });
}

router.get('/', async (_req: Request, res: Response) => {
    try {
        const hp       = loadHomepage();
        const galleries = loadGalleries();

        // Splash: send only first 3 for instant display; client fetches rest lazily
        const splashRows    = shuffleArray(getPhotosByCriteria(hp.splash, 1000).filter(isPhotoRow));
        const splashUrls    = splashRows.map(rowToUrl).filter(Boolean);
        const splashInitial = splashUrls.slice(0, 3);

        // Drift: send first 8 (one per floating card) for instant display; client fetches rest
        // Include width/height so the JS can match card proportions to photo proportions
        const driftRows    = shuffleArray(getPhotosByCriteria(hp.drift, 1000).filter(isPhotoRow));
        const driftPhotos  = driftRows
            .map((r: any) => ({ url: rowToUrl(r), w: r.width || 0, h: r.height || 0 }))
            .filter(p => p.url);
        const driftInitial = driftPhotos.slice(0, 25);

        // Featured panels: only galleries with isFeatured=true
        const featuredPanels = await Promise.all(galleries.filter(g => g.isFeatured).map(async (entry, i) => {
            const rows    = getPhotosByCriteria({ minRating: entry.minRating, keywords: entry.keywords }, 1000);
            const urls    = shuffleArray(rows.map(rowToUrl).filter(Boolean) as string[]);
            const cover   = urls[0] || null;
            // Build /featured query URL for click-through
            const params  = new URLSearchParams();
            if (entry.minRating > 0) params.set('minRating', String(entry.minRating));
            if (entry.keywords.length) params.set('keywords', entry.keywords.join(','));
            const href         = `/gallery${params.toString() ? '?' + params.toString() : ''}`;
            const slideshowHref = href + (href.includes('?') ? '&' : '?') + 'view=slideshow';
            const galleryHref   = href;
            // Audio URL
            const audioUrl = entry.audioFile
                ? await driveUrlForLocalPathAsync('/photos/galleries/' + entry.audioFile)
                : null;
            // Alternate sides: auto → even index = left, odd = right
            const side = entry.side === 'auto'
                ? (i % 2 === 0 ? 'left' : 'right')
                : entry.side;
            return {
                id:          entry.id,
                title:       entry.title,
                description: (entry.description || '').split(/\n\n+/).map((p: string) => `<p>${autoLink(p.replace(/\n/g, '<br>'))}</p>`).join('') || '',
                audioUrl,
                cover,
                photoUrlsJson: JSON.stringify(urls),
                photoCount:  urls.length,
                href,
                slideshowHref,
                galleryHref,
                side,
                hasPhotos:   urls.length > 0,
            };
        }));

        res.render('index', {
            title:           `${loadSiteConfig().siteName} | Photography`,
            description:     "Fine art and portrait photography by Dave.",
            splashUrlsJson:  JSON.stringify(splashInitial),
            splashAllJson:   JSON.stringify(splashUrls),
            driftUrlsJson:   JSON.stringify(driftInitial),
            driftAllJson:    JSON.stringify(driftPhotos),
            driftPreloadUrls: driftPhotos.slice(8, 25).map((p: any) => p.url),
            hasSplash:       splashUrls.length > 0,
            hasDrift:        driftPhotos.length > 0,
            featuredPanels,
            hasFeatured:     featuredPanels.length > 0,
            splashPage:      true,
        });
    } catch (err) {
        console.error('Homepage error:', err);
        res.render('index', {
            title: loadSiteConfig().siteName, description: '',
            splashUrlsJson: '[]', driftUrlsJson: '[]',
            hasSplash: false, hasDrift: false,
            featuredPanels: [], hasFeatured: false,
            splashPage: true,
        });
    }
});

router.get('/about', (_req: Request, res: Response) => {
    res.render('about', {
        title:       `About${siteSuffix()}`,
            aboutHtml:   loadSiteConfig().aboutHtml,
        description: "Learn about Dave and his passion for photography.",
    });
});

export default router;
