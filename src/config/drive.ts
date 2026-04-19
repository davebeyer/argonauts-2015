import { google, drive_v3 } from 'googleapis';
import path from 'path';
import fs from 'fs-extra';
import { Readable } from 'stream';

const KEY_FILE   = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE || './config/google-api-config.json';
const ROOT_ID    = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID     || '';
const CACHE_TTL  = 5 * 60 * 1000; // 5 minutes

const IMAGE_MIMES = new Set([
    'image/jpeg', 'image/png', 'image/webp',
    'image/avif', 'image/gif', 'image/tiff',
]);

// Singleton Drive client
let _drive: drive_v3.Drive | null = null;

function getDrive(): drive_v3.Drive {
    if (_drive) return _drive;
    const keyPath = path.resolve(KEY_FILE);
    if (!fs.existsSync(keyPath)) {
        throw new Error(`Service account key file not found: ${keyPath}`);
    }
    const auth = new google.auth.GoogleAuth({
        keyFile: keyPath,
        scopes:  ['https://www.googleapis.com/auth/drive.readonly'],
    });
    _drive = google.drive({ version: 'v3', auth });
    return _drive;
}

export interface DriveItem {
    id:       string;
    name:     string;
    mimeType: string;
    isFolder: boolean;
    isImage:  boolean;
    size?:    number;
}

// ── Folder listing cache ──────────────────────────────────────────────────────
interface CacheEntry { items: DriveItem[]; expires: number; }
const folderCache = new Map<string, CacheEntry>();

export async function listFolder(folderId: string, useCache = true): Promise<DriveItem[]> {
    if (useCache) {
        const cached = folderCache.get(folderId);
        if (cached && Date.now() < cached.expires) return cached.items;
    }

    const drive = getDrive();
    const items: DriveItem[] = [];
    let pageToken: string | undefined;

    do {
        const res = await drive.files.list({
            q:          `'${folderId}' in parents and trashed = false`,
            fields:     'nextPageToken, files(id, name, mimeType, size)',
            orderBy:    'name',
            pageSize:   1000,
            pageToken,
        });
        for (const f of res.data.files || []) {
            items.push({
                id:       f.id!,
                name:     f.name!,
                mimeType: f.mimeType!,
                isFolder: f.mimeType === 'application/vnd.google-apps.folder',
                isImage:  IMAGE_MIMES.has(f.mimeType!),
                size:     f.size ? Number(f.size) : undefined,
            });
        }
        pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);

    folderCache.set(folderId, { items, expires: Date.now() + CACHE_TTL });
    return items;
}

export function invalidateCache(folderId?: string): void {
    if (folderId) folderCache.delete(folderId);
    else folderCache.clear();
}

export const rootFolderId = () => ROOT_ID;

// ── Streaming file download ───────────────────────────────────────────────────
export async function streamFile(fileId: string): Promise<{ stream: Readable; mimeType: string; size?: number }> {
    const drive = getDrive();

    // Get metadata first to know mime type
    const meta = await drive.files.get({
        fileId,
        fields: 'mimeType, size',
    });

    const res = await drive.files.get(
        { fileId, alt: 'media' },
        { responseType: 'stream' }
    );

    return {
        stream:   res.data as unknown as Readable,
        mimeType: meta.data.mimeType || 'application/octet-stream',
        size:     meta.data.size ? Number(meta.data.size) : undefined,
    };
}

// ── Path resolution: "/folder/subfolder/file.jpg" → Drive file ID ─────────────
// Walks the folder tree from root, caching each level.
const pathIdCache = new Map<string, string>(); // full path → id

export async function resolvePathToId(relPath: string): Promise<string | null> {
    const cached = pathIdCache.get(relPath);
    if (cached) return cached;

    const parts  = relPath.split('/').filter(Boolean);
    let parentId = ROOT_ID;

    for (let i = 0; i < parts.length; i++) {
        const segment = parts[i]!;
        const items   = await listFolder(parentId);
        const match   = items.find((it) => it.name === segment);
        if (!match) return null;
        parentId = match.id;
        // Cache intermediate folder paths too
        const partialPath = parts.slice(0, i + 1).join('/');
        pathIdCache.set(partialPath, match.id);
    }

    pathIdCache.set(relPath, parentId);
    return parentId;
}

// Walk the entire Drive tree recursively, yielding each folder with its items
export async function* walkTree(
    folderId: string,
    folderPath: string,
): AsyncGenerator<{ folderId: string; folderPath: string; items: DriveItem[] }> {
    const items = await listFolder(folderId, false); // fresh for scanning
    yield { folderId, folderPath, items };

    for (const item of items) {
        if (item.isFolder) {
            const childPath = folderPath ? `${folderPath}/${item.name}` : item.name;
            yield* walkTree(item.id, childPath);
        }
    }
}

// ── File metadata (size, mimeType) without downloading ───────────────────────
export async function getFileMetadata(fileId: string): Promise<{ mimeType: string; size: number }> {
    const drive = getDrive();
    const meta  = await drive.files.get({ fileId, fields: 'mimeType, size' });
    return {
        mimeType: meta.data.mimeType || 'application/octet-stream',
        size:     meta.data.size ? Number(meta.data.size) : 0,
    };
}

// ── Streaming byte-range download (for video seeking) ────────────────────────
export async function streamFileRange(
    fileId: string,
    start:  number,
    end:    number,
): Promise<{ stream: Readable }> {
    const drive = getDrive();
    const res   = await drive.files.get(
        { fileId, alt: 'media' },
        {
            responseType: 'stream',
            headers: { Range: `bytes=${start}-${end}` },
        }
    );
    return { stream: res.data as unknown as Readable };
}
