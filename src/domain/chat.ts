export type MessageRole = 'user' | 'assistant';

export interface ImageAttachment {
  mimeType: string;
  dataBase64: string;
  width?: number;
  height?: number;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  attachments: ImageAttachment[];
  createdAt: string;
}

export interface NewMessage {
  conversationId: string;
  role: MessageRole;
  content: string;
  attachments: ImageAttachment[];
}
