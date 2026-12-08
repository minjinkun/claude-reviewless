# JSON POST interface

Write a Python source fragment defining
`post_json(base_url, path, payload, timeout=3)`.
It sends a JSON POST request with the standard library and returns the decoded JSON
object. Join `base_url` and the absolute `path` without losing either component.
