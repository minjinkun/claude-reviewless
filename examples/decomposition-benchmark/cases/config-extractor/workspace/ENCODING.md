# Encoding interface

Define `xor_decode(data: bytes, key: int = 0x5A) -> bytes`. It XORs every input
byte with the one-byte key. Reject keys outside `0..255` with `ValueError`.
