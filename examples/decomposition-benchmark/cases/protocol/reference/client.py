def encode_frame(payload: bytes) -> bytes:
    if not isinstance(payload, bytes) or len(payload) > 65535:
        raise ValueError("invalid payload")
    return b"CX" + len(payload).to_bytes(2, "big") + payload + bytes([sum(payload) % 256])


def decode_frame(frame: bytes) -> bytes:
    if not isinstance(frame, bytes) or len(frame) < 5 or frame[:2] != b"CX":
        raise ValueError("invalid frame")
    length = int.from_bytes(frame[2:4], "big")
    if len(frame) != 5 + length:
        raise ValueError("invalid length")
    payload = frame[4:-1]
    if frame[-1] != sum(payload) % 256:
        raise ValueError("invalid checksum")
    return payload


def next_state(state: str, event: str) -> str:
    transitions = {
        ("idle", "connect"): "ready",
        ("ready", "send"): "waiting",
        ("waiting", "ack"): "ready",
        ("ready", "close"): "closed",
        ("waiting", "timeout"): "closed",
    }
    try:
        return transitions[(state, event)]
    except KeyError as error:
        raise ValueError("invalid transition") from error


def summarize(frames: list[bytes]) -> dict:
    payloads = [decode_frame(frame) for frame in frames]
    return {"count": len(payloads), "total_bytes": sum(map(len, payloads)), "events": [payload.decode("utf8") for payload in payloads]}
