"""Validate a company-grounded Campaign Brief without accepting fallback data."""

from __future__ import annotations

import json
import sys
from pathlib import Path

PLACEHOLDERS = {"", "tbd", "todo", "unknown", "待更新", "pending_update", "needs_human_confirmation", "null", "none"}
REQUIRED_TEXT = [
    "campaign_name",
    "campaign_type",
    "marketing_goal",
    "relationship_to_current_goal",
    "target_audience",
    "customer_journey_stage",
    "content_angle",
    "core_message",
    "cta_text",
    "cta_destination",
    "language",
    "claims_confirmation",
    "approval_owner",
]


def unresolved(value: object) -> bool:
    return not isinstance(value, str) or value.strip().lower() in PLACEHOLDERS


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: validate_campaign_brief.py BRIEF.json", file=sys.stderr)
        return 2
    data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    missing: list[str] = []
    checks = data.get("source_checks", {})
    for key in ("company_brain", "operating_sop", "current_campaign"):
        if checks.get(key) != "checked":
            missing.append(f"source_checks.{key}")
    if unresolved(checks.get("company_identity")):
        missing.append("source_checks.company_identity")
    if checks.get("reference_fallback_used") is not False:
        missing.append("source_checks.reference_fallback_used must be false")
    for key in REQUIRED_TEXT:
        if unresolved(data.get(key)):
            missing.append(key)
    if data.get("relationship_to_current_goal") not in {"replace", "support", "unrelated"}:
        missing.append("relationship_to_current_goal")
    for key in ("channels", "formats"):
        if not isinstance(data.get(key), list) or not data[key]:
            missing.append(key)
    for key in ("confirmed_claims", "prohibited_claims", "dependencies"):
        if not isinstance(data.get(key), list):
            missing.append(key)
    for parent, keys in {
        "offer": (
            "product_or_service",
            "price_or_no_public_price",
            "availability_or_no_limit",
            "commercial_terms_or_not_applicable",
        ),
        "schedule": (
            "date_or_not_applicable",
            "time_or_not_applicable",
            "location_or_not_applicable",
            "deadline_or_no_deadline",
        ),
        "brand_guidelines": ("tone", "visual", "asset_rule"),
    }.items():
        section = data.get(parent, {})
        for key in keys:
            if unresolved(section.get(key)):
                missing.append(f"{parent}.{key}")
    authorization = data.get("asset_authorization", {})
    if unresolved(authorization.get("status")):
        missing.append("asset_authorization.status")
    if not isinstance(authorization.get("assets"), list):
        missing.append("asset_authorization.assets")
    kpi = data.get("kpi", {})
    if unresolved(kpi.get("status")):
        missing.append("kpi.status")
    if not isinstance(kpi.get("definitions"), list) or not kpi["definitions"]:
        missing.append("kpi.definitions")
    if data.get("brief_status") != "Draft":
        missing.append("brief_status must be Draft")
    if data.get("external_execution") != "Not authorized":
        missing.append("external_execution must be Not authorized")
    if missing:
        print(json.dumps({"status": "Missing Input", "production": "Not started", "missing_fields": missing}, ensure_ascii=False))
        return 1
    print(json.dumps({"status": "Ready for Production", "company": checks["company_identity"], "campaign": data["campaign_name"]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
