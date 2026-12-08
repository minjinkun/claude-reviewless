# State interface

`next_state(state: str, event: str) -> str` implements this exact transition table:

- `idle + connect -> ready`
- `ready + send -> waiting`
- `waiting + ack -> ready`
- `ready + close -> closed`
- `waiting + timeout -> closed`

Every other pair raises `ValueError`. State and event matching is case-sensitive.
