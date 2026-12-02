import 'dotenv/config';
import { getChecktryImageForAIProcessFomDB, updateChecktryFeedDetectionToChecktrayObservationToDB, updateChecktryImageAIPredictionResultToDB } from '../interfaces/db/bo.js';
import { logger } from '../interfaces/logger.js';
import { Client } from "minio";
import mime from 'mime-types';
const bucketName = process.env.MINIO_RESOURCE_BUCKET;
const annotationFolder = "chedktry-feed-detection-annotation";
// getChecktryImageaForAIProcessFomDB

const processChecktrayImageForFeedDetection = async () => {
    while (true) {
        try {
            let images = await getChecktryImageForAIProcessFomDB();
            if (images.length > 0) {
                for (const { id, image_url,check_try_name } of images) {
                    let result = await detectFeedInImage(image_url);
                    await updateChecktryImageAIPredictionResultToDB(id, result);
                    if(result?.success){
                        let final_class=result?.final_class;
                        let shrimp_count=result?.shrimp_count ?? null;
                        await updateChecktryFeedDetectionToChecktrayObservationToDB(image_url,check_try_name,final_class,shrimp_count);
                    }
                }
            }
            else {
                // Delay for 1 min
                await new Promise(resolve => setTimeout(resolve, 60000));
            }
        } catch (error) {
            logger.error(error.message);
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
        // Get the MIME type based on the file extension
        // const contentType = mime.lookup(fileName);

        // Prepare the upload options with the MIME type
        const metaData = {
            'Content-Type': 'image/png' // Specify the correct MIME type
        };

        const base64Data = base64image.replace(/^data:image\/(png|jpeg|jpg);base64,/, '');

        const buffer = Buffer.from(base64Data, 'base64');
        fileName=annotationFolder+"/"+fileName;
        // Upload the file to Minio
        await minioClient.putObject(bucketName, fileName, buffer, buffer.length,metaData);
        let fileUrl = `${process.env.MINIO_RESOURCE_URL}/${process.env.MINIO_RESOURCE_BUCKET}/${fileName}`;
        return fileUrl;
    } catch (error) {
        console.log(error);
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
        if(result?.annotated_image_base64){
            let fileUrl = await uploadFileToMinio(fileName, result.annotated_image_base64);
            result.annotated_image_base64 = fileUrl;
        }
        return result;
    } catch (error) {
        logger.error(error.message);
        return { success: false, message: error.message };
    }
}

processChecktrayImageForFeedDetection()

