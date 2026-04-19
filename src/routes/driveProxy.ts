/**
 * Proxies Google Drive file downloads through the Node server.
 * GET /drive-proxy/:driveFileId
 *
 * Supports HTTP range requests for video seeking.
 */
import { Router, Request, Response } from 'express';
import { streamFile, streamFileRange, getFileMetadata } from '../config/drive';

const router = Router();

router.get('/:fileId', async (req: Request, res: Response) => {
    const { fileId } = req.params;
    if (!fileId) return res.status(400).send('Missing file ID');

    try {
        const rangeHeader = req.headers['range'];

        if (rangeHeader) {
            // Range request — for video seeking
            const meta = await getFileMetadata(fileId);
            const fileSize = meta.size || 0;

            // Parse range header: "bytes=start-end"
            const parts = rangeHeader.replace(/bytes=/, '').split('-');
            const start = parseInt(parts[0], 10);
            const end   = parts[1] ? parseInt(parts[1], 10) : Math.min(start + 10 * 1024 * 1024 - 1, fileSize - 1);
            const chunkSize = end - start + 1;

            const { stream } = await streamFileRange(fileId, start, end);

            res.status(206);
            res.setHeader('Content-Range',  `bytes ${start}-${end}/${fileSize}`);
            res.setHeader('Accept-Ranges',  'bytes');
            res.setHeader('Content-Length', chunkSize);
            res.setHeader('Content-Type',   meta.mimeType || 'application/octet-stream');
            res.setHeader('Cache-Control',  'public, max-age=86400');

            stream.pipe(res);
            stream.on('error', () => { if (!res.headersSent) res.status(500).end(); });
        } else {
            // Full file request
            const { stream, mimeType, size } = await streamFile(fileId);

            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Type',  mimeType);
            res.setHeader('Cache-Control', 'public, max-age=86400');
            if (size) res.setHeader('Content-Length', size);

            stream.pipe(res);
            stream.on('error', () => { if (!res.headersSent) res.status(500).end(); });
        }
    } catch (err: any) {
        console.error('Drive proxy error:', err.message);
        if (!res.headersSent) res.status(502).send('Could not fetch file from Drive');
    }
});

export default router;
