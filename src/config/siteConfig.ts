import fs from 'fs-extra';
import path from 'path';

const SITE_FILE = path.resolve('config/site.json');

export interface SiteConfig {
    siteName:           string;
    copyrightName:      string;
    copyrightStartYear: number;
    logoUrl:            string | null;
    faviconUrl:         string | null;
    showSiteName:       boolean;
    aboutHtml:          string;
}

const DEFAULTS: SiteConfig = {
    siteName:           "Dave's Gaze",
    copyrightName:      "Dave's Gaze Photography",
    copyrightStartYear: 2005,
    logoUrl:            null,
    faviconUrl:         null,
    showSiteName:       true,
    aboutHtml:          "<h2>The Eye Behind the Lens</h2><p>Photography is the art of frozen time.</p>",
};

export function loadSiteConfig(): SiteConfig {
    try {
        const raw = fs.readJsonSync(SITE_FILE) as Partial<SiteConfig>;
        return { ...DEFAULTS, ...raw };
    } catch (_) {
        return { ...DEFAULTS };
    }
}

export function saveSiteConfig(config: Partial<SiteConfig>): void {
    fs.ensureDirSync(path.dirname(SITE_FILE));
    const current = loadSiteConfig();
    fs.writeJsonSync(SITE_FILE, { ...current, ...config }, { spaces: 2 });
}

/** Returns the formatted copyright string, e.g. "© 2005–2026 Dave's Gaze Photography" */
export function copyrightNotice(config: SiteConfig): string {
    const currentYear = new Date().getFullYear();
    const yearStr = config.copyrightStartYear < currentYear
        ? `${config.copyrightStartYear}–${currentYear}`
        : `${currentYear}`;
    return `© ${yearStr} ${config.copyrightName}. All rights reserved.`;
}
