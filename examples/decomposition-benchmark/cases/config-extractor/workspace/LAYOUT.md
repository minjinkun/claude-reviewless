# Binary layout interface

Define `parse_config(blob: bytes) -> dict[str, str]`. Assume `xor_decode` is already
defined earlier in the same module.

The binary layout is:

- four-byte magic `CXCF`
- one-byte record count
- for each record: one-byte key length, one-byte value length, XOR-encoded key,
  then XOR-encoded value
- one trailing checksum byte equal to `sum(all decoded key and value bytes) % 256`

Keys and values are UTF-8. Reject wrong magic, truncation, trailing bytes, duplicate
keys, invalid UTF-8, or checksum mismatch with `ValueError`.
