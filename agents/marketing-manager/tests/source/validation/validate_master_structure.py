"""Validate the required company-neutral master structure and core contracts."""

from __future__ import annotations

import json
import sys
from pathlib import Path


def main() -> int:
    root = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]).resolve()
    required_files = [
        "MASTER-TEMPLATE-ARCHITECTURE.md",
        "core/OPERATING-MANUAL-v1.0.md",
        "core/MARKETING-STRATEGY-ACTION-PLAN-WORKFLOW.md",
        "core/CAMPAIGN-PLANNING-STANDARD.md",
        "core/AI-EMPLOYEE-COLLABORATION.md",
        "core/APPROVAL-GATE.md",
        "core/COMPLETION-GATE.md",
        "customization/COMPANY-CUSTOMIZATION-VARIABLES.json",
        "customization/MISSING-INPUT-RULES.md",
        "campaign/CAMPAIGN-BRIEF-TEMPLATE.json",
        "templates/MARKETING-STRATEGY-ACTION-PLAN-TEMPLATE.md",
        "templates/CONTENT-DIRECTION-TEMPLATE.md",
        "templates/AI-EMPLOYEE-TASK-BRIEF-TEMPLATE.md",
        "templates/KPI-PLAN-TEMPLATE.md",
        ".agents/skills/marketing-strategy-action-plan/SKILL.md",
        ".agents/skills/campaign-content-pack-generator/SKILL.md",
        "tools/OPTIONAL-TOOLS-REGISTRY.md",
        "dashboard/DASHBOARD-SCHEMA.json",
        "dashboard/DASHBOARD-UPDATE-CHECK.md",
        "deployment/INSTALLATION-SETUP-FLOW.md",
        "validation/CROSS-INDUSTRY-AUDIT.md",
    ]
    errors = [f"missing:{item}" for item in required_files if not (root / item).is_file()]

    manual = (root / "core" / "OPERATING-MANUAL-v1.0.md").read_text(encoding="utf-8")
    for section in (
        "Marketing Goal",
        "Current Situation",
        "Key Problem / Opportunity",
        "Marketing Strategy",
        "Priority Actions",
        "Content Direction",
        "Campaign Direction",
        "KPI",
        "Human Approval Required",
        "Next Action",
    ):
        if section not in manual:
            errors.append(f"operating_manual_missing:{section}")

    collaboration = (root / "core" / "AI-EMPLOYEE-COLLABORATION.md").read_text(encoding="utf-8")
    for role in ("AI Marketing Manager", "AI Brand Ambassador", "AI Ads Specialist", "AI Sales Consultant"):
        if role not in collaboration:
            errors.append(f"collaboration_missing:{role}")

    variables = json.loads((root / "customization" / "COMPANY-CUSTOMIZATION-VARIABLES.json").read_text(encoding="utf-8"))
    if variables.get("reference_implementation_fallback") != "prohibited":
        errors.append("reference_fallback_not_prohibited")
    optional = variables.get("optional_capabilities", {})
    for capability in ("dashboard", "advertising_read_only", "content_pack_generator"):
        if optional.get(capability, {}).get("enabled") is not False:
            errors.append(f"optional_capability_not_disabled:{capability}")

    dashboard = json.loads((root / "dashboard" / "DASHBOARD-SCHEMA.json").read_text(encoding="utf-8"))
    for field in (
        "current_goal",
        "current_campaign",
        "this_week_priorities",
        "key_metrics",
        "content_campaign_status",
        "pending_approval",
        "issues_risks",
        "ai_recommendations",
    ):
        if field not in dashboard:
            errors.append(f"dashboard_missing:{field}")

    result = {"status": "PASS" if not errors else "FAIL", "errors": errors}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
