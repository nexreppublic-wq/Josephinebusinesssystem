import type { ConversationV1 } from "../../../schemas/conversation/v1/conversation.schema.js";
import type { MessageV1 } from "../../../schemas/conversation/v1/message.schema.js";

export interface ConversationService {
  getConversation(conversationId: string): Promise<ConversationV1>;
  saveConversation(conversation: ConversationV1): Promise<void>;
  listMessages(conversationId: string): Promise<readonly MessageV1[]>;
  appendMessage(message: MessageV1): Promise<void>;
}

