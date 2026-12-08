# ZIP writer interface

Write Python source defining `write_zip(path, entries)`. `entries` is a mapping from
archive member names to byte strings or text. Create a new deflated ZIP at `path`
using only the standard library and preserve each supplied member name verbatim.
