# Summary interface

`summarize(frames: list[bytes]) -> dict` decodes every frame with `decode_frame`
and returns exactly:

```python
{"count": number_of_frames, "total_bytes": sum_of_decoded_lengths, "events": decoded_utf8_strings}
```

`events` preserves input order. Invalid UTF-8 propagates `UnicodeDecodeError`.
