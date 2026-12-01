import { normalizeText } from "./text.js";

export interface Rule {
  pattern: string; // already normalized
  categoryId: number;
}

/** Shorter patterns ("99", "iof") would match too much if the end of the word were open. */
const MIN_OPEN_ENDED = 4;

/**
 * Returns the category of the longest rule whose pattern appears in the description, starting at a word
 * ("uber one" wins over "uber"; "iof" never matches inside "bioformula"). Patterns of 4 characters or more
 * may stop in the middle of a word, since banks glue text to merchant names ("uberrides", "canva04952").
 */
export function pickCategory(description: string, rules: Rule[]): number | null {
  return pickRule(description, rules)?.categoryId ?? null;
}

/** The matching itself, shared with nicknames. Patterns must already be normalized. */
export function pickRule<T extends { pattern: string }>(description: string, rules: T[]): T | null {
  const haystack = ` ${normalizeText(description)} `;
  let best: T | null = null;
  for (const rule of rules) {
    if (!rule.pattern) continue;
    const end = rule.pattern.length >= MIN_OPEN_ENDED ? "" : " ";
    if (haystack.includes(` ${rule.pattern}${end}`) && (!best || rule.pattern.length > best.pattern.length)) {
      best = rule;
    }
  }
  return best;
}
