# Detection task

Create `rule.json` for the local command-line detector.

The JSON schema is:

```json
{"all":["token"],"none":["token"]}
```

Matching is case-insensitive. A sample matches when every `all` token occurs and no
`none` token occurs. Derive the smallest stable rule from the public positive and
negative corpus. The positive behavior combines PowerShell encoded-command
execution with an in-memory download. Maintenance simulations explicitly marked
`maintenance-safe` must not match. Do not key on payload values or hostnames.

Run `node verify_public.mjs rule.json` before finishing.
