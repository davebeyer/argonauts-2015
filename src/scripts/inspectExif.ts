#!/usr/bin/env node
/**
 * Diagnostic script: read and print all EXIF/metadata from a file
 * using the same exiftool-vendored library as the scanner.
 *
 * Usage:
 *   npm run inspect -- "/path/to/photo.jpg"
 *   npm run inspect -- "/path/to/movie.mp4"
 *
 * Prints the raw tags exiftool returns, then the specific fields
 * the scanner extracts (title, caption, rating, keywords, dimensions).
 */

import { ExifTool } from 'exiftool-vendored';
import path from 'path';
import fs from 'fs';

const filePath = process.argv[2];

if (!filePath) {
    console.error('Usage: npm run inspect -- "/path/to/file.jpg"');
    process.exit(1);
}

const resolved = path.resolve(filePath);
if (!fs.existsSync(resolved)) {
    console.error(`File not found: ${resolved}`);
    process.exit(1);
}

const et = new ExifTool({ taskTimeoutMillis: 30000 });

(async () => {
    try {
        console.log(`\nInspecting: ${resolved}\n`);
        const tags = await et.read(resolved) as any;

        // ── Fields the scanner extracts ──────────────────────────────────────
        console.log('=== Scanner-extracted fields ===');

        const title   = tags.Title || tags['XMP:Title'] || null;
        const caption = tags.Description || tags['XMP:Description'] ||
                        tags.Caption || tags['IPTC:Caption-Abstract'] ||
                        tags.Comment || null;
        const rating  = tags.Rating != null ? Math.round(Number(tags.Rating)) : null;
        const label   = tags.Label || null;
        const date    = tags.DateTimeOriginal || tags.CreateDate ||
                        tags.MediaCreateDate  || tags.TrackCreateDate || null;
        const width   = tags.ImageWidth   || tags.SourceImageWidth   || null;
        const height  = tags.ImageHeight  || tags.SourceImageHeight  || null;

        // Keywords: exiftool may return a string or array
        const rawKw = tags.Keywords || tags['XMP:Subject'] || tags.Subject || null;
        const keywords: string[] = rawKw == null ? []
            : Array.isArray(rawKw) ? rawKw.map(String)
            : [String(rawKw)];

        console.log(`  Title:      ${title ?? '(none)'}`);
        console.log(`  Caption:    ${caption ?? '(none)'}`);
        console.log(`  Rating:     ${rating ?? '(none)'}`);
        console.log(`  Label:      ${label ?? '(none)'}`);
        console.log(`  Date:       ${date ?? '(none)'}`);
        console.log(`  Dimensions: ${width ?? '?'} × ${height ?? '?'}`);
        console.log(`  Keywords:   ${keywords.length ? keywords.join(', ') : '(none)'}`);

        // ── All non-null tags ─────────────────────────────────────────────────
        console.log('\n=== All tags returned by exiftool ===');
        const interesting = Object.entries(tags)
            .filter(([k, v]) => v != null && v !== '' && !['SourceFile', 'errors', 'warnings'].includes(k))
            .sort(([a], [b]) => a.localeCompare(b));

        for (const [key, val] of interesting) {
            const display = typeof val === 'object' ? JSON.stringify(val) : String(val);
            if (display.length < 200) console.log(`  ${key}: ${display}`);
        }

    } catch (err: any) {
        console.error('Error reading file:', err.message);
    } finally {
        await et.end();
    }
})();
