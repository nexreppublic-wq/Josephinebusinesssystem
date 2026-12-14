import type { ConversationV1 } from "../../../schemas/conversation/v1/conversation.schema.js";
import type { MessageV1 } from "../../../schemas/conversation/v1/message.schema.js";

export interface ConversationRepository {
  findById(conversationId: string): Promise<ConversationV1 | null>;
  listByCampaign(campaignId: string): Promise<readonly ConversationV1[]>;
  save(conversation: ConversationV1): Promise<void>;
}

export interface MessageRepository {
  findById(messageId: string): Promise<MessageV1 | null>;
  listByConversation(conversationId: string): Promise<readonly MessageV1[]>;
  append(message: MessageV1): Promise<void>;
}

