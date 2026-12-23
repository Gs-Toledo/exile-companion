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

export type CitationSourceType = 'rag' | 'web';

export interface MessageCitation {
  sourceType: CitationSourceType;
  title: string;
  url: string | null;
  category?: string | null;
}

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  attachments: ImageAttachment[];
  citations: MessageCitation[];
  createdAt: string;
}

export interface NewMessage {
  conversationId: string;
  role: MessageRole;
  content: string;
  attachments: ImageAttachment[];
  citations?: MessageCitation[];
}
