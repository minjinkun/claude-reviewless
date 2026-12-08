# Output interface

Define `main(argv=None) -> int`. Assume `parse_config` is already defined earlier
in the module. Read exactly one blob path from argv, print the parsed mapping as
JSON with sorted keys, and return zero. Wrong argument count raises `SystemExit`.
Add the conventional `if __name__ == "__main__"` entry point.
