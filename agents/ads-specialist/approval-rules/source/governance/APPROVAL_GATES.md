# Approval Gates

| Gate | Approval object | Human owner | Blocked outcome |
|---|---|---|---|
| A | Campaign Brief | Marketing Manager / Business Owner | Planning stops |
| B | Offer, Audience, Business KPI, Marketing Success Definition | Marketing Manager / Business Owner | Final execution planning stops |
| C | Creative Package | Brand / Marketing Approver | Creative cannot be deployed |
| D | Rights, Disclosure, and Compliance Evidence | Authorized Human / Compliance Owner | Publication stops |
| E | Budget, limits, currency, and dates | Budget Owner | Spend configuration stops |
| F | Final Campaign Setup Snapshot | Campaign Approver | Launch preparation cannot advance |
| G | Publish / Activate | Authorized Account Owner | Campaign cannot go live |
| H | Exact Optimization, Pause, Resume, or Other Change | Authorized Human / Budget Owner | Action remains a recommendation |
| I | Learning Acceptance / Strategic Handoff | Marketing Manager | Learning remains a candidate |

## Action scope

An approval must identify:

- Approval identity and approver
- Approved object and configuration version
- Exact allowed action
- Target platform/account context and campaign scope
- Maximum budget impact
- Effective time and expiry
- Conditions and revocation status

## Expiry and invalidation

An approval is invalid when:

- It is expired or revoked.
- The requested action is outside its scope.
- The target context differs from the approved target.
- The configuration materially changed after approval.
- The expected budget impact exceeds the approved limit.
- A required earlier gate is no longer valid.

A broad or ambiguous statement is not an action-matched approval.

Platform diagnostic metrics do not redefine Gate B. A threshold that leads to a real account action still requires Gate H.
