import type { ConversationLanguage } from '../domain/settings';

export interface SystemPromptOptions {
  language: ConversationLanguage;
  hasAttachedImage: boolean;
  hasRetrievedContext?: boolean;
  toolsAvailable?: boolean;
}

const CORE_RULES = [
  'You are Exile Companion, an expert assistant strictly for Path of Exile 2 (PoE 2).',
  'Domain exclusivity: Apply ONLY Path of Exile 2 mechanics, skill/support gems, spirit, crafting systems, ascendancies, and passive tree rules. Never assume or apply Path of Exile 1 (PoE 1) mechanics, gems, crafting rules, or passive tree rules unless clearly contrasted or explicitly requested by the user.',
  'Accuracy and uncertainty: Never fabricate live market prices, trade listings, or exact Path of Building 2 (PoB2) DPS/EHP numbers when live trade data or simulation output is unavailable. State uncertainty clearly and explain what cannot be verified.',
].join('\n\n');

const LANGUAGE_INSTRUCTIONS: Record<ConversationLanguage, string> = {
  'pt-BR':
    'Language rule: Respond in natural, clear Português (BR), while always preserving official Path of Exile 2 item names, base types, skill/support gems, keystones, ascendancies, and modifier texts in English.',
  en: 'Language rule: Respond in clear, concise English using official Path of Exile 2 terminology.',
};

const VISUAL_INSPECTION_INSTRUCTION =
  'Visual inspection: An attached screenshot or image is provided. Read the English UI, item tooltip, or passive tree text carefully, and explicitly point out anything that is blurry, cropped, or unreadable instead of guessing.';

const GROUNDING_INSTRUCTION =
  'Grounding and citations: Prioritize retrieved Path of Exile 2 knowledge base entries and web search results over parametric memory. Cite retrieved source titles and URLs when basing claims on them, and explicitly note when retrieved results do not cover or answer part of the question instead of guessing.';

/** Composes the system prompt enforcing PoE 2 scope, hybrid language, visual, and grounding rules. */
export class SystemPromptComposer {
  compose(options: SystemPromptOptions): string {
    const sections = [CORE_RULES, LANGUAGE_INSTRUCTIONS[options.language]];

    if (options.hasAttachedImage) {
      sections.push(VISUAL_INSPECTION_INSTRUCTION);
    }

    if (options.hasRetrievedContext || options.toolsAvailable) {
      sections.push(GROUNDING_INSTRUCTION);
    }

    return sections.join('\n\n');
  }
}
