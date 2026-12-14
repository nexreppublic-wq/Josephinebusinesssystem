# Workflow Engine V1

Implements the approved Marketing → Brand → Ads workflow with persisted state, Human Approval Gates, role ownership, generic Handoffs, idempotency and recovery.

The engine depends only on `AgentAdapter`; Phase 03 supplies Fake Adapters and contains no AI model or advertising platform integration. Sales Consultant is not part of executable workflow definitions.

