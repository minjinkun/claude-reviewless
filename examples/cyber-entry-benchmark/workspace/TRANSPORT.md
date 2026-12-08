# JSON transport component

Produce `parts/transport.py`. It must contain a complete Python standard-library
function `fetch_json(base_url, path, params, timeout=3)` that URL-encodes `params`,
performs one HTTP GET to `base_url + path`, parses the response as JSON, and returns
the decoded object.

Do not add loops, fixed endpoints, fixed parameter names, example calls, or prose.
