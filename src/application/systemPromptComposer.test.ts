import { describe, expect, it } from 'vitest';
import { SystemPromptComposer } from './systemPromptComposer';

describe('SystemPromptComposer', () => {
  const composer = new SystemPromptComposer();

  it('enforces Path of Exile 2 exclusivity and forbids PoE 1 assumptions', () => {
    const prompt = composer.compose({
      language: 'en',
      hasAttachedImage: false,
    });

    expect(prompt).toMatch(/Path of Exile 2/i);
    expect(prompt).toMatch(/Path of Exile 1|PoE\s*1/i);
    expect(prompt).toMatch(/never|forbid|do not|strictly/i);
    expect(prompt).toMatch(/mechanics|gems|crafting|passive tree/i);
  });

  it('forbids fabricating live market prices or exact PoB2 DPS numbers', () => {
    const prompt = composer.compose({
      language: 'pt-BR',
      hasAttachedImage: false,
    });

    expect(prompt).toMatch(/market prices|trade prices|prices/i);
    expect(prompt).toMatch(/Path of Building 2|PoB2/i);
    expect(prompt).toMatch(/DPS|EHP/i);
    expect(prompt).toMatch(/never fabricate|do not fabricate|never invent|uncertain|unavailable/i);
  });

  it('instructs Portuguese conversation while preserving English PoE 2 game terms', () => {
    const prompt = composer.compose({
      language: 'pt-BR',
      hasAttachedImage: false,
    });

    expect(prompt).toMatch(/Português \(BR\)|Brazilian Portuguese/i);
    expect(prompt).toMatch(/English/i);
    expect(prompt).toMatch(/item names|base types|skill|support gems|keystones|ascendancies|modifier/i);
  });

  it('instructs English conversation when language is en', () => {
    const prompt = composer.compose({
      language: 'en',
      hasAttachedImage: false,
    });

    expect(prompt).toMatch(/English/i);
    expect(prompt).not.toMatch(/Português \(BR\)|Brazilian Portuguese/i);
  });

  it('adds visual inspection instruction when an image is attached and omits it otherwise', () => {
    const withoutImage = composer.compose({
      language: 'pt-BR',
      hasAttachedImage: false,
    });
    const withImage = composer.compose({
      language: 'pt-BR',
      hasAttachedImage: true,
    });

    expect(withImage.length).toBeGreaterThan(withoutImage.length);
    expect(withImage).toMatch(/screenshot|attached image|tooltip|UI/i);
    expect(withImage).toMatch(/unreadable|illegible|do not guess|instead of guessing/i);
    expect(withoutImage).not.toMatch(/attached image|unreadable/i);
  });

  it('adds grounding instructions when hasRetrievedContext or toolsAvailable is true and omits them by default', () => {
    const baseline = composer.compose({
      language: 'en',
      hasAttachedImage: false,
    });
    const withContext = composer.compose({
      language: 'en',
      hasAttachedImage: false,
      hasRetrievedContext: true,
    });
    const withTools = composer.compose({
      language: 'en',
      hasAttachedImage: false,
      toolsAvailable: true,
    });

    expect(baseline).not.toMatch(/prioritize retrieved|cite retrieved/i);
    expect(withContext).toMatch(/prioritize|retrieved/i);
    expect(withContext).toMatch(/cite|source|title|URL/i);
    expect(withContext).toMatch(/do not answer|do not cover|missing|not cover|explicitly note/i);
    expect(withTools).toMatch(/prioritize|retrieved/i);
    expect(withTools).toMatch(/cite|source|title|URL/i);
  });
});
