import {
  ExternalLink,
  Minus,
  PanelRightClose,
  Plus,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { APP_NAME } from '../../domain/constants';
import type { ConversationSummary } from '../../domain/chat';
import type { LlmProvider } from '../../domain/llm';
import type { WindowMode } from '../../domain/settings';

export interface HeaderBarProps {
  windowMode: WindowMode;
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  activeProvider: LlmProvider | undefined;
  activeModel: string;
  onNewConversation: () => void;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onToggleWindowMode: () => void;
  onOpenSettings: () => void;
  onHideToTray: () => void;
}

export function HeaderBar({
  windowMode,
  conversations,
  activeConversationId,
  activeProvider,
  activeModel,
  onNewConversation,
  onSelectConversation,
  onDeleteConversation,
  onToggleWindowMode,
  onOpenSettings,
  onHideToTray,
}: HeaderBarProps) {
  const isDetached = windowMode === 'detached';

  return (
    <header className="flex flex-col gap-2 border-b border-obsidian-700 bg-obsidian-900/95 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-amber-gold-dim/70 bg-obsidian-850 text-amber-gold">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-wide text-parchment">
              {APP_NAME}
            </h1>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onToggleWindowMode}
            aria-label={isDetached ? 'Voltar ao overlay' : 'Soltar janela'}
            title={isDetached ? 'Voltar ao overlay' : 'Soltar janela'}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-obsidian-700 bg-obsidian-850 text-ash transition-colors hover:border-amber-gold-dim hover:text-amber-gold focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-gold"
          >
            {isDetached ? (
              <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Configurações"
            title="Configurações"
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-obsidian-700 bg-obsidian-850 text-ash transition-colors hover:border-amber-gold-dim hover:text-amber-gold focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-gold"
          >
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onHideToTray}
            aria-label="Minimizar para bandeja"
            title="Minimizar para bandeja"
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-obsidian-700 bg-obsidian-850 text-ash transition-colors hover:border-amber-gold-dim hover:text-amber-gold focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-gold"
          >
            <Minus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <select
            aria-label="Conversa ativa"
            value={activeConversationId ?? ''}
            onChange={(event) => {
              if (event.target.value) {
                onSelectConversation(event.target.value);
              }
            }}
            disabled={conversations.length === 0}
            className="min-w-0 flex-1 rounded border border-obsidian-700 bg-obsidian-850 px-2 py-1 text-xs text-parchment focus:border-amber-gold-dim focus:outline-none disabled:opacity-60"
          >
            {conversations.length === 0 ? (
              <option value="">Sem conversas</option>
            ) : (
              conversations.map((conv) => (
                <option key={conv.id} value={conv.id}>
                  {conv.title}
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            onClick={onNewConversation}
            aria-label="Nova conversa"
            title="Nova conversa"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-obsidian-700 bg-obsidian-850 text-amber-gold transition-colors hover:border-amber-gold-dim hover:bg-obsidian-800"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {activeConversationId && (
            <button
              type="button"
              onClick={() => onDeleteConversation(activeConversationId)}
              aria-label="Excluir conversa"
              title="Excluir conversa"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-obsidian-700 bg-obsidian-850 text-ash transition-colors hover:border-red-500/60 hover:text-red-300"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenSettings}
          title="Alterar provedor ou modelo"
          className="max-w-full truncate rounded-full border border-amber-gold-dim/50 bg-obsidian-850 px-2.5 py-0.5 text-[11px] text-amber-gold transition-colors hover:border-amber-gold"
        >
          {activeProvider?.displayName ?? 'IA'} · {activeModel || 'sem modelo'}
        </button>
      </div>
    </header>
  );
}
