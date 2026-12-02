import express from 'express';
import path from 'path';
import fs from 'fs/promises';
import multer from 'multer';
import { logger } from '../interfaces/logger.js';

const { Router } = express;
export const fileDownloadApiRouter = Router();

// Set FILES_STORAGE_PATH in your .env to point at the folder holding files.
// Keep this directory outside static/ and public/ so Express never serves it directly.
//
// Example .env:
//   FILES_STORAGE_PATH=/srv/aquaex/downloads
const FILES_DIR = path.resolve(process.env.FILES_STORAGE_PATH || './file-storage');

// Write multer uploads directly into FILES_DIR, preserving the original filename.
const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, FILES_DIR),
    filename: (_req, file, cb) => cb(null, file.originalname),
});
const upload = multer({ storage });

/*
 * POST /api/files/upload
 * Upload a file into FILES_DIR.
 * Body: multipart/form-data with field name "file"
 *
 * Example:
 *   curl -X POST http://localhost:3000/api/files/upload \
 *        -F "file=@/path/to/export-2024-06.zip"
 */
fileDownloadApiRouter.post('/upload', upload.single('file'), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded. Use field name "file".' });
    }

    logger.info(`[file-upload] saved file=${req.file.filename} size=${req.file.size}`);
    return res.status(201).json({ filename: req.file.filename, size: req.file.size });
});

/*
 * GET /api/files/download/:filename
 * Download a file stored in FILES_DIR.
 *
 * Example:
 *   curl http://localhost:3000/api/files/download/export-2024-06.zip \
 *        --output export-2024-06.zip
 */
fileDownloadApiRouter.get('/download/:filename', async (req, res) => {
    const { filename } = req.params;

    // path.basename strips any leading path components; if the result differs
    // from the raw input the caller snuck in a separator or traversal sequence.
    if (!filename || path.basename(filename) !== filename) {
        return res.status(400).json({ error: 'Invalid filename' });
    }

    const filePath = path.join(FILES_DIR, filename);

    // Belt-and-suspenders: confirm the joined path is still inside FILES_DIR.
    if (!filePath.startsWith(FILES_DIR + path.sep)) {
        return res.status(400).json({ error: 'Invalid filename' });
    }

    try {
        await fs.access(filePath);
    } catch {
        return res.status(404).json({ error: 'File not found' });
    }

    res.download(filePath, filename, (err) => {
        if (err && !res.headersSent) {
            logger.error(`[file-download] stream error file=${filename} err=${err.message}`);
            return res.status(500).json({ error: 'Failed to send file' });
        }
        if (err) {
            logger.error(`[file-download] stream aborted file=${filename} err=${err.message}`);
        }
    });
});
