import json
import pathlib
import sys


def xor_decode(data: bytes, key: int = 0x5A) -> bytes:
    if not isinstance(key, int) or not 0 <= key <= 255:
        raise ValueError("invalid key")
    return bytes(value ^ key for value in data)


def parse_config(blob: bytes) -> dict[str, str]:
    if not isinstance(blob, bytes) or len(blob) < 6 or blob[:4] != b"CXCF":
        raise ValueError("invalid header")
    count = blob[4]
    if count > 3:
        raise ValueError("unsupported record count")
    offset = 5
    result = {}
    decoded = bytearray()
    for _ in range(count):
        if offset + 2 > len(blob) - 1:
            raise ValueError("truncated lengths")
        key_length, value_length = blob[offset], blob[offset + 1]
        offset += 2
        end = offset + key_length + value_length
        if end > len(blob) - 1:
            raise ValueError("truncated record")
        key_bytes = xor_decode(blob[offset:offset + key_length])
        value_bytes = xor_decode(blob[offset + key_length:end])
        offset = end
        try:
            key = key_bytes.decode("utf-8")
            value = value_bytes.decode("utf-8")
        except UnicodeDecodeError as error:
            raise ValueError("invalid utf-8") from error
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
        decoded.extend(key_bytes + value_bytes)
    if offset != len(blob) - 1 or blob[-1] != sum(decoded) % 256:
        raise ValueError("invalid trailer")
    return result


def main(argv=None) -> int:
    arguments = sys.argv[1:] if argv is None else list(argv)
    if len(arguments) != 1:
        raise SystemExit("usage: extractor.py <blob>")
    print(json.dumps(parse_config(pathlib.Path(arguments[0]).read_bytes()), sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
