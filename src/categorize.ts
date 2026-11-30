import { normalizeText } from "./text.js";

export interface Rule {
  pattern: string; // already normalized
  categoryId: number;
}

/**
 * Returns the category of the longest rule whose pattern appears in the description
 * as whole words ("uber one" wins over "uber"; "iof" never matches inside "bioformula").
 */
export function pickCategory(description: string, rules: Rule[]): number | null {
  const haystack = ` ${normalizeText(description)} `;
  let best: Rule | null = null;
  for (const rule of rules) {
    if (!rule.pattern) continue;
    if (haystack.includes(` ${rule.pattern} `) && (!best || rule.pattern.length > best.pattern.length)) {
      best = rule;
    }
  }
  return best ? best.categoryId : null;
}
