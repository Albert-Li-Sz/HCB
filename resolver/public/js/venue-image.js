import { imageData, printableImage } from './image-upload.js';

export async function venueImage(file, longEdge, mime, maxBytes) {
    if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 24 * 1024 ** 2) {
        throw new Error('请选择 24 MiB 以内的 PNG、JPEG 或 WebP 图片');
    }
    return imageData(await printableImage(file, longEdge, mime, maxBytes, null, true));
}
