import 'dotenv/config';
import express from "express";
import multer from "multer";
import { Client } from "minio";
import cors from 'cors'
import mime from 'mime-types';
import { URL } from 'url';
const app = express();
const upload = multer({ dest: 'uploads/' }); // Configure multer for temporary storage
import sharp from 'sharp';
import fetch from 'node-fetch';
import fs from 'fs/promises';
import fileSystem from 'fs';
import path from 'path';
import crypto from 'crypto';
const CACHE_DIR = path.join(process.cwd(), '.cache');
const CACHE_DURATION = 10 * 24 * 60 * 60 * 1000; // 10 days
const bucketName = process.env.MINIO_RESOURCE_BUCKET; // Replace with your bucket name
const AudioDirectoryPath = '.audiorecordings';
// Ensure cache directory exists
await fs.mkdir(CACHE_DIR, { recursive: true });

// Replace with your Minio connection details
const minioUrl = new URL(process.env.MINIO_RESOURCE_URL);
const minioClient = new Client({
    endPoint: minioUrl.hostname,
    port: minioUrl.port ? parseInt(minioUrl.port) : null,
    useSSL: minioUrl.protocol === 'https:',
    accessKey: process.env.MINIO_ACCESSKEY,
    secretKey: process.env.MINIO_SECRETKEY
});
// Function to list objects in a specific folder (prefix)
async function listFilesInFolder(bucketName, folderName) {

    return new Promise((resolve, reject) => {
        try {
            const data = [];

            const stream = minioClient.listObjectsV2(bucketName, folderName + '/', true);

            stream.on('data', function (obj) {
                data.push(obj);
            });

            stream.on('end', function () {
                // console.log(`List of files in folder "${folderName}":`, data);
                resolve(data)
            });

            stream.on('error', function (err) {
                console.error('Error listing files:', err);
                resolve([]);
            });
        } catch (error) {
            resolve([]);
        }
    });


}

app.use(express.json())
app.use(cors());
app.get('/', async (req, res) => {
    res.send('up')
})

app.post('/upload', upload.single('file'), async (req, res) => {
    try {
        const { path } = req.body;
        const file = req.file;
        // Generate a unique filename (optional)
        let filename = Date.now() + '-' + file.originalname;
        if (path) {
            filename = `${path}/${filename}`.replace('//', '/');
        }
        // Get the MIME type based on the file extension
        const contentType = mime.lookup(file.originalname);

        // Prepare the upload options with the MIME type
        const metaData = { 'Content-Type': contentType };

        // Upload the file to Minio
        await minioClient.fPutObject(bucketName, filename, file.path, metaData);
        let fileUrl = `${process.env.MINIO_RESOURCE_URL}/${process.env.MINIO_RESOURCE_BUCKET}/${filename}`;
        if (filename.indexOf('checktray') > -1) {
            const tenanatId = filename.slice(0, filename.indexOf('checktray')).replace('/', '');
            await notifyFileUploadChange(tenanatId, fileUrl);
        }
        await fs.unlink(req.file.path);
        res.json({ message: 'File uploaded successfully!', filename: fileUrl });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error uploading file!' });
    }
});

app.delete('/delete', async (req, res) => {
    try {
        const { path } = req.body;
        // Split this url into bucket and object name (key)" "/axelc/tmp/1737959696512-test.wav"
        const pathParts = path.split('/');
        const bucketName = pathParts[0];
        const objectName = pathParts.slice(1).join('/');
        // Upload the file to Minio
        await minioClient.removeObject(bucketName, objectName);

        res.json({ message: 'File deleted successfully!' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error uploading file!' });
    }
});

app.get('/img/resize', async (req, res) => {
    try {
        let { image, width = 320, height, format = 'jpeg',
            quality = 75, background = 'transparent' } = req.query;

        if (!image) {
            return res.status(400).json({ error: 'Image parameter is required' });
        }

        // Generate cache key from parameters
        const cacheKey = crypto
            .createHash('md5')
            .update(`${image}-${width}-${height}-${format}-${quality}-${background}`)
            .digest('hex');
        const cachePath = path.join(CACHE_DIR, `${cacheKey}.${format}`);

        // Check cache
        try {
            const stats = await fs.stat(cachePath);
            if (Date.now() - stats.mtimeMs < CACHE_DURATION) {
                const cachedImage = await fs.readFile(cachePath);
                res.type(`image/${format}`);
                return res.send(cachedImage);
            }
        } catch (error) {
            // Cache miss or expired
        }

        // Process new image
        const response = await fetch(image);
        const arrayBuffer = await response.arrayBuffer();
        const inputBuffer = Buffer.from(arrayBuffer);

        let processedImage = sharp(inputBuffer)
            .resize({
                width: parseInt(width),
                height: height ? parseInt(height) : null,
                fit: 'inside',
                withoutEnlargement: true
            });

        // Format handling
        switch (format.toLowerCase()) {
            case 'jpeg':
            case 'jpg':
                processedImage = processedImage.jpeg({ quality: parseInt(quality) });
                break;
            case 'png':
                processedImage = processedImage.png({ quality: parseInt(quality) });
                break;
            case 'webp':
                processedImage = processedImage.webp({ quality: parseInt(quality) });
                break;
            default:
                processedImage = processedImage.jpeg({ quality: parseInt(quality) });
        }

        const outputBuffer = await processedImage.toBuffer();

        // Save to cache
        await fs.writeFile(cachePath, outputBuffer);

        try {
            // Clean old cache files
            const files = await fs.readdir(CACHE_DIR);
            for (const file of files) {
                const filePath = path.join(CACHE_DIR, file);
                const stats = await fs.stat(filePath);
                if (Date.now() - stats.mtimeMs > CACHE_DURATION) {
                    await fs.unlink(filePath);
                }
            }

        } catch (error) {

        }
        // Set cache control headers
        res.set('Cache-Control', `public, max-age=${CACHE_DURATION / 1000}`);
        res.type(`image/${format}`);
        res.send(outputBuffer);

    } catch (error) {
        console.error('Image processing error:', error);
        res.status(500).json({ error: 'Failed to process image' });
    }
});

app.post('/uploadAudioFiles', upload.single('file'), async (req, res) => {
    try {
        const { filename } = req.body;
        const file = req.file;
        // Generate a unique filename (optional)

        const directoryPath = '.audiorecordings'
        if (!fileSystem.existsSync(directoryPath)) {
            // Create the directory
            fileSystem.mkdirSync(directoryPath);
        }

        await fs.cp(file.path, `${directoryPath}/${filename}`, { recursive: true, force: true, preserveTimestamps: true })

        await fs.unlink(file.path);
        try {
            // Clean old  files
            const files = await fs.readdir(directoryPath);
            for (const file of files) {
                const filePath = path.join(directoryPath, file);
                const stats = await fs.stat(filePath);
                if (Date.now() - stats.mtimeMs > CACHE_DURATION) {
                    await fs.unlink(filePath);
                }
            }
        } catch (error) {

        }


        res.json({ message: 'File uploaded successfully!', fileUrl: `/hydrophoneaudiofiles/${filename}` });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error uploading file!' });
    }
});

app.post('/uploadAudioFilesToS3', async (req, res) => {
    try {
        const { filePath } = req.body;
        const localFilepath = filePath.replace("hydrophoneaudiofiles", ".audiorecordings")
        if (fileSystem.existsSync(localFilepath)) {
            // Get the MIME type based on the file extension
            const contentType = mime.lookup(filePath);

            // Prepare the upload options with the MIME type
            const metaData = { 'Content-Type': contentType };

            // Upload the file to Minio
            await minioClient.fPutObject(bucketName, filePath, localFilepath, metaData);
            res.json({ message: 'File uploaded successfully!', fileUrl: `/${bucketName}/${filePath}` });
        } else {
            res.status(404).json({ message: 'File does not exist' });
        }


    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error uploading file!' });
    }
});

app.use('/hydrophoneaudiofiles', express.static(".audiorecordings"));

app.get('/getHydrophoneaudiofiles', async (req, res) => {
    try {
        const { path } = req.query;
        let filesObj = [];
        try {
            const files = await fs.readdir(`${AudioDirectoryPath}/${path}`);
            for (const file of files) {
                filesObj.push({
                    path: `/hydrophoneaudiofiles/${file}`,
                    isTemp: true
                })
            }
        } catch (error) {

        }
        try {
            let objects = await listFilesInFolder(bucketName, path);
            for await (const object of objects) {
                console.log(object.name);
                filesObj.push({
                    path: `/${bucketName}/${object.name}`,
                    isTemp: false
                })
            }
        } catch (error) {

        }

        res.json(filesObj);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error listing file!' });
    }
});

const notifyFileUploadChange = async (tenanatId, imageUrl) => {
    try {
        const bulkRpcResponse = await fetch('http://localhost:3000/api/rpc/callBulkRpc', {
            method: 'post',
            body: JSON.stringify([
                {
                    deviceId: tenanatId,
                    method: 'checktray',
                    params: {
                        imageUrl: imageUrl,
                        version: Date.now()
                    }
                }
            ]),
            headers: { 'Content-Type': 'application/json' }
        });
        await bulkRpcResponse.json();
    } catch (error) {
        logger.error(error);
    }
};

app.listen({ port: 9090, host: '0.0.0.0' }, () => console.log('Server listening on port 9090'));