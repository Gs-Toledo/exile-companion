import type { KnowledgeChunkInput } from './schema.ts';

export interface ChunkMarkdownOptions {
  sourceId: string;
  category: string;
  patch: string;
  sourceUrl?: string | null;
  entityName?: string | null;
  defaultTitle?: string;
}

export function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'section';
}

export function chunkMarkdown(
  markdown: string,
  options: ChunkMarkdownOptions,
): KnowledgeChunkInput[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const sourceSlug = slugify(options.sourceId);
  const chunks: KnowledgeChunkInput[] = [];

  let documentTitle = options.defaultTitle?.trim() || options.sourceId;
  let currentHeading = documentTitle;
  let currentLevel = 1;
  let buffer: string[] = [];
  let inFence = false;
  let fenceMarker = '';

  const flush = (): void => {
    const content = buffer.join('\n').trim();
    buffer = [];
    if (!content) {
      return;
    }
    const index = chunks.length + 1;
    const title =
      currentLevel > 1 && documentTitle && currentHeading !== documentTitle
        ? `${documentTitle} — ${currentHeading}`
        : currentHeading;
    chunks.push({
      id: `${sourceSlug}::${slugify(currentHeading)}-${index}`,
      title,
      content,
      category: options.category,
      entityName: options.entityName ?? currentHeading,
      patch: options.patch,
      sourceUrl: options.sourceUrl ?? null,
    });
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      buffer.push(line);
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^(#{1,3})\s+(.+?)\s*#*$/);
      if (headingMatch) {
        flush();
        const level = headingMatch[1].length;
        const headingText = headingMatch[2].trim();
        if (level === 1) {
          documentTitle = headingText;
        }
        currentLevel = level;
        currentHeading = headingText;
        continue;
      }
    }

    buffer.push(line);
  }

  flush();
  return chunks;
}
