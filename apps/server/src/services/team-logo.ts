export type AllowedTeamLogoMime = "image/png" | "image/jpeg" | "image/webp";

export const MAX_TEAM_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB

const EXT_BY_MIME: Record<AllowedTeamLogoMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export function detectImageMimeFromMagicBytes(buf: Buffer): AllowedTeamLogoMime | null {
  if (buf.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }

  // WEBP: "RIFF" <4 bytes size> "WEBP"
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

export interface DecodedTeamLogo {
  buffer: Buffer;
  mimeType: AllowedTeamLogoMime;
  ext: string;
}

export function decodeAndValidateTeamLogo(
  declaredMime: AllowedTeamLogoMime,
  dataBase64: string,
): DecodedTeamLogo {
  const cleaned = dataBase64.trim().replace(/^data:[^;]+;base64,/i, "");
  if (!cleaned) {
    throw new Error("Empty image payload");
  }
  const approxBytes = Math.floor((cleaned.length * 3) / 4);
  if (approxBytes > MAX_TEAM_LOGO_BYTES + 1024) {
    throw new Error("Team logo must be 2 MB or smaller");
  }
  const buffer = Buffer.from(cleaned, "base64");
  if (buffer.length === 0) {
    throw new Error("Invalid base64 image data");
  }
  if (buffer.length > MAX_TEAM_LOGO_BYTES) {
    throw new Error("Team logo must be 2 MB or smaller");
  }
  const detected = detectImageMimeFromMagicBytes(buffer);
  if (!detected) {
    throw new Error("Unsupported image format. Upload a PNG, JPEG, or WebP file.");
  }
  if (detected !== declaredMime) {
    throw new Error(`Image content (${detected}) does not match declared type (${declaredMime}).`);
  }
  return {
    buffer,
    mimeType: detected,
    ext: EXT_BY_MIME[detected],
  };
}
