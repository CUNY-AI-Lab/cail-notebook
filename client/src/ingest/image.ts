// Images for the vision model: a dropped photo or a scanned PDF page becomes a JPEG small enough for
// POST /api/ocr (the Worker takes OCR bodies up to 4 MB). A dropped image's scaled JPEG is also kept
// as the source's original.

export const MAX_OCR_BASE64 = 3_900_000;
/** The long side of a dropped image, at most. */
export const IMAGE_LONG_SIDE = 2000;

export function blobOf(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The image could not be made."))), "image/jpeg", quality));
}

export function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/u, ""));
    reader.onerror = () => reject(new Error("The image could not be read."));
    reader.readAsDataURL(blob);
  });
}

/** The size to draw `width` × `height` at so its long side is at most `max` (never enlarged). */
export function fitWithin(width: number, height: number, max = IMAGE_LONG_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The tries, largest first: long side and JPEG quality. */
export const ENCODINGS: ReadonlyArray<readonly [number, number]> = [
  [IMAGE_LONG_SIDE, 0.85],
  [IMAGE_LONG_SIDE, 0.7],
  [1600, 0.7],
  [1200, 0.6],
  [900, 0.5],
];

/**
 * The first encoding whose base64 fits the OCR limit. `encode` draws at a long side and quality and
 * returns the JPEG. Throws when even the smallest is too large.
 */
export async function encodeUnderLimit(encode: (longSide: number, quality: number) => Promise<Blob>, toBase64: (blob: Blob) => Promise<string> = base64Of): Promise<{ blob: Blob; base64: string }> {
  for (const [side, quality] of ENCODINGS) {
    const blob = await encode(side, quality);
    const base64 = await toBase64(blob);
    if (base64.length <= MAX_OCR_BASE64) return { blob, base64 };
  }
  throw new Error("This image is too large to read, even scaled down.");
}

/** A dropped image as a scaled JPEG (long side ≤ 2,000 px), under the OCR limit. */
export async function scaleImage(file: Blob): Promise<{ blob: Blob; base64: string }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This image could not be opened. Use a JPEG, PNG or WebP file.");
  }
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot prepare images.");
  try {
    return await encodeUnderLimit(async (side, quality) => {
      const size = fitWithin(bitmap.width, bitmap.height, side);
      canvas.width = size.width;
      canvas.height = size.height;
      // A transparent PNG gets a white page, not black.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size.width, size.height);
      ctx.drawImage(bitmap, 0, 0, size.width, size.height);
      return blobOf(canvas, quality);
    });
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}
