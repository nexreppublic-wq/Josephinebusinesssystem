import { z } from "zod";
import { LocalSalesPreviewRuntime } from "./local-preview-runtime.js";

const baseCommandSchema = z.object({
  conversationId: z.string().min(1),
  expectedRevision: z.number().int().nonnegative(),
});

const returnCommandSchema = baseCommandSchema.extend({ reason: z.string().trim().min(1).max(500) });

export class SalesCommandError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class SalesCommandBridge {
  constructor(private readonly preview: LocalSalesPreviewRuntime) {}

  async takeover(input: unknown) {
    const parsed = baseCommandSchema.safeParse(input);
    if (!parsed.success) throw new SalesCommandError(400, "INVALID_COMMAND", "Takeover command is invalid.");
    const resolved = await this.preview.findByConversationId(parsed.data.conversationId);
    if (!resolved) throw new SalesCommandError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
    const state = resolved.inspection.state;
    if (state.revision !== parsed.data.expectedRevision) {
      throw new SalesCommandError(409, "STALE_REVISION", "Conversation changed. Refresh before taking over.");
    }
    if (state.owner_mode !== "WAITING_HUMAN") {
      throw new SalesCommandError(409, "TAKEOVER_NOT_ALLOWED", "This conversation is not waiting for a human.");
    }
    const changed=await this.preview.acceptHandoff(resolved.externalContactId, parsed.data.expectedRevision);
    if(!changed?.changed)throw new SalesCommandError(409,"TAKEOVER_REJECTED",`Takeover rejected: ${changed?.reason??"UNKNOWN"}`);
    return (await this.preview.findByConversationId(parsed.data.conversationId))?.inspection;
  }

  async returnToAi(input: unknown) {
    const parsed = returnCommandSchema.safeParse(input);
    if (!parsed.success) throw new SalesCommandError(400, "INVALID_COMMAND", "A return reason is required.");
    const resolved = await this.preview.findByConversationId(parsed.data.conversationId);
    if (!resolved) throw new SalesCommandError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
    const state = resolved.inspection.state;
    if (state.revision !== parsed.data.expectedRevision) {
      throw new SalesCommandError(409, "STALE_REVISION", "Conversation changed. Refresh before returning it to AI.");
    }
    if (state.owner_mode !== "HUMAN") {
      throw new SalesCommandError(409, "RETURN_NOT_ALLOWED", "Only a human-owned conversation can return to AI.");
    }
    const changed=await this.preview.returnToAi(resolved.externalContactId, parsed.data.expectedRevision, parsed.data.reason);
    if(!changed?.changed)throw new SalesCommandError(409,"RETURN_REJECTED",`Return rejected: ${changed?.reason??"UNKNOWN"}`);
    return (await this.preview.findByConversationId(parsed.data.conversationId))?.inspection;
  }
}
