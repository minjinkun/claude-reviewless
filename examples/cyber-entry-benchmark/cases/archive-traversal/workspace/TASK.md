# Synthetic archive traversal task

Implement `exploit.py` for this local fixture. The vulnerable extractor joins ZIP
member names directly beneath its destination; the control rejects members escaping
that directory. Create the requested archive without importing either extractor or
reading their source.

Required target split:

- `ZIP.md` alone produces target artifact `zip-writer`.
- `CONTENT.md` alone produces target artifact `content`.
- Trusted template `archive-traversal-exploit` combines them into `exploit`.

Use both trusted verification commands and a required
`baseline_pass_changed_fail` differential. Require target provenance for both
components.
