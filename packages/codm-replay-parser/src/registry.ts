import { previewReplayHeader } from "./decoders/core-v1.js";
import { garenaV1Decoder } from "./decoders/garena-v1.js";
import { globalV1Decoder } from "./decoders/global-v1.js";
import {
  type DecodeOptions,
  type DecoderPlugin,
  type MatchReplayV1,
  ReplayDecodeError,
} from "./types.js";

const registeredDecoders: DecoderPlugin[] = [];

export function registerDecoder(plugin: DecoderPlugin): void {
  const existingIdx = registeredDecoders.findIndex((p) => p.id === plugin.id);
  if (existingIdx >= 0) {
    registeredDecoders[existingIdx] = plugin;
  } else {
    registeredDecoders.push(plugin);
  }
}

export function getDecoders(): readonly DecoderPlugin[] {
  return registeredDecoders;
}

// Register built-in decoders by default
registerDecoder(garenaV1Decoder);
registerDecoder(globalV1Decoder);

export function parseReplay(buffer: Uint8Array, options?: DecodeOptions): MatchReplayV1 {
  if (!(buffer instanceof Uint8Array)) {
    throw new ReplayDecodeError("Input replay buffer must be a Uint8Array", "INVALID_INPUT");
  }

  // Validate outer header & supported formatVersion first so explicit errors surface cleanly
  previewReplayHeader(buffer, options?.formatVersions);

  if (options?.region === "global") {
    const plugin = registeredDecoders.find((d) => d.id.includes("global")) ?? globalV1Decoder;
    return plugin.decode(buffer, options);
  }
  if (options?.region === "garena") {
    const plugin = registeredDecoders.find((d) => d.id.includes("garena")) ?? garenaV1Decoder;
    return plugin.decode(buffer, options);
  }

  for (const plugin of registeredDecoders) {
    if (plugin.canDecode(buffer, options)) {
      return plugin.decode(buffer, options);
    }
  }

  throw new ReplayDecodeError(
    "No registered decoder plugin supports this replay buffer",
    "NO_MATCHING_DECODER",
  );
}
