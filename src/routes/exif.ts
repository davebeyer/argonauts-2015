/**
 * EXIF API — looks up pre-scanned metadata from SQLite (exif.db).
 * GET /api/exif?url=/photos/galleries/Trips/Iceland/img001.jpg
 *     /api/exif?url=/drive-proxy/1abc...xyz   (Drive proxy URL)
 */
import { Router, Request, Response } from 'express';
import { requireAdmin } from '../middleware/auth';
import { logger } from '../config/logger';
import { getPhotoExif, getPhotoExifByDriveId, getPhotoExifByLocalPath } from '../config/exifDb';
import { urlToLocalPath, urlToDriveId } from '../config/photoSource';

const router = Router();

router.get('/', (req: Request, res: Response) => {
    const isAdmin = !!(req.session as any).isAdmin;
    const photoUrl = decodeURIComponent((req.query.url as string) || '');
    if (!photoUrl) return res.status(400).json({ error: 'Missing url parameter' });

    // Drive proxy URL — look up by drive_file_id
    const driveId = urlToDriveId(photoUrl);
    if (driveId) {
        const data = getPhotoExifByDriveId(driveId, isAdmin);
        return res.json(data || { Rating: '☆☆☆☆☆ (unrated)', Keywords: 'None' });
    }

    // Local static URL — look up by local_path
    const rawLocalPath = urlToLocalPath(photoUrl);
    if (!rawLocalPath) return res.status(400).json({ error: 'Invalid photo URL' });

    // Use the full path as-is — scanner stores _web photos under their full path
    const localPath = rawLocalPath;

    logger.debug(`EXIF lookup: url=${photoUrl} rawPath=${rawLocalPath} lookupPath=${localPath}`);

    const data = getPhotoExifByLocalPath(localPath, isAdmin);

    if (!data) {
        logger.debug(`EXIF not found in DB for: ${localPath}`);
    } else {
        logger.debug(`EXIF found for: ${localPath}`);
    }

    res.json(data || { Rating: '☆☆☆☆☆ (unrated)', Keywords: 'None' });
});

// Debug endpoint — admin only, shows sample DB paths to verify scan
// GET /api/exif/debug?prefix=Trips/Iceland
router.get('/debug', requireAdmin, (req: Request, res: Response) => {
    try {
        const { getDb } = require('../config/exifDb');
        const prefix = (req.query.prefix as string) || '';
        const rows = getDb().prepare(
            `SELECT p.local_path, p.file_name, p.title, p.caption, p.rating,
                    GROUP_CONCAT(pk.keyword, ', ') as keywords
             FROM photos p
             LEFT JOIN photo_keywords pk ON pk.local_path = p.local_path AND pk.is_leaf = 1
             WHERE p.local_path LIKE ?
             GROUP BY p.local_path
             ORDER BY p.local_path LIMIT 20`
        ).all(prefix + '%') as any[];
        const total = (getDb().prepare('SELECT COUNT(*) as n FROM photos').get() as any).n;
        res.json({ total, prefix, sample: rows });
    } catch (err: any) {
        res.status(500).json({ error: err.message });
    }
});

// GET /api/exif/criteria?minRating=3&keywords=Travel
// Diagnostic: test criteria query and show raw keyword table state
router.get('/criteria', requireAdmin, (req: Request, res: Response) => {
    try {
        const { getDb } = require('../config/exifDb');
        const minRating = parseInt((req.query.minRating as string) || '0', 10) || 0;
        const kwParam   = (req.query.keywords as string) || '';
        const keywords  = kwParam ? kwParam.split(',').map((k: string) => k.trim()).filter(Boolean) : [];
        const db = getDb();

        // 1. How many photos have rating >= minRating?
        const ratingCount = (db.prepare(`SELECT COUNT(*) as n FROM photos WHERE rating >= ?`).get(minRating) as any).n;

        // 2. How many photo_keywords rows match Travel?
        const kwCount = keywords.length ? (db.prepare(
            `SELECT COUNT(*) as n FROM photo_keywords WHERE ${keywords.map(() => `(keyword = ? OR keyword LIKE ? || '|%')`).join(' OR ')}`
        ).get(...keywords.flatMap((k: string) => [k, k])) as any).n : 'n/a';

        // 3. Sample photo_keywords rows for Travel
        const kwSample = keywords.length ? db.prepare(
            `SELECT pk.local_path, pk.keyword, pk.is_leaf, p.rating
             FROM photo_keywords pk
             JOIN photos p ON p.local_path = pk.local_path
             WHERE ${keywords.map(() => `(pk.keyword = ? OR pk.keyword LIKE ? || '|%')`).join(' OR ')}
             LIMIT 10`
        ).all(...keywords.flatMap((k: string) => [k, k])) : [];

        // 4. Combined query (same as getPhotosByCriteria)
        let combined: any[] = [];
        if (keywords.length && minRating > 0) {
            combined = db.prepare(`
                SELECT DISTINCT p.local_path, p.file_name, p.rating
                FROM photos p
                JOIN photo_keywords pk ON pk.local_path = p.local_path
                WHERE p.rating >= ?
                  AND (${keywords.map(() => `(pk.keyword = ? OR pk.keyword LIKE ? || '|%')`).join(' OR ')})
                LIMIT 10
            `).all(minRating, ...keywords.flatMap((k: string) => [k, k])) as any[];
        }

        // 5. Direct check: does the video appear in photo_keywords?
        const videoCheck = db.prepare(`
            SELECT p.local_path, p.rating, pk.keyword
            FROM photos p
            JOIN photo_keywords pk ON pk.local_path = p.local_path
            WHERE p.file_name LIKE '%.mp4' OR p.file_name LIKE '%.MP4'
            LIMIT 10
        `).all();

        // 6. Check the specific combined query with LIKE hardcoded
        const hardcoded = db.prepare(`
            SELECT DISTINCT p.local_path, p.file_name, p.rating
            FROM photos p
            JOIN photo_keywords pk ON pk.local_path = p.local_path
            WHERE p.rating >= 3
              AND (pk.keyword = 'Travel' OR pk.keyword LIKE 'Travel|%')
            LIMIT 10
        `).all();

        res.json({ minRating, keywords, ratingCount, kwCount, kwSample, combined, combinedCount: combined.length, videoCheck, hardcoded, hardcodedCount: hardcoded.length });
    } catch (err: any) {
        res.status(500).json({ error: err.message });
    }
});

export default router;

// GET /api/exif/gallery-debug?slug=2026/2026-02-01-paris
// Diagnostic: show cover photo resolution for a gallery slug
router.get('/gallery-debug', requireAdmin, (req: Request, res: Response) => {
    try {
        const { getGalleryBySlugLocal } = require('../config/galleryDataLocal');
        const slug = (req.query.slug as string) || '';
        const g = getGalleryBySlugLocal(slug);
        if (!g) return res.json({ error: 'not found', slug });

        // Run findCover inline to test logic independent of compiled galleryDataLocal
        const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.ogg']);
        const path2 = require('path');
        const isPhoto = (u: string | null) => !!u && !VIDEO_EXTS.has(path2.extname(u).toLowerCase());
        const findCover = (galleries: any[]): string | null => {
            for (const s of galleries) {
                if (isPhoto(s.coverPhoto)) return s.coverPhoto;
                const deep = findCover(s.subGalleries || []);
                if (deep) return deep;
            }
            return null;
        };
        const computedCover = isPhoto(g.coverPhoto) ? g.coverPhoto : findCover(g.subGalleries || []);

        res.json({
            version: 'v147-coverFilename',
            slug: g.slug,
            coverPhoto: g.coverPhoto ?? '(not set)',
            computedCover,
            photoCount: g.photoCount,
            subGalleries: (g.subGalleries || []).map((s: any) => ({
                slug: s.slug,
                coverPhoto: s.coverPhoto,
                isPhoto: isPhoto(s.coverPhoto),
                photoCount: s.photoCount,
            })),
        });
    } catch (err: any) {
        res.status(500).json({ error: err.message });
    }
});
