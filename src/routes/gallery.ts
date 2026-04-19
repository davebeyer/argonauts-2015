import { loadSiteConfig } from '../config/siteConfig';
import { Router, Request, Response } from 'express';
import { getGalleries, getGalleryBySlug, getPhotosInFolder, getPhotosForDisplay, loadData } from '../config/galleryData';
import { updateGalleryMeta } from '../config/galleryDataLocal';
import path from 'path';
import { driveUrlForLocalPath, driveUrlForLocalPathAsync } from '../config/photoSource';

function siteSuffix(): string {
    return ' | ' + (loadSiteConfig().siteName || "Dave's Gaze");
}

// ── Password helper ───────────────────────────────────────────────────────────
// Finds the nearest ancestor (or self) that has a password set,
// and checks whether the session has unlocked it.
// Returns null if no protection applies, or the blocking slug if locked.
function findPasswordBlock(
    slugPath: string,
    library:  Record<string, any>,
    session:  Record<string, any>,
): { blockingSlug: string; password: string } | null {
    if (session.isAdmin) return null;
    // Build candidate slugs from most-specific to root: ['a/b/c', 'a/b', 'a', '_root']
    const parts = slugPath ? slugPath.split('/').filter(Boolean) : [];
    const candidates: string[] = [];
    for (let i = parts.length; i > 0; i--) {
        candidates.push(parts.slice(0, i).join('/'));
    }
    candidates.push('_root');

    for (const candidate of candidates) {
        const meta = library[candidate];
        if (meta?.password) {
            // This ancestor has a password — check if session has unlocked it
            const sessionKey = 'gallery_access_' + candidate;
            if (session[sessionKey]) return null; // already unlocked
            return { blockingSlug: candidate, password: meta.password };
        }
    }
    return null; // no password protection applies
}


const router = Router();

// Gallery listing page
router.get('/', async (req: Request, res: Response) => {
    try {
        // Check password protection (root folder uses '_root' slug)
        const rootData  = loadData();
        const rootBlock = findPasswordBlock('_root', rootData.library, req.session as any);
        if (rootBlock) {
            return res.render('gallery-password', {
                title:        `Library${siteSuffix()}`,
                description:  '',
                galleryTitle: 'Library',
                slug:         rootBlock.blockingSlug,
                returnTo:     '/library',
                error:        null,
            });
        }
        const galleries = (await getGalleries()).filter(g => g.photoCount > 0);
        res.render('galleries', {
            title:       `Galleries${siteSuffix()}`,
            description: "Browse photography galleries by Dave.",
            galleries,
            isAdmin:     !!(req.session as any).isAdmin,
        });
    } catch (err) {
        console.error('getGalleries error:', err);
        res.render('galleries', { title: `Galleries${siteSuffix()}`, description: '', galleries: [] });
    }
});

// Password unlock
router.post('/:slug(*)/unlock', async (req: Request, res: Response) => {
    const slugPath = req.params.slug;
    const { password, returnTo } = req.body as Record<string, string>;
    const data = loadData();
    const meta = data.library[slugPath] || {};

    if (meta.password && meta.password === password) {
        (req.session as any)['gallery_access_' + slugPath] = true;
        req.session.save((err) => {
            if (err) console.error('Session save error:', err);
            // Redirect to the page originally requested, not just the blocking folder
            const dest = returnTo && returnTo.startsWith('/library') ? returnTo : '/library/' + slugPath;
            res.redirect(slugPath === '_root' ? (returnTo || '/library') : dest);
        });
    } else {
        const gallery = await getGalleryBySlug(slugPath);
        res.render('gallery-password', {
            title:        `${(gallery?.title) || slugPath}${siteSuffix()}`,
            description:  '',
            galleryTitle: gallery?.title || slugPath,
            slug:         slugPath,
            returnTo:     returnTo || '',
            error:        'Incorrect password.',
        });
    }
});

// Any-depth gallery view
router.get('/:slug(*)', async (req: Request, res: Response) => {
    const slugPath = req.params.slug;
    try {
        const gallery = await getGalleryBySlug(slugPath);
        if (!gallery) return res.status(404).render('404', { title: '404' });

        const data       = loadData();
        const block = findPasswordBlock(slugPath, data.library, req.session as any);
        if (block) {
            return res.render('gallery-password', {
                title:        `${gallery.title}${siteSuffix()}`,
                description:  gallery.description || '',
                galleryTitle: gallery.title,
                slug:         block.blockingSlug,
                returnTo:     '/library/' + slugPath,
                error:        null,
            });
        }
        const meta = data.library[slugPath] || {};

        const isAdmin      = !!(req.session as any).isAdmin;
        const childDisplay = (gallery.childDisplay || 'grouped') as 'grouped' | 'flat';
        const isFlat       = childDisplay === 'flat';
        const photos       = await getPhotosForDisplay(gallery);
        const view   = (req.query.view as string) || 'lightbox';

        // Audio URL — always local (audio files are uploaded to local disk)
        let slideshowAudioUrl: string | null = null;
        if (gallery.slideshowAudio) {
            // slideshowAudio is relative to LOCAL_PHOTO_ROOT (the galleries root)
            slideshowAudioUrl = await driveUrlForLocalPathAsync('/photos/galleries/' + gallery.slideshowAudio);
        }

        const slugSegments = slugPath.split('/');
        const breadcrumbs  = slugSegments.map((seg, i) => ({
            title: seg,
            slug:  slugSegments.slice(0, i + 1).join('/'),
            last:  i === slugSegments.length - 1,
        }));

        // In flat mode, suppress sub-gallery cards
        const displaySubGalleries = isFlat ? [] : gallery.subGalleries.filter(g => g.photoCount > 0);
        // hasChildFolders is true even in flat mode (so toggle is still visible)
        const hasChildFolders = gallery.subGalleries.length > 0;

        res.render('gallery', {
            title:           `${gallery.title}${siteSuffix()}`,
            description:     gallery.description || 'Photo gallery: ' + gallery.title,
            gallery,
            subGalleries:    displaySubGalleries,
            hasSubGalleries: displaySubGalleries.length > 0,
            hasPhotos:       photos.length > 0,
            hasBoth:         displaySubGalleries.length > 0 && photos.length > 0,
            photos,
            slideshowJson:   JSON.stringify(photos.map((p) => ({ url: p.url, caption: p.caption, title: p.title, type: p.type || 'photo' }))),
            slideshowAudioUrl,
            view,
            slug:            slugPath,
            isSlideshow:     view === 'slideshow',
            slideTotal:      photos.length,
            breadcrumbs,
            isAdmin,
            childDisplay,
            isFlat,
            hasChildFolders,
        });
    } catch (err) {
        console.error('Gallery route error:', err);
        res.status(500).render('404', { title: 'Error' });
    }
});

// Toggle childDisplay between grouped and flat (admin only, reloads page)
router.post('/:slug(*)/child-display', async (req: Request, res: Response) => {
    if (!(req.session as any).isAdmin) return res.status(403).end();
    const slugPath     = req.params.slug;
    const { childDisplay } = req.body as Record<string, string>;
    const newValue = (['grouped', 'flat'].includes(childDisplay) ? childDisplay : 'grouped') as 'grouped' | 'flat';
    updateGalleryMeta(slugPath, { childDisplay: newValue } as any);
    res.redirect('/library/' + slugPath);
});

export default router;
