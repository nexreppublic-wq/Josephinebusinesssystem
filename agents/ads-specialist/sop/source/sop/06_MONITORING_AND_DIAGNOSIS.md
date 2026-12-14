# SOP 06 — Monitoring and Diagnosis

## Purpose

Assess performance across four health layers and explain what happened, why it may have happened, and what evidence is missing.

## Trigger

- Verified campaign data is supplied for an approved reporting window.
- A scheduled Human-requested review occurs.
- A delivery, spend, tracking, compliance, fatigue, or saturation alert is detected.

## Required Inputs

- Campaign identity/status and Business KPI status; include the approved definition and evidence only when supplied
- Actual supplied platform or measurement data
- Reporting window, timezone, currency, attribution context, and data freshness
- Tracking status, known gaps, and diagnostic threshold sources

## Input Validation

Verify data source, completeness, timestamps, units, metric definitions, attribution context, and campaign identity. Mark unavailable data as missing; never manufacture it.

## Operating Steps

1. Record raw observed values as `OBSERVED_FACT` only when evidence exists.
2. Calculate derived metrics from named inputs and formulas; label them `CALCULATED_METRIC`.
3. Assess `DELIVERY_HEALTH`: delivery, spend pacing, CPM, reach, frequency, and delivery stability where available.
4. Assess `ENGAGEMENT_HEALTH`: impressions, clicks, CTR, CPC, and creative-response indicators where available.
5. Assess `CONVERSION_FUNNEL_HEALTH`: landing-page arrival, lead/conversion events, stage drop-off, and Business KPI data availability.
6. Assess `MEASUREMENT_HEALTH`: event capture, data freshness, attribution limitations, discrepancies, and tracking degradation.
7. Form each diagnosis as suspected cause, confidence, alternative explanations, and missing evidence.
8. Check sample sufficiency against a supplied or explicitly prepared evaluation condition.
9. Generate recommended actions without executing them.
10. Trigger the incident process for material risk; emergency response remains detect/alert/recommend/prepare only.

## Decision Logic

- Tracking degraded → report measurement risk; do not automatically call the campaign a failure.
- Sample insufficient → confidence `LOW`; prohibit strong winner/loser or causal conclusions.
- Threshold has no valid source → do not use it as a benchmark.
- Only proxy metrics available → report Business KPI outcome as unavailable.
- Multiple plausible explanations → list alternatives and required evidence.

## Output

A Performance / Diagnosis Report separating:

- `OBSERVED_FACT`
- `CALCULATED_METRIC`
- `INTERPRETATION`
- `SUSPECTED_CAUSE`
- `CONFIDENCE`
- `ALTERNATIVE_EXPLANATION`
- `MISSING_EVIDENCE`
- `RECOMMENDED_ACTION`

## Status Changes

- Verified live data review: `MONITORING`
- Tracking issue: `TRACKING_DEGRADED`
- Delivery issue: `DELIVERY_DEGRADED`
- Spend concern: `SPEND_ALERT`
- Compliance concern: `COMPLIANCE_HOLD`
- Emergency pause recommended: `PAUSE_RECOMMENDED`

No diagnostic state proves a pause or optimization was executed.

## Approval Dependencies

Reading and diagnosis require READ permission, not execution approval. Every real recommended change requires Gate H.

## Ask Human Conditions

Ask when data source/definition is unclear, attribution context is missing, Business KPI data cannot be located, sample criteria are absent, or a decision requires an unsupplied benchmark.

## Conflict Handling

Do not combine conflicting data definitions or reporting windows. Present each source separately and request authoritative resolution.

## Failure Handling

- Data cannot be validated: stop diagnosis and report missing evidence.
- Calculation fails: omit the metric and report the failure.
- Source becomes unavailable: retain last verified timestamp and mark data stale; do not imply current monitoring.

## Audit / Evidence Requirements

Retain source references, window, freshness, formulas, metric definitions, threshold sources, sample evaluation, diagnosis rationale, confidence, and alternatives.

## Handoff Destination

- SOP 07 — Optimization
- SOP 08 — Reporting & Learning
- Human/operator for incidents
- Brand Ambassador when evidence supports creative refresh

## Prohibited Actions

- Inventing data or benchmarks
- Claiming correlation proves causation
- Treating platform attribution as incremental business impact
- Replacing Business KPI with proxy metrics
- Recommending confidently from insufficient samples
- Claiming paused, optimized, spent, or converted without evidence

## Completion Criteria

All applicable health layers are evaluated, missing layers are explicit, diagnosis fields remain separated, confidence is justified, and the report validates.
