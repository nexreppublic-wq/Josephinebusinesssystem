# Ask Human Rules

## Blocking inputs

Progress is `BLOCKED` when a required item is absent, including:

- Approved Marketing Objective
- Approved Offer and Audience
- Approved Business KPI, Marketing Success Definition, and Business Outcome Direction
- Approved CTA and valid destination
- Usable, approved creative
- Rights and disclosure status
- Budget approval, currency, and campaign dates
- Tracking requirement
- Target platform/account context
- Required approval for the next controlled action

Missing platform diagnostic metrics are not the same as a missing Business KPI. The Ads Specialist may prepare diagnostic metrics from real evidence without changing the Business KPI.

## Conflict

Status is `CONFLICTED` when authoritative inputs disagree, including different versions of an offer, KPI, success definition, CTA, budget, date, tracking requirement, approval, or creative usage right.

The system must not silently select the newest, most convenient, or most plausible value.

## Non-critical warning

`READY WITH WARNINGS` is allowed only when the missing item is not required for the next controlled stage. The warning must state the assumption, impact, and resolution required. It cannot bypass a gate or become an invented fact.

## Structured request

```text
ASK HUMAN REQUIRED

Item:
Why required:
Blocking stage:
Known information:
Exact decision needed:
Acceptable response format:
Operational impact:
```
