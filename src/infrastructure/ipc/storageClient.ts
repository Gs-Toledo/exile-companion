import { invoke } from '@tauri-apps/api/core';
import type { ConversationSummary, NewMessage, StoredMessage } from '../../domain/chat';
import type { StoragePort } from '../../domain/ports';
import type { AppSettings } from '../../domain/settings';

export class TauriStorageClient implements StoragePort {
  getSettings(): Promise<AppSettings> {
    return invoke<AppSettings>('get_settings');
  }

  updateSettings(settings: AppSettings): Promise<void> {
    return invoke<void>('update_settings', { settings });
  }

  listConversations(): Promise<ConversationSummary[]> {
    return invoke<ConversationSummary[]>('list_conversations');
  }

  createConversation(title: string): Promise<ConversationSummary> {
    return invoke<ConversationSummary>('create_conversation', { title });
  }

  getMessages(conversationId: string): Promise<StoredMessage[]> {
    return invoke<StoredMessage[]>('get_messages', { conversationId });
  }

  saveMessage(message: NewMessage): Promise<StoredMessage> {
    return invoke<StoredMessage>('save_message', { message });
  }

  deleteConversation(conversationId: string): Promise<void> {
    return invoke<void>('delete_conversation', { conversationId });
  }
}
