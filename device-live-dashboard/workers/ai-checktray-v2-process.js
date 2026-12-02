import 'dotenv/config';
import { getUnprocessedChecktrayImagesFromDB, updateChecktrayImageAIResultToDB } from '../interfaces/db/checktray-observation-v2.js';
import { logger } from '../interfaces/logger.js';
import { Client } from "minio";

const bucketName = process.env.MINIO_RESOURCE_BUCKET;
const annotationFolder = "chedktry-feed-detection-annotation";

/**
 * Feed detection for the v2 check-tray tables.
 *
 * Same shape as ai-checktray-process.js, but it polls
 * bo.checktray_observation_images on image_processed = false instead of
 * bo.check_try_images on feed_detected IS NULL, and writes the result back onto
 * the image row. The two workers run independently over separate tables.
 */
const processChecktrayImagesForFeedDetection = async () => {
    while (true) {
        try {
            const images = await getUnprocessedChecktrayImagesFromDB();
            if (images.length > 0) {
                for (const { id, image_url } of images) {
                    const result = await detectFeedInImage(image_url);
                    await updateChecktrayImageAIResultToDB(id, result);
                }
            }
            else {
                // Delay for 1 min
                await new Promise(resolve => setTimeout(resolve, 60000));
            }
        } catch (error) {
            logger.error(error.message);
            // Back off on an unexpected failure (a DB outage, say) instead of
            // spinning through the loop as fast as the error is thrown.
            await new Promise(resolve => setTimeout(resolve, 60000));
        }
    }
}

// upload file to minio
const uploadFileToMinio = async (fileName, base64image) => {
    try {
        const minioUrl = new URL(process.env.MINIO_RESOURCE_URL);
        const minioClient = new Client({
            endPoint: minioUrl.hostname,
            port: minioUrl.port ? parseInt(minioUrl.port) : null,
            useSSL: minioUrl.protocol === 'https:',
            accessKey: process.env.MINIO_ACCESSKEY,
            secretKey: process.env.MINIO_SECRETKEY
        });

        const metaData = {
            'Content-Type': 'image/png'
        };

        const base64Data = base64image.replace(/^data:image\/(png|jpeg|jpg);base64,/, '');
        const buffer = Buffer.from(base64Data, 'base64');
        fileName = annotationFolder + "/" + fileName;
        await minioClient.putObject(bucketName, fileName, buffer, buffer.length, metaData);
        let fileUrl = `${process.env.MINIO_RESOURCE_URL}/${process.env.MINIO_RESOURCE_BUCKET}/${fileName}`;
        return fileUrl;
    } catch (error) {
        logger.error(error.message);
        return ""
    }
}

const detectFeedInImage = async (image) => {
    try {
        const baseUrl = 'http://35.154.119.237:9003';
        const apiVersion = '1.0.0';

        const imageResponse = await fetch(image);
        if (!imageResponse.ok) {
            throw new Error(`Failed to fetch image, status: ${imageResponse.status}`);
        }

        const fileUrl = new URL(image);
        const fileName = fileUrl.pathname.split('/').pop();

        const formData = new FormData();
        formData.append('file', await (imageResponse).blob(), fileName);
        const response = await fetch(`${baseUrl}/predict?apiVersion=${apiVersion}&include_annotated_image=true`, {
            method: 'POST',
            body: formData,
        });

        if (!response.ok) {
            return { success: false, message: `Failed to detect feed in image, status: ${response.status}` };
        }

        const result = await response.json();
        // The service returns the annotation inline; it is pushed to MinIO and
        // the field replaced with the URL, so the row stores a link rather than
        // a base64 blob.
        if (result?.annotated_image_base64) {
            let fileUrl = await uploadFileToMinio(fileName, result.annotated_image_base64);
            result.annotated_image_base64 = fileUrl;
        }
        return result;
    } catch (error) {
        logger.error(error.message);
        return { success: false, message: error.message };
    }
}

processChecktrayImagesForFeedDetection()
