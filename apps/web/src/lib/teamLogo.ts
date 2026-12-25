export type TeamLogoMimeType = "image/png" | "image/jpeg" | "image/webp";

const ALLOWED_INPUT_TYPES = new Set<string>(["image/png", "image/jpeg", "image/webp"]);
const MAX_RAW_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB before resize
const MAX_ENCODED_BYTES = 2 * 1024 * 1024; // 2 MB after resize
const TARGET_SIZE = 512;

export interface PreparedTeamLogoPayload {
  mimeType: TeamLogoMimeType;
  dataBase64: string;
  previewDataUrl: string;
  sizeBytes: number;
}

function loadHtmlImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image file"));
    };
    img.src = url;
  });
}

function dataUrlToBase64(dataUrl: string): { mimeType: TeamLogoMimeType; base64: string } {
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/i);
  if (!match) {
    throw new Error("Encoded image format is unsupported");
  }
  return {
    mimeType: match[1].toLowerCase() as TeamLogoMimeType,
    base64: match[2],
  };
}

/**
 * Validates a PNG/JPEG/WebP file, center-crops it to a 1:1 square,
 * resizes to 512x512, and encodes as WebP (falling back to PNG if unsupported).
 */
export async function prepareTeamLogoPayload(file: File): Promise<PreparedTeamLogoPayload> {
  if (!ALLOWED_INPUT_TYPES.has(file.type)) {
    throw new Error("Please select a PNG, JPEG, or WebP image.");
  }
  if (file.size === 0) {
    throw new Error("The selected image file is empty.");
  }
  if (file.size > MAX_RAW_INPUT_BYTES) {
    throw new Error("Image must be 10 MB or smaller before cropping.");
  }

  let source: CanvasImageSource;
  let width = 0;
  let height = 0;
  let cleanup: (() => void) | undefined;

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    source = bitmap;
    width = bitmap.width;
    height = bitmap.height;
    cleanup = () => bitmap.close?.();
  } else {
    const img = await loadHtmlImage(file);
    source = img;
    width = img.naturalWidth || img.width;
    height = img.naturalHeight || img.height;
  }

  try {
    if (!width || !height) {
      throw new Error("Could not read image dimensions.");
    }
    const side = Math.min(width, height);
    const sx = Math.floor((width - side) / 2);
    const sy = Math.floor((height - side) / 2);

    const canvas = document.createElement("canvas");
    canvas.width = TARGET_SIZE;
    canvas.height = TARGET_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas image processing is unavailable in this browser.");
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, sx, sy, side, side, 0, 0, TARGET_SIZE, TARGET_SIZE);

    let dataUrl = canvas.toDataURL("image/webp", 0.88);
    if (!dataUrl.startsWith("data:image/webp")) {
      dataUrl = canvas.toDataURL("image/png");
    }

    const { mimeType, base64 } = dataUrlToBase64(dataUrl);
    const sizeBytes = Math.floor((base64.length * 3) / 4);
    if (sizeBytes > MAX_ENCODED_BYTES) {
      throw new Error("Processed logo exceeds 2 MB. Try a simpler image.");
    }

    return {
      mimeType,
      dataBase64: base64,
      previewDataUrl: dataUrl,
      sizeBytes,
    };
  } finally {
    cleanup?.();
  }
}
