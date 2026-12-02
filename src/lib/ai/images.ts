import { type AiImage, aiImageSave } from "@/lib/db/ai";

export const AI_IMAGE_LIMIT = 5;
export const AI_IMAGE_EDGE = 2000;
export const AI_IMAGE_MAX_BYTES = 3_000_000;
export const AI_IMAGE_THUMB_EDGE = 112;
export const AI_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "bmp"];

export function aiImagePath(path: string): boolean {
  return AI_IMAGE_EXTENSIONS.includes(path.split(".").pop()?.toLowerCase() ?? "");
}

export function fitImage(width: number, height: number, edge = AI_IMAGE_EDGE) {
  const scale = Math.min(1, edge / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function clipboardImages(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));
}

const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

function thumbnail(bitmap: ImageBitmap): string {
  const { width, height } = fitImage(bitmap.width, bitmap.height, AI_IMAGE_THUMB_EDGE);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return "";
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", 0.7);
}

export async function encodeAiImage(blob: Blob): Promise<{ bytes: Uint8Array; thumb: string }> {
  const bitmap = await createImageBitmap(blob);
  try {
    const thumb = thumbnail(bitmap);
    const { width, height } = fitImage(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Bild kann nicht gelesen werden");
    context.drawImage(bitmap, 0, 0, width, height);
    const png = await encode(canvas, "image/png");
    if (png && png.size <= AI_IMAGE_MAX_BYTES)
      return { bytes: new Uint8Array(await png.arrayBuffer()), thumb };
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    for (const quality of [0.88, 0.7, 0.5]) {
      const jpeg = await encode(canvas, "image/jpeg", quality);
      if (jpeg && jpeg.size <= AI_IMAGE_MAX_BYTES)
        return { bytes: new Uint8Array(await jpeg.arrayBuffer()), thumb };
    }
  } finally {
    bitmap.close();
  }
  throw new Error("Bild ist zu groß");
}

export async function aiImage(blob: Blob, name: string): Promise<AiImage> {
  const { bytes, thumb } = await encodeAiImage(blob);
  const saved = await aiImageSave(bytes);
  return { ...saved, name: name.trim() || "Bild", ...(thumb ? { thumb } : {}) };
}

export async function aiImageFromPath(path: string): Promise<AiImage> {
  const { readFile } = await import("@tauri-apps/plugin-fs");
  return aiImage(new Blob([await readFile(path)]), path.split(/[\\/]/).pop() ?? "Bild");
}

export function addAiImages(current: AiImage[], added: AiImage[]): AiImage[] {
  const result = current.slice(0, AI_IMAGE_LIMIT);
  for (const image of added) {
    if (result.length >= AI_IMAGE_LIMIT) break;
    if (!result.some((entry) => entry.id === image.id)) result.push(image);
  }
  return result;
}
