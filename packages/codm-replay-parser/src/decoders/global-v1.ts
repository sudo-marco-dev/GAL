import type { DecodeOptions, DecoderPlugin, MatchReplayV1 } from "../types.js";
import {
  decodeCoreV1,
  isExplicitGlobalVoiceUri,
  previewReplayHeader,
} from "./core-v1.js";

export const GLOBAL_V1_PLUGIN_ID = "codm-global-2026-v1";

export const globalV1Decoder: DecoderPlugin = {
  id: GLOBAL_V1_PLUGIN_ID,

  canDecode(buffer: Uint8Array, options?: DecodeOptions): boolean {
    try {
      const preview = previewReplayHeader(buffer, options?.formatVersions);
      return isExplicitGlobalVoiceUri(preview.voiceUri);
    } catch {
      return false;
    }
  },

  decode(buffer: Uint8Array, options?: DecodeOptions): MatchReplayV1 {
    return decodeCoreV1(
      buffer,
      {
        pluginId: GLOBAL_V1_PLUGIN_ID,
        defaultRegion: "global",
      },
      options,
    );
  },
};
