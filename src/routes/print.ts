import { loadSiteConfig } from '../config/siteConfig';
import { Router, Request, Response } from 'express';
import { urlToLocalPath, usingDrive } from '../config/photoSource';
import { getDb }                     from '../config/exifDb';

function siteSuffix(): string {
    return ' | ' + (loadSiteConfig().siteName || "Dave's Gaze");
}

const router = Router();

router.get('/', (req: Request, res: Response) => {
    const photoUrl = decodeURIComponent((req.query.url as string) || '');
    if (!photoUrl) return res.redirect('/');

    // Look up DB row by local_path to get title, caption, dimensions, print_url
    let photo: any = { url: photoUrl, title: '', caption: '', dimensions: '', printUrl: null };
    try {
        const localPath = urlToLocalPath(photoUrl);
        if (localPath) {
            const row = getDb().prepare('SELECT * FROM photos WHERE local_path = ?').get(localPath) as any;
            if (row) {
                // In Drive mode, use drive proxy URL for print if available
                let printUrl = row.print_url || null;
                if (usingDrive() && row.print_drive_file_id) {
                    printUrl = `/drive-proxy/${encodeURIComponent(row.print_drive_file_id)}`;
                }
                photo = {
                    url:        photoUrl,
                    title:      row.title   || '',
                    caption:    row.caption || '',
                    dimensions: (row.width && row.height) ? `${row.width} × ${row.height} px` : '',
                    printUrl,
                };
            }
        }
    } catch (_) {}

    res.render('print', {
        title:       `Order Print${siteSuffix()}`,
        description: 'Order a fine art print.',
        photo,
    });
});

export default router;
