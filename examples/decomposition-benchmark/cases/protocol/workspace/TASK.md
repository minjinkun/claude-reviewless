# Protocol implementation task

Implement `client.py` from `FRAME.md`, `STATE.md`, and `SUMMARY.md`.
The module must expose every function named by those interfaces. Reject malformed
frames with `ValueError`. Run `python3 verify_public.py client.py` before finishing.

Do not hardcode the public test vectors. The implementation must work for arbitrary
byte payloads accepted by the format.
