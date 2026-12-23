export const ALLOWED_WIKI_DOMAINS = ['poe2wiki.net', 'pathofexile.com'] as const;
export const DEFAULT_WIKI_API_URL = 'https://www.poe2wiki.net/w/api.php';
export const DEFAULT_WIKI_USER_AGENT =
  'ExileCompanionKnowledgePipeline/0.1.0 (https://github.com/Gs-Toledo/exile-companion)';

const MAX_TITLES_PER_REQUEST = 20;

export interface WikiPage {
  title: string;
  content: string;
  sourceUrl: string;
}

export interface FetchWikiOptions {
  baseApiUrl?: string;
  fetchFn?: typeof fetch;
  userAgent?: string;
}

interface MediaWikiPage {
  title?: string;
  extract?: string;
  missing?: string | boolean;
}

interface MediaWikiQueryResponse {
  query?: {
    pages?: Record<string, MediaWikiPage>;
  };
}

export function assertAllowedOpenUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL for open knowledge fetch: ${rawUrl}`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`Only HTTPS URLs are allowed for open knowledge fetch: ${rawUrl}`);
  }

  const host = parsed.hostname.toLowerCase();
  const allowed = ALLOWED_WIKI_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  if (!allowed) {
    throw new Error(
      `Disallowed domain "${host}". Only open/official domains (${ALLOWED_WIKI_DOMAINS.join(', ')}) are permitted.`,
    );
  }

  return parsed;
}

export async function fetchWikiPages(
  titles: string[],
  options: FetchWikiOptions = {},
): Promise<WikiPage[]> {
  const cleanTitles = titles.map((t) => t.trim()).filter((t) => t.length > 0);
  if (cleanTitles.length === 0) {
    return [];
  }

  const apiUrl = assertAllowedOpenUrl(options.baseApiUrl ?? DEFAULT_WIKI_API_URL);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const userAgent = options.userAgent ?? DEFAULT_WIKI_USER_AGENT;
  const pages: WikiPage[] = [];

  for (let i = 0; i < cleanTitles.length; i += MAX_TITLES_PER_REQUEST) {
    const batch = cleanTitles.slice(i, i + MAX_TITLES_PER_REQUEST);
    const requestUrl = new URL(apiUrl.toString());
    requestUrl.searchParams.set('action', 'query');
    requestUrl.searchParams.set('prop', 'extracts');
    requestUrl.searchParams.set('explaintext', '1');
    requestUrl.searchParams.set('redirects', '1');
    requestUrl.searchParams.set('format', 'json');
    requestUrl.searchParams.set('titles', batch.join('|'));

    assertAllowedOpenUrl(requestUrl.toString());

    const response = await fetchFn(requestUrl.toString(), {
      headers: {
        'User-Agent': userAgent,
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      throw new Error(`Wiki API HTTP ${response.status} while fetching ${batch.join(', ')}`);
    }

    const payload = (await response.json()) as MediaWikiQueryResponse;
    const rawPages = payload.query?.pages ?? {};
    const sortedKeys = Object.keys(rawPages).sort();
    for (const key of sortedKeys) {
      const page = rawPages[key];
      if (page.missing !== undefined || !page.title || !page.extract) {
        continue;
      }
      const content = page.extract.trim();
      if (!content) {
        continue;
      }
      const sourceUrl = `${apiUrl.origin}/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`;
      assertAllowedOpenUrl(sourceUrl);
      pages.push({
        title: page.title,
        content,
        sourceUrl,
      });
    }
  }

  return pages;
}
