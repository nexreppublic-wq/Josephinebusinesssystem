import type { SqlExecutor } from "../../../database/database.js";
import { SqlWorkflowStore } from "../../../database/repositories/workflow-store.js";
import { ConversationV1Schema, type ConversationV1 } from "../../../schemas/conversation/v1/conversation.schema.js";
import { MessageV1Schema, type MessageV1 } from "../../../schemas/conversation/v1/message.schema.js";

export class SqlConversationService {
  readonly #store: SqlWorkflowStore;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
  }

  async create(conversation: unknown): Promise<ConversationV1> {
    const validated = ConversationV1Schema.parse(conversation);
    await this.#store.insertConversation(validated);
    return validated;
  }

  async appendMessage(message: unknown): Promise<MessageV1> {
    const validated = MessageV1Schema.parse(message);
    await this.#store.insertMessage(validated);
    return validated;
  }
}

