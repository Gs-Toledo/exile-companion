import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import type { ImageAttachment, MessageCitation, MessageRole } from '../../domain/chat';

export interface MessageBubbleProps {
  role: MessageRole;
  content: string;
  attachments?: ImageAttachment[];
  citations?: MessageCitation[];
  isStreaming?: boolean;
}

function getSafeHttpUrl(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function renderInlineFormatting(text: string, keyPrefix: string): ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      return (
        <code
          key={key}
          className="rounded bg-obsidian-950/90 px-1 py-0.5 font-mono text-[11px] text-amber-gold"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      return (
        <strong key={key} className="font-semibold text-parchment">
          {token.slice(2, -2)}
        </strong>
      );
    }
    return token;
  });
}

function renderPlainBlock(block: string, blockKey: string): ReactNode[] {
  const paragraphs = block.split(/\n{2,}/);
  const nodes: ReactNode[] = [];

  paragraphs.forEach((paragraph, pIdx) => {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      return;
    }

    const lines = trimmed.split('\n');
    const isList = lines.every((line) => /^[-*]\s+/.test(line.trim()));
    if (isList) {
      nodes.push(
        <ul key={`${blockKey}-ul-${pIdx}`} className="list-disc space-y-1 pl-4">
          {lines.map((line, lIdx) => (
            <li key={`${blockKey}-li-${pIdx}-${lIdx}`}>
              {renderInlineFormatting(line.trim().replace(/^[-*]\s+/, ''), `${blockKey}-${pIdx}-${lIdx}`)}
            </li>
          ))}
        </ul>,
      );
      return;
    }

    nodes.push(
      <p key={`${blockKey}-p-${pIdx}`} className="whitespace-pre-wrap break-words leading-relaxed">
        {renderInlineFormatting(trimmed, `${blockKey}-${pIdx}`)}
      </p>,
    );
  });

  return nodes;
}

function renderFormattedContent(content: string): ReactNode {
  const segments = content.split(/(```[\s\S]*?```)/g);
  return segments.map((segment, idx) => {
    if (segment.startsWith('```') && segment.endsWith('```') && segment.length >= 6) {
      const inner = segment.slice(3, -3);
      const newlineIdx = inner.indexOf('\n');
      const code = newlineIdx >= 0 ? inner.slice(newlineIdx + 1) : inner;
      return (
        <pre
          key={`code-${idx}`}
          className="overflow-x-auto rounded border border-obsidian-700 bg-obsidian-950 p-2.5 font-mono text-[11px] leading-relaxed text-parchment/95"
        >
          <code>{code.replace(/\n$/, '')}</code>
        </pre>
      );
    }
    return (
      <div key={`text-${idx}`} className="space-y-2">
        {renderPlainBlock(segment, `seg-${idx}`)}
      </div>
    );
  });
}

export function MessageBubble({
  role,
  content,
  attachments = [],
  citations = [],
  isStreaming = false,
}: MessageBubbleProps) {
  const isUser = role === 'user';

  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <article
        aria-label={isUser ? 'Mensagem do usuário' : 'Resposta do assistente'}
        className={`max-w-[90%] space-y-2 rounded-lg border px-3 py-2.5 text-xs ${
          isUser
            ? 'border-amber-gold-dim/60 bg-[#211c14] text-parchment'
            : 'border-obsidian-700 bg-obsidian-900/95 text-parchment/95'
        }`}
      >
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachments.map((att, idx) => (
              <img
                key={`att-${idx}`}
                src={`data:${att.mimeType};base64,${att.dataBase64}`}
                alt={`Imagem anexada ${idx + 1}`}
                className="max-h-36 max-w-full rounded border border-obsidian-700 object-contain"
              />
            ))}
          </div>
        )}

        {content ? (
          <div className="space-y-2">{renderFormattedContent(content)}</div>
        ) : isStreaming ? (
          <p className="animate-pulse text-ash">Pensando...</p>
        ) : null}

        {citations.length > 0 && (
          <div className="space-y-1.5 border-t border-obsidian-700/80 pt-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-ash">Fontes</p>
            <div className="flex flex-wrap gap-1.5">
              {citations.map((citation, idx) => {
                const isRag = citation.sourceType === 'rag';
                const safeUrl = getSafeHttpUrl(citation.url);
                const badge = (
                  <span
                    className={`rounded px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${
                      isRag
                        ? 'bg-amber-gold/20 text-amber-gold'
                        : 'bg-sky-500/20 text-sky-300'
                    }`}
                  >
                    {isRag ? 'RAG' : 'Web'}
                  </span>
                );
                const chipClass =
                  'inline-flex max-w-full items-center gap-1.5 rounded border border-obsidian-700 bg-obsidian-850 px-1.5 py-0.5 text-[10px] text-parchment/90';

                if (safeUrl) {
                  return (
                    <a
                      key={`cit-${idx}-${safeUrl}`}
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`${chipClass} transition-colors hover:border-amber-gold-dim hover:text-parchment`}
                    >
                      {badge}
                      <span className="truncate">{citation.title}</span>
                      <ExternalLink className="h-2.5 w-2.5 shrink-0 text-ash" aria-hidden="true" />
                    </a>
                  );
                }

                return (
                  <span key={`cit-${idx}-${citation.title}`} className={chipClass}>
                    {badge}
                    <span className="truncate">{citation.title}</span>
                  </span>
                );
              })}
            </div>
          </div>
        )}
      </article>
    </div>
  );
}
