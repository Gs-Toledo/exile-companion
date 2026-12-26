import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  Camera,
  Database,
  Globe,
  Loader2,
  Send,
  Square,
  X,
} from 'lucide-react';
import type { ImageAttachment, StoredMessage } from '../../domain/chat';
import type { WebSearchProviderId } from '../../domain/settings';
import { MessageBubble } from './MessageBubble';

const WEB_PROVIDER_LABELS: Record<WebSearchProviderId, string> = {
  'official-poe2': 'PoE2 Oficial',
  tavily: 'Tavily',
  brave: 'Brave',
};

export interface ChatPanelProps {
  messages: StoredMessage[];
  pendingAttachments: ImageAttachment[];
  streamingContent: string;
  isStreaming: boolean;
  toolStatus: string | null;
  errorBanner: string | null;
  hotkeyConflicts: string[];
  activeModel: string;
  activeModelSupportsVision: boolean;
  ragEnabled: boolean;
  webSearchEnabled: boolean;
  webSearchProvider: WebSearchProviderId;
  onSendMessage: (text: string) => void;
  onCancelStream: () => void;
  onAttachScreenshot: (img: ImageAttachment) => void;
  onRemoveAttachment: (index: number) => void;
  onOpenSnipping: () => void;
  onToggleRag: () => void;
  onToggleWebSearch: () => void;
  onOpenSettings: () => void;
  onDismissError: () => void;
  onDismissHotkeyConflicts: () => void;
}

function fileToBase64Attachment(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Não foi possível ler a imagem colada.'));
        return;
      }
      const commaIdx = reader.result.indexOf(',');
      const dataBase64 = commaIdx >= 0 ? reader.result.slice(commaIdx + 1) : reader.result;
      resolve({
        mimeType: file.type || 'image/png',
        dataBase64,
      });
    };
    reader.onerror = () => reject(new Error('Falha ao converter imagem da área de transferência.'));
    reader.readAsDataURL(file);
  });
}

export function ChatPanel({
  messages,
  pendingAttachments,
  streamingContent,
  isStreaming,
  toolStatus,
  errorBanner,
  hotkeyConflicts,
  activeModel,
  activeModelSupportsVision,
  ragEnabled,
  webSearchEnabled,
  webSearchProvider,
  onSendMessage,
  onCancelStream,
  onAttachScreenshot,
  onRemoveAttachment,
  onOpenSnipping,
  onToggleRag,
  onToggleWebSearch,
  onOpenSettings,
  onDismissError,
  onDismissHotkeyConflicts,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);
  const webProviderLabel = WEB_PROVIDER_LABELS[webSearchProvider] ?? 'PoE2 Oficial';

  const hasVisionMismatch = pendingAttachments.length > 0 && !activeModelSupportsVision;
  const canSend =
    !isStreaming && !hasVisionMismatch && (draft.trim().length > 0 || pendingAttachments.length > 0);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streamingContent, isStreaming]);

  const submit = () => {
    if (!canSend) {
      return;
    }
    const text = draft;
    setDraft('');
    onSendMessage(text);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) {
      return;
    }

    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (!file) {
          continue;
        }
        event.preventDefault();
        void fileToBase64Attachment(file).then(onAttachScreenshot).catch(() => {
          // Ignore malformed clipboard payloads silently.
        });
      }
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {hotkeyConflicts.length > 0 && (
        <div
          role="alert"
          className="mx-3 mt-2.5 flex items-start gap-2 rounded-md border border-amber-gold/50 bg-amber-gold/10 px-3 py-2 text-xs text-parchment"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-gold" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-medium text-amber-gold">Conflito de atalho global</p>
            <p className="text-[11px] text-parchment/90">
              Não foi possível registrar: <span className="font-mono">{hotkeyConflicts.join(', ')}</span>.
              Outro programa pode estar usando esse atalho.
            </p>
            <button
              type="button"
              onClick={onOpenSettings}
              className="text-[11px] font-medium text-amber-gold underline underline-offset-2 hover:text-amber-gold-hover"
            >
              Abrir Configurações
            </button>
          </div>
          <button
            type="button"
            onClick={onDismissHotkeyConflicts}
            aria-label="Dispensar aviso de atalho"
            className="text-ash hover:text-parchment"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          className="mx-3 mt-2.5 flex items-start gap-2 rounded-md border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs text-red-100"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" aria-hidden="true" />
          <p className="min-w-0 flex-1 break-words">{errorBanner}</p>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dispensar erro"
            className="text-red-200 hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
          {messages.length === 0 && !isStreaming ? (
            <div className="rounded-lg border border-obsidian-700/80 bg-obsidian-900/70 p-4 text-center">
              <p className="text-sm font-medium text-amber-gold">Exile Companion · PoE 2</p>
              <p className="mt-1 text-xs leading-relaxed text-ash">
                Pergunte sobre builds, crafting, gemas de suporte ou cole um print (<kbd className="rounded bg-obsidian-800 px-1 font-mono text-[10px] text-parchment">Ctrl+V</kbd>)
                ou clique em <strong className="text-parchment">Print</strong> para analisar um item do Path of Exile 2.
              </p>
            </div>
          ) : (
            messages.map((msg) => (
              <MessageBubble
                key={msg.id}
                role={msg.role}
                content={msg.content}
                attachments={msg.attachments}
                citations={msg.citations}
              />
            ))
          )}

          {isStreaming && toolStatus && (
            <div className="flex justify-start">
              <div
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-1.5 rounded-full border border-obsidian-700 bg-obsidian-850/90 px-2.5 py-1 text-[11px] text-ash"
              >
                <Loader2 className="h-3 w-3 animate-spin text-amber-gold" aria-hidden="true" />
                <span>{toolStatus}</span>
              </div>
            </div>
          )}

          {isStreaming && (
            <MessageBubble role="assistant" content={streamingContent} isStreaming />
          )}
          <div ref={endRef} />
        </div>
      </div>

      <div className="border-t border-obsidian-700 bg-obsidian-900/95 px-3 py-2.5">
        <div className="mx-auto w-full max-w-4xl space-y-2">
          {hasVisionMismatch && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-amber-gold/60 bg-amber-gold/10 px-2.5 py-2 text-[11px] text-parchment"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-gold" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-1">
                <p>
                  O modelo ativo <span className="font-mono text-amber-gold">{activeModel}</span> não
                  suporta visão/screenshots. Troque para um modelo de visão (ex.:{' '}
                  <span className="font-mono">qwen2.5vl:7b</span>, Gemini, OpenAI ou Claude) para
                  analisar imagens.
                </p>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="font-medium text-amber-gold underline underline-offset-2 hover:text-amber-gold-hover"
                >
                  Abrir Configurações
                </button>
              </div>
            </div>
          )}

          {pendingAttachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {pendingAttachments.map((att, idx) => (
                <div
                  key={`pending-${idx}`}
                  className="relative overflow-hidden rounded border border-obsidian-700 bg-obsidian-850"
                >
                  <img
                    src={`data:${att.mimeType};base64,${att.dataBase64}`}
                    alt={`Prévia do anexo ${idx + 1}`}
                    className="h-14 w-auto object-contain"
                  />
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(idx)}
                    aria-label={`Remover imagem ${idx + 1}`}
                    className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-obsidian-950/90 text-ash hover:text-white"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onOpenSnipping}
              aria-label="Capturar tela"
              title="Capturar screenshot (Alt+S)"
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-obsidian-700 bg-obsidian-850 px-2.5 text-[11px] font-medium text-ash transition-colors hover:border-amber-gold-dim hover:text-amber-gold"
            >
              <Camera className="h-3 w-3" aria-hidden="true" />
              <span>Print</span>
            </button>

            <button
              type="button"
              onClick={onToggleRag}
              aria-pressed={ragEnabled}
              aria-label="Alternar RAG PoE 2"
              title={
                ragEnabled
                  ? 'RAG PoE 2 ativado (clique para desativar)'
                  : 'RAG PoE 2 desativado (clique para ativar)'
              }
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors ${
                ragEnabled
                  ? 'border-amber-gold bg-amber-gold/15 text-amber-gold'
                  : 'border-obsidian-700 bg-obsidian-850 text-ash hover:border-amber-gold-dim hover:text-parchment'
              }`}
            >
              <Database className="h-3 w-3" aria-hidden="true" />
              <span>RAG</span>
            </button>

            <button
              type="button"
              onClick={onToggleWebSearch}
              aria-pressed={webSearchEnabled}
              aria-label="Alternar Busca Web"
              title={`Busca Web (${webProviderLabel}) — ${webSearchEnabled ? 'ativada' : 'desativada'}`}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors ${
                webSearchEnabled
                  ? 'border-sky-400/70 bg-sky-500/15 text-sky-300'
                  : 'border-obsidian-700 bg-obsidian-850 text-ash hover:border-sky-400/40 hover:text-parchment'
              }`}
            >
              <Globe className="h-3 w-3" aria-hidden="true" />
              <span>Web</span>
            </button>
          </div>

          <div className="flex items-end gap-2">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              rows={2}
              aria-label="Mensagem"
              placeholder="Pergunte sobre PoE 2 ou cole um print (Ctrl+V)..."
              className="min-h-[38px] max-h-32 flex-1 resize-none rounded-md border border-obsidian-700 bg-obsidian-850 px-3 py-2 text-xs text-parchment placeholder:text-ash/70 focus:border-amber-gold-dim focus:outline-none"
            />

            {isStreaming ? (
              <button
                type="button"
                onClick={onCancelStream}
                aria-label="Cancelar resposta"
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-red-500/50 bg-red-950/70 px-3 text-xs font-medium text-red-100 transition-colors hover:bg-red-900/70"
              >
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                <span>Cancelar</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label="Enviar"
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-amber-gold px-3 text-xs font-semibold text-obsidian-950 transition-colors hover:bg-amber-gold-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Enviar</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
