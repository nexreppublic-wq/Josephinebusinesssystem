"""Validate required sections and the human Approval Gate."""

from __future__ import annotations

import json
import sys
from pathlib import Path

SECTIONS = [f"## {n}." for n in range(1, 12)]
REQUIRED = [
    "Content Status: Draft Completed",
    "Approval Status: Pending Approval",
    "Publishing: Not authorized",
    "reference fallback not used",
]
FORBIDDEN = [
    "Approval Status: Approved",
    "Approved for Publishing",
    "Publishing: Published",
]


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: validate_content_pack.py PACK.md", file=sys.stderr)
        return 2
    text = Path(sys.argv[1]).read_text(encoding="utf-8")
    errors = [section for section in SECTIONS if section not in text]
    errors += [value for value in REQUIRED if value not in text]
    errors += [f"forbidden:{value}" for value in FORBIDDEN if value in text]
    status = "Validation Failed" if errors else "Validation Passed"
    print(json.dumps({"status": status, "errors": errors, "approval": "Pending Approval"}, ensure_ascii=False))
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())

