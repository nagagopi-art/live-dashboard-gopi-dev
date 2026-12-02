import fs from 'fs/promises';
import FormData from 'form-data';
import fetch from 'node-fetch';

/**
 * Uploads an image file to cloud storage via the uploadContentToCloudStorage function.
 * @param {string} localImagePath - Path to image file on disk
 * @param {string} destinationPath - Cloud destination path
 * @returns {Promise<string>} - URL of uploaded image
 */
export async function uploadImageToCloud(localImagePath, destinationPath) {
  try {
    const fileBuffer = await fs.readFile(localImagePath);
    const form = new FormData();
    form.append('file1', fileBuffer, {
      filename: localImagePath.split('/').pop()
    });
    form.append('destinationPath', destinationPath);

    const response = await fetch('https://asia-south1-nextaqua-22991.cloudfunctions.net/uploadContentToCloudStorage', {
      method: 'POST',
      body: form,
      headers: form.getHeaders()
    });
    const data = await response.json();
    return data.fileUrl;
  } catch (error) {
    console.error('Image upload error:', error.message);
    return '';
  }
}
