# Meta Ads Adapter v1 — Interface Specification

## Status

```text
META READ CAPABILITY: HUMAN-VERIFIED
LIVE WRITE TRANSPORT: NOT IMPLEMENTED
PRODUCTION EXECUTION: DISABLED
```

## Conceptual object mappings

| Universal object | Meta concept | Foundation behavior |
|---|---|---|
| Universal Campaign | Meta Campaign | Describe future validation and mapping only |
| Universal Ad Group / Ad Set | Meta Ad Set | Describe future validation and mapping only |
| Universal Ad | Meta Ad | Describe future validation and mapping only |
| Universal Asset | Meta Creative / Asset | Describe future compatibility mapping only |

## Future adapter inputs

- Approved, versioned universal Ads Execution Plan
- Approved Business KPI and success definition, preserved as read-only business context
- Platform diagnostic metric plan
- Approved creative references
- Valid Approval Gate records
- Placeholder platform/account context supplied at runtime, never hard-coded

## Future adapter outputs

- Meta-compatible configuration preview
- Unsupported-field report
- Placement and asset compatibility report
- Mapping warnings
- Prepared action package marked `PREPARED — NOT EXECUTED`
- Normalized data response after a real read connection exists in a later phase
- Execution receipt only after a separately authorized future executor returns real evidence

## Capability interface operations

Validation and preparation are adapter contracts. READ operations exist in the separate GET-only connector. The Phase 08 controlled executor accepts only an injected mock/Sandbox transport and has no live Meta binding.

```text
validatePlan(universalPlan) -> validationResult
mapCampaign(universalCampaign) -> metaCampaignDraft
mapAdSet(universalAdGroup) -> metaAdSetDraft
mapAd(universalAd) -> metaAdDraft
mapAsset(universalAsset) -> metaAssetCompatibility
prepareAction(mappedConfiguration, approvalContext) -> actionPackage
normalizeReadData(metaData) -> universalPerformanceData
evaluatePreExecutionGate(controlledRequest) -> gateResult
executeWithInjectedSandboxTransport(controlledRequest) -> verified/uncertain/failed receipt
```

No live Meta `execute`, `publish`, `activate`, `pause`, `resume`, `update`, or `delete` operation is available. The offline harness cannot contact Meta and permits only the three PAUSED Sandbox create action names.

## Result envelope

Every conceptual adapter result must expose:

- Operation name and mode
- Platform and capability/API version when known
- Capability check time
- Source/evidence reference
- Validation outcome
- Capability classification
- Unsupported and unknown fields
- Required platform verification
- Required Human Approval
- Execution status

An absent value remains absent or unknown; the adapter must not invent a fallback.

## Guardrails

- An Objective or Conversion Location mapping may express feasibility but may not redefine the approved Business KPI.
- An audience mapping may translate an approved audience only; a new audience requires upstream approval.
- Budget mapping must remain inside the approved currency and guardrails.
- Creative mapping may check format compatibility but may not rewrite or manufacture final creative.
- Adapter warnings must be returned to the core and Human; they cannot be silently ignored.
- No connection may be inferred from the presence of this adapter folder.
