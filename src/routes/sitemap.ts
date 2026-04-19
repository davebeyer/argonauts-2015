import { Request, Response } from 'express';
import { getGalleries } from '../config/galleryData';

export default async function sitemap(_req: Request, res: Response): Promise<void> {
    const siteUrl   = process.env.SITE_URL || 'http://localhost:3000';
    const galleries = await getGalleries();

    const staticUrls = [
        { loc: siteUrl,              priority: '1.0' },
        { loc: siteUrl + '/library', priority: '0.9' },
        { loc: siteUrl + '/about',   priority: '0.7' },
        { loc: siteUrl + '/contact', priority: '0.7' },
    ];
    const galleryUrls = galleries.map((g) => ({
        loc:      siteUrl + '/library/' + g.slug,
        priority: '0.8',
    }));

    const allUrls = staticUrls.concat(galleryUrls);
    const blocks  = allUrls.map((u) =>
        '  <url>\n    <loc>' + u.loc + '</loc>\n    <changefreq>weekly</changefreq>\n    <priority>' + u.priority + '</priority>\n  </url>'
    ).join('\n');

    res.header('Content-Type', 'application/xml');
    res.send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + blocks + '\n</urlset>');
}
