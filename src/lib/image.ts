import { IMAGE_TYPES } from '../../shared/limits';

// 큰 사진은 화면용 가벼운 미리보기(WebP, 긴 변 1600px)를 따로 만들어 올림.
// 연수생 30명이 원본 대신 미리보기를 받으므로 타임라인이 훨씬 빨리 뜸. 원본은 누르면 받음.

const MAX_SIDE = 1600;
/** 이보다 작은 사진은 원본을 그대로 보여줌 */
const SMALL_ENOUGH = 400 * 1024;

export interface PreparedImage {
  width: number;
  height: number;
  /** null이면 원본을 그대로 보여줌 */
  preview: Blob | null;
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function prepareImage(file: File): Promise<PreparedImage | null> {
  if (!IMAGE_TYPES.includes(file.type)) return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  const { width, height } = bitmap;
  try {
    // GIF는 움직임이 사라지므로 원본 사용
    if (file.type === 'image/gif' || (Math.max(width, height) <= MAX_SIDE && file.size <= SMALL_ENOUGH)) {
      return { width, height, preview: null };
    }
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return { width, height, preview: null };
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let preview = await toBlob(canvas, 'image/webp', 0.82);
    if (!preview || preview.type !== 'image/webp') {
      // WebP를 못 만드는 브라우저(사파리 등): 흰 배경 JPEG
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      preview = await toBlob(canvas, 'image/jpeg', 0.85);
    }
    if (!preview || preview.size >= file.size) preview = null;
    return { width, height, preview };
  } finally {
    bitmap.close();
  }
}
