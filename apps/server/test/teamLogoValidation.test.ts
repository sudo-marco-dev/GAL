import { describe, expect, it } from "vitest";
import {
  decodeAndValidateTeamLogo,
  detectImageMimeFromMagicBytes,
  MAX_TEAM_LOGO_BYTES,
} from "../src/services/team-logo.js";

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const VALID_WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

describe("team-logo magic-byte validation", () => {
  it("detects PNG, JPEG, and WebP signatures", () => {
    expect(detectImageMimeFromMagicBytes(VALID_PNG)).toBe("image/png");
    expect(detectImageMimeFromMagicBytes(VALID_JPEG)).toBe("image/jpeg");
    expect(detectImageMimeFromMagicBytes(VALID_WEBP)).toBe("image/webp");
  });

  it("rejects spoofed SVG/HTML payloads", () => {
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    expect(detectImageMimeFromMagicBytes(svg)).toBeNull();
    expect(() =>
      decodeAndValidateTeamLogo("image/png", svg.toString("base64")),
    ).toThrow(/Unsupported image format/i);
  });

  it("rejects mismatched declared mime types and oversized images", () => {
    expect(() =>
      decodeAndValidateTeamLogo("image/webp", VALID_PNG.toString("base64")),
    ).toThrow(/does not match declared type/i);

    const oversized = Buffer.alloc(MAX_TEAM_LOGO_BYTES + 16);
    VALID_PNG.copy(oversized, 0);
    expect(() =>
      decodeAndValidateTeamLogo("image/png", oversized.toString("base64")),
    ).toThrow(/2 MB or smaller/i);
  });

  it("decodes valid WebP base64 payload", () => {
    const out = decodeAndValidateTeamLogo("image/webp", VALID_WEBP.toString("base64"));
    expect(out.mimeType).toBe("image/webp");
    expect(out.ext).toBe("webp");
    expect(out.buffer.equals(VALID_WEBP)).toBe(true);
  });
});
