import fs from 'fs';
import sharp from 'sharp';
import crypto from 'crypto';

export async function prepareImageBundle(filepath) {
  const fileBuffer = fs.readFileSync(filepath);
  const imageHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  const resized = await sharp(fileBuffer)
    .resize({ width: 1280, withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  return {
    imageHash,
    base64: resized.toString('base64'),
  };
}
