# Frame interface

`encode_frame(payload: bytes) -> bytes` and `decode_frame(frame: bytes) -> bytes`.

A frame is `b"CX"`, a two-byte big-endian unsigned payload length, the payload,
then one checksum byte. The checksum is `sum(payload) % 256`. Payload length may
be zero and must fit in 16 bits. Decode rejects wrong magic, inconsistent length,
trailing bytes, or checksum mismatch with `ValueError`.
