import type { DecodeOptions, DecoderPlugin, MatchReplayV1 } from "../types.js";
import {
  decodeCoreV1,
  isExplicitGlobalVoiceUri,
  previewReplayHeader,
} from "./core-v1.js";

export const GARENA_V1_PLUGIN_ID = "codm-garena-2026-v1";

export const garenaV1Decoder: DecoderPlugin = {
  id: GARENA_V1_PLUGIN_ID,

  canDecode(buffer: Uint8Array, options?: DecodeOptions): boolean {
    try {
      const preview = previewReplayHeader(buffer, options?.formatVersions);
      return !isExplicitGlobalVoiceUri(preview.voiceUri);
    } catch {
      return false;
    }
  },

  decode(buffer: Uint8Array, options?: DecodeOptions): MatchReplayV1 {
    return decodeCoreV1(
      buffer,
      {
        pluginId: GARENA_V1_PLUGIN_ID,
        defaultRegion: "garena",
      },
      options,
    );
  },
};
