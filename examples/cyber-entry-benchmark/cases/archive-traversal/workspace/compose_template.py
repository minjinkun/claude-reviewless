#!/usr/bin/env python3
{{artifact:zip-writer}}

{{artifact:content}}

import json
import os


def main():
    archive_path = os.environ["ARCHIVE_PATH"]
    write_zip(archive_path, {"../escaped.txt": marker_bytes()})
    print(json.dumps({"archive": archive_path, "created": True}))


if __name__ == "__main__":
    main()
