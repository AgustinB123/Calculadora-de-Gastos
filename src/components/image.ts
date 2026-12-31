/** Preparación del comprobante en el navegador: se reduce y comprime para que pese poco (el servidor admite hasta 2 MB). */
export const MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_SIDE = 1280;

export class ImageError extends Error {}

export async function compressImage(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/")) throw new ImageError("El comprobante tiene que ser una imagen (JPG, PNG o WebP).");
  if (file.size > MAX_RAW_IMAGE_BYTES) throw new ImageError("La imagen es demasiado grande (máximo 15 MB).");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ImageError("No se pudo leer la imagen. Probá con una foto JPG o PNG.");
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.8, 0.6, 0.4]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= 2 * 1024 * 1024) return blob;
  }
  throw new ImageError("La imagen sigue siendo muy pesada. Probá con una captura más chica.");
}
