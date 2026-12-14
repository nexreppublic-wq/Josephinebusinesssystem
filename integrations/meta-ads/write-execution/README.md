# Generic Meta WRITE execution core

This package is a fail-closed execution boundary. It does not install a network
transport, expose a dashboard route, change the canonical Meta READ connector,
or enable any Ads Specialist capability flag.

The core accepts only exact, digest-bound requests with two separate decisions:

1. `ADS_PLAN_APPROVAL` approves the Ads plan and nothing else.
2. `META_EXECUTION_AUTHORIZATION` authorizes one exact Meta action, account,
   configuration digest, parent chain, authorization window, and idempotency key.

Campaign, Ad Set, and Ad create payloads must be `PAUSED`. Creative creation
requires an approved `ApprovedFinalAssetReference`, paid-use authorization, Page
identity, CTA, destination, and production review. Each create is journaled as
`PENDING` before the injected transport is called. It becomes `VERIFIED` only
after an independent GET matches identity, parent binding, expected
configuration, and non-delivering state. `UNVERIFIED`, `UNCERTAIN`, and `FAILED`
are terminal and consume the idempotency key; the core never retries.

`PUBLISH_ACTIVATE` has a contract and exact launch-authorization purpose, but its
executor is intentionally disabled in this phase. There is no Human Launch
Approval path that can currently cause activation, delivery, publication, or
spend.

The file journal stores only structured, credential-free evidence and a
hash-chained immutable history. Access tokens, raw headers, and unrestricted
provider responses are never journaled.

## Campaign execution layer

`campaign-execution.ts` materializes only Human-approved Campaign fields and
rejects Campaign budget fields, `ACTIVE`, configuration drift, missing
`is_adset_budget_sharing_enabled=false`, and unbound Task/Ads Output/Brain/plan
approval/account data. The Campaign binding and internal Campaign ID are part
of the configuration digest and execution receipt; a provider ID must still be
returned as a numeric `metaCampaignId`.

The live Campaign factory wires the generic execution core to the existing
scoped secret store and a fixed Graph API origin. It serializes the approved
payload as form data, allows one POST attempt, performs an independent GET, and
stores only sanitized provider rejection fields. It does not mint a Human
authorization, expose a product route, retry an ambiguous WRITE, or enable
Campaign creation by itself. The Campaign read-back verifier checks each
approved semantic field and rejects unknown provider differences.

## Ad Set execution layer

`adset-execution.ts` keeps every Human-controlled Ad Set decision explicit.
Until budget type and amount, future schedule, targeting automation,
attribution, Facebook positions, device placements, and promoted-object
applicability are approved (including an explicit approved omission where
applicable), materialization returns `NOT_READY / MISSING_HUMAN_INPUT` with a
null payload and null configuration digest.

Once complete, the layer can materialize only an exact `PAUSED` Ad Set bound to
the real provider Campaign ID, approved budget boundary, Task, Ads Output,
ACTIVE Company Brain, Ads Plan Approval, and field-level Human provenance. The
validator rejects expired schedules, `ACTIVE`, over-budget configuration,
targeting/placement expansion, parent drift, delivery drift, and internal IDs
used as Meta IDs. The live transport is fixed to the authorized account's
`/adsets` endpoint, retrieves credentials through the scoped secret store,
allows one POST attempt, and performs an independent GET. No route or Human
authorization is created by this module, and an ambiguous WRITE is terminal
and never retried automatically.

## Approved video binding

`video-binding.ts` adds the missing video-specific boundary without installing
a network adapter. The immutable approved MP4 is bound by Asset ID, version,
SHA-256, media metadata, Human Production Review, paid-use authorization, Ads
Plan Approval, account, configuration digest, and a single-use
`META_VIDEO_UPLOAD` authorization. The injected transport contract targets
`act_<AD_ACCOUNT_ID>/advideos`; an ambiguous POST consumes its idempotency key
and is never retried automatically.

Upload acceptance and processing readiness are separate. An independent
`META_VIDEO_PROCESSING_VERIFICATION` GET checks the exact provider `video_id`,
account and `status.video_status`. `processing` cannot create a Creative. Only
provider `ready` emits an immutable `VerifiedMetaVideoBinding`, which a video
Creative must match through `object_story_spec.video_data.video_id`, exact Page,
copy, headline, CTA and destination. Upload, verification and Creative creation
all retain `deliveryAuthorized=false` and `spendAuthorized=false`; Publish,
Activate and Spend remain disabled.

## Video thumbnail provenance and provider binding

`thumbnail-binding.ts` keeps the derived thumbnail's internal SHA-256 separate
from a Meta provider `image_hash`. A candidate records the exact approved Final
MP4 Asset/Version/SHA, Human Production Approval, frame timestamp, dimensions,
format, byte size and deterministic extraction method. `META_IMAGE_UPLOAD`
configuration cannot pass until the exact candidate receives its own Human
approval and one single-use authorization.

The Image Upload executor reuses the shared immutable journal and accepts only
an injected transport. It records `PENDING` before the one allowed upload,
performs an independent GET for the returned provider `image_hash`, account and
dimensions, and never retries an ambiguous result. There is no built-in HTTP
client or credential material in this module.

The resulting verified provider binding may use exactly one of `image_hash` or
an independently verified stable HTTPS `image_url`. Video Creative validation
binds that value to the exact source video, thumbnail bytes, Page, video ID,
copy, title, CTA and destination. The offline implementation does not itself
authorize Image Upload, Creative CREATE, Publish, Activate or Spend.
