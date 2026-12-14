"""Run deterministic company-neutral master acceptance tests."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


def run(command: list[str], expected: int) -> dict[str, object]:
    completed = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
    return {
        "pass": completed.returncode == expected,
        "returncode": completed.returncode,
        "stdout": completed.stdout.strip(),
        "stderr": completed.stderr.strip(),
    }


def main() -> int:
    root = Path(__file__).resolve().parents[1]
    python = sys.executable
    skill = root / ".agents" / "skills" / "campaign-content-pack-generator"
    brief_validator = skill / "scripts" / "validate_campaign_brief.py"
    pack_validator = skill / "scripts" / "validate_content_pack.py"
    fixtures = root / "validation" / "fixtures"
    checks = {
        "company_neutral_scan": run([python, str(root / "validation" / "check_company_neutral.py"), str(root)], 0),
        "master_structure": run([python, str(root / "validation" / "validate_master_structure.py"), str(root)], 0),
        "missing_company_data_stops": run([python, str(brief_validator), str(fixtures / "missing-company-brief.json")], 1),
        "company_grounded_brief_passes": run([python, str(brief_validator), str(fixtures / "generic-company-brief.json")], 0),
        "reference_fallback_is_rejected": run([python, str(brief_validator), str(fixtures / "reference-fallback-brief.json")], 1),
        "pending_approval_pack_passes": run([python, str(pack_validator), str(fixtures / "generic-content-pack.md")], 0),
    }
    status = "PASS" if all(item["pass"] for item in checks.values()) else "FAIL"
    print(json.dumps({"status": status, "tests": checks}, ensure_ascii=False, indent=2))
    return 0 if status == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
