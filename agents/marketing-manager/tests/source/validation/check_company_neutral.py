"""Fail when the master contains forbidden company data or credentials."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

TEXT_SUFFIXES = {".md", ".json", ".yaml", ".yml", ".py", ".txt"}
FORBIDDEN_FILE_NAMES = {".env", ".env.local", ".env.production", "secrets.json"}


def main() -> int:
    root = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    pattern_file = root / "validation" / "FORBIDDEN-COMPANY-DATA-PATTERNS.txt"
    patterns = [
        re.compile(line.strip(), re.IGNORECASE)
        for line in pattern_file.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    findings: list[dict[str, object]] = []
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        if path.name.lower() in FORBIDDEN_FILE_NAMES:
            findings.append({"file": str(path.relative_to(root)), "pattern": "forbidden secret file", "offset": 0})
            continue
        if path.suffix.lower() not in TEXT_SUFFIXES or path == pattern_file:
            continue
        text = path.read_text(encoding="utf-8")
        for pattern in patterns:
            match = pattern.search(text)
            if match:
                findings.append({"file": str(path.relative_to(root)), "pattern": pattern.pattern, "offset": match.start()})
    result = {"status": "PASS" if not findings else "FAIL", "company_neutral": not findings, "findings": findings}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not findings else 1


if __name__ == "__main__":
    raise SystemExit(main())
