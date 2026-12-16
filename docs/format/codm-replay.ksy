meta:
  id: codm_replay
  title: Call of Duty Mobile Replay Container (.bin)
  file-extension: bin
  endian: le
  license: MIT

doc: |
  Clean-room Kaitai Struct schema for passive offline inspection of Call of Duty:
  Mobile (.bin) replay files (Garena / Global engine formatVersion 5002).
  Wraps the chunk stream in a sized substream so parsing terminates cleanly at
  _io.size - 8 before the 8-byte trailer.

seq:
  - id: header_len
    type: u4
    doc: Length in bytes of the uncompressed Protobuf header (must be >= 16).
  - id: header_proto
    size: header_len
    type: proto_message
    doc: Uncompressed, unencrypted Protobuf match metadata & roster message.
  - id: chunk_stream
    size: _io.size - 4 - header_len - 8
    type: chunk_stream_body
    doc: Framed network telemetry chunks terminating cleanly before the 8-byte trailer.
  - id: trailer
    type: trailer_block
    doc: Trailing 8-byte footer containing opaque footer_word and final_timestamp_sec.

types:
  chunk_stream_body:
    seq:
      - id: chunks
        type: chunk
        repeat: eos

  chunk:
    seq:
      - id: chunk_index
        type: s4
        doc: -1 for bootstrap chunk; >= 0 thereafter.
      - id: timestamp_sec
        type: f4
        doc: Stream elapsed time in seconds.
      - id: payload_len
        type: u4
        doc: Length in bytes of the chunk payload.
      - id: payload
        size: payload_len
        type: packet_node
        doc: Root telemetry packet or recursive batch wrapper (0x2a / 0xc5 / 0xad).

  trailer_block:
    seq:
      - id: footer_word
        type: u4
        doc: Opaque 32-bit word (0x00000000 in most samples; non-zero e.g. 4294932685 observed).
      - id: final_timestamp_sec
        type: f4
        doc: Final elapsed stream duration in seconds (>= lastChunk.timestamp_sec - 1e-3).

  packet_node:
    seq:
      - id: opcode
        type: u1
      - id: body
        size-eos: true
        doc: |
          Subpacket payload. Opcodes 0x2a / 0xc5 pack `count = body[0]` length-prefixed
          (u2) inner packets; 0xad wraps `len = u2 @ body[0..2]`; atomic opcodes include
          0x04 (spawn/ign), 0xdb (uid binding), 0xc1 (41B kinematics), 0x9b (32B anchor),
          0x06 (hit), 0x08 (kill), 0x0e/0x0f (entity props incl. 0x0103 held item & 0x01d4 spawn),
          0x10 (match props), 0x15/0x19/0x3a/0x81 (utility projectiles & drones),
          0x3e (loadout presets), 0x7c (Hardpoint hill), 0x7b (round summary marker).

  proto_message:
    seq:
      - id: fields
        type: proto_field
        repeat: eos

  proto_field:
    seq:
      - id: tag
        type: vlq_varint
      - id: value_varint
        type: vlq_varint
        if: wire_type == 0
      - id: value_fixed64
        type: u8
        if: wire_type == 1
      - id: len_delimited
        type: proto_bytes
        if: wire_type == 2
      - id: value_fixed32
        type: u4
        if: wire_type == 5
    instances:
      field_number:
        value: tag.value >> 3
      wire_type:
        value: tag.value & 0x07

  proto_bytes:
    seq:
      - id: length
        type: vlq_varint
      - id: data
        size: length.value

  vlq_varint:
    seq:
      - id: groups
        type: vlq_group
        repeat: until
        repeat-until: not _.has_next
    instances:
      value:
        value: >-
          (groups[0].b & 0x7f)
          + (groups.size > 1 ? ((groups[1].b & 0x7f) << 7) : 0)
          + (groups.size > 2 ? ((groups[2].b & 0x7f) << 14) : 0)
          + (groups.size > 3 ? ((groups[3].b & 0x7f) << 21) : 0)
          + (groups.size > 4 ? ((groups[4].b & 0x7f) << 28) : 0)
          + (groups.size > 5 ? ((groups[5].b & 0x7f) << 35) : 0)
          + (groups.size > 6 ? ((groups[6].b & 0x7f) << 42) : 0)
          + (groups.size > 7 ? ((groups[7].b & 0x7f) << 49) : 0)
          + (groups.size > 8 ? ((groups[8].b & 0x7f) << 56) : 0)

  vlq_group:
    seq:
      - id: b
        type: u1
    instances:
      has_next:
        value: (b & 0x80) != 0
