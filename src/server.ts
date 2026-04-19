import 'dotenv/config';
import express from 'express';
import { engine } from 'express-handlebars';
import session    from 'express-session';
import FileStore  from 'session-file-store';
import flash from 'connect-flash';
import path from 'path';

import { logger }    from './config/logger';
import { loadSiteConfig, copyrightNotice } from './config/siteConfig';
import mainRouter    from './routes/main';
import galleryRouter from './routes/gallery';
import adminRouter   from './routes/admin';
import contactRouter from './routes/contact';
import sitemap       from './routes/sitemap';
import exifRouter    from './routes/exif';
import featuredRouter from './routes/featured';
import manageRouter   from './routes/manage';
import driveProxyRouter from './routes/driveProxy';
import printRouter    from './routes/print';

function siteSuffix(): string {
    return ' | ' + (loadSiteConfig().siteName || "Dave's Gaze");
}

const app  = express();
const PORT = process.env.PORT || 3000;

// ── Handlebars ───────────────────────────────────────────────────────────────
app.engine('hbs', engine({
    extname:        '.hbs',
    defaultLayout:  'main',
    layoutsDir:     path.join(__dirname, '../views/layouts'),
    partialsDir:    path.join(__dirname, '../views/partials'),
    helpers: {
        // Equality check: {{#if (eq a b)}}
        eq: (a: unknown, b: unknown) => a === b,

        // Ternary: {{ternary condition trueVal falseVal}}
        ternary: (condition: unknown, a: string, b: string) => condition ? a : b,

        // Modulo: {{#if (isEven @index)}}
        isEven: (n: number) => n % 2 === 0,

        // Increment: {{inc @index}} for 1-based slide counters
        inc: (n: number) => n + 1,

        // JSON stringify for passing data to client JS
        json: (obj: unknown) => JSON.stringify(obj),

        // Current year for footer
        year: () => new Date().getFullYear(),
        // Greater-than for pagination
        gt:  (a: number, b: number) => a > b,
        not: (a: unknown) => !a,
        neq: (a: unknown, b: unknown) => a !== b,
    },
}));

app.set('view engine', 'hbs');
app.set('views', path.join(__dirname, '../views'));

// ── Middleware ───────────────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, '../public')));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

const SessionFileStore = FileStore(session);
app.use(session({
    secret:            process.env.SESSION_SECRET || 'daves-gaze-secret',
    resave:            false,
    saveUninitialized: false,
    store:             new SessionFileStore({
        path:    './data/sessions',
        ttl:     86400,   // 1 day in seconds
        retries: 0,
        logFn:   () => {}, // suppress session-file-store noise
    }),
    cookie:            { maxAge: 24 * 60 * 60 * 1000 },
}));

app.use(flash());

app.use((req, res, next) => {
    res.locals['success']  = (req.flash('success') as string[])[0] || null;
    res.locals['error']    = (req.flash('error')   as string[])[0] || null;
    res.locals['isAdmin']  = (req.session as any).isAdmin || false;
    const siteConfig       = loadSiteConfig();
    res.locals['siteName']   = siteConfig.siteName;
// Resolve logo/favicon as paths relative to LOCAL_PHOTO_ROOT → served at /photos/galleries/
    res.locals['logoUrl']    = siteConfig.logoUrl    ? '/photos/galleries/' + siteConfig.logoUrl    : null;
    res.locals['faviconUrl']    = siteConfig.faviconUrl ? '/photos/galleries/' + siteConfig.faviconUrl : null;
    res.locals['showSiteName'] = siteConfig.showSiteName !== false;
    res.locals['copyright']  = copyrightNotice(siteConfig);
    next();
});

// ── Session debug (only at DEBUG log level) ───────────────────────────────────
app.use((req, _res, next) => {
    if ((process.env.LOG_LEVEL || '').toUpperCase() === 'DEBUG') {
        const isAdmin = (req.session as any).isAdmin || false;
        logger.debug(`${req.method} ${req.path} | sessionID=${req.sessionID?.slice(0,8)} isAdmin=${isAdmin}`);
    }
    next();
});

// ── Photo static dirs ────────────────────────────────────────────────────────
const homepageDir = process.env.HOMEPAGE_PHOTOS_DIR || './sample-photos/homepage';
const galleryDir  = process.env.LOCAL_PHOTO_ROOT    || '/LOCAL-PHOTO-ROOT-NOT-SET';
// Set explicit MIME types for video formats
const videoStaticOpts = {
    setHeaders: (res: import('http').ServerResponse, filePath: string) => {
        const ext = require('path').extname(filePath).toLowerCase();
        const mimes: Record<string, string> = {
            '.mp4':  'video/mp4',
            '.mov':  'video/quicktime',
            '.webm': 'video/webm',
            '.ogg':  'video/ogg',
        };
        if (mimes[ext]) res.setHeader('Content-Type', mimes[ext]);
    },
};
app.use('/photos/homepage',  express.static(path.resolve(homepageDir), videoStaticOpts));
// In Drive mode, warn on any request that falls through to local disk
app.use('/photos/galleries', (req: any, _res: any, next: any) => {
    if ((process.env.PHOTO_SOURCE || '').toLowerCase() === 'drive') {
        logger.warn(`Drive mode: local file served from disk: ${req.path} — check drive_file_id mapping`);
    }
    next();
});
app.use('/photos/galleries', express.static(path.resolve(galleryDir),  videoStaticOpts));

// ── Routes ───────────────────────────────────────────────────────────────────
app.use('/',        mainRouter);
app.use('/library', galleryRouter);
app.use('/admin',   adminRouter);
// /contact form POST still works; GET redirects to about page
app.get('/contact', (_req: any, res: any) => res.redirect(301, '/about'));
app.use('/contact', contactRouter);
app.use('/api/exif', exifRouter);
// Redirect bare /gallery (no query args) to curated gallery listing
app.get('/gallery', (req: any, res: any, next: any) => {
    const { keywords, minRating, id, view, rated } = req.query;
    if (!keywords && !minRating && !id && !view && !rated) return res.redirect('/gallery/listing');
    next();
});
app.use('/gallery', featuredRouter);
app.use('/admin/library', manageRouter);
app.use('/print',    printRouter);
// Mount Drive proxy only when actively using Drive as the photo source
if ((process.env.PHOTO_SOURCE || 'local').toLowerCase() === 'drive') {
    app.use('/drive-proxy', driveProxyRouter);
}
app.get('/sitemap.xml', sitemap);

app.use((_req, res) => res.status(404).render('404', { title: `404${siteSuffix()}` }));

app.listen(PORT, () => {
    logger.info(`Dave's Gaze running at http://localhost:${PORT} (PHOTO_SOURCE=${process.env.PHOTO_SOURCE || 'local'}, DEFAULT_FOLDER_MODE=${process.env.DEFAULT_FOLDER_MODE || 'exports-prefer'}, LOG_LEVEL=${process.env.LOG_LEVEL || 'INFO'})`);
});
