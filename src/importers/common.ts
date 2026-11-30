import { createHash } from "node:crypto";
import { normalizeText } from "../text.js";

export interface ParsedRow {
  date: string; // YYYY-MM-DD
  description: string;
  amount: number; // signed: negative = money out
  externalId?: string;
  installment?: string | null; // "3/10"
}

function validDate(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Accepts YYYY-MM-DD, YYYYMMDD[HHMMSS], DD/MM/YYYY, DD-MM-YY, DD.MM.YYYY. Day-first when ambiguous. */
export function parseDate(input: string): string | null {
  const s = input.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = /^(\d{4})(\d{2})(\d{2})(?!\d{0,1}[\/.-])/.exec(s);
  if (m && /^\d{8,}/.test(s)) return validDate(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/.exec(s);
  if (m) {
    const year = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return validDate(year, +m[2], +m[1]);
  }
  return null;
}

/** Parses "1.234,56", "-12,30", "R$ 12,30", "(12,30)", "12.30", "1,234.56". Returns NaN when not a number. */
export function parseNumber(input: string): number {
  let s = input.trim();
  if (!s) return NaN;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/R\$|\$|\s/g, "");
  if (s.endsWith("-")) {
    negative = true;
    s = s.slice(0, -1);
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s)) return NaN;

  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    // the separator that appears last is the decimal one
    if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    s = /,\d{1,2}$/.test(s) && s.indexOf(",") === lastComma ? s.replace(",", ".") : s.replace(/,/g, "");
  } else if (lastDot >= 0) {
    // Brazilian thousands separator: 1.234 / 12.345.678
    if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  }
  const value = Number(s);
  if (!Number.isFinite(value)) return NaN;
  return negative ? -value : value;
}

/** "1 de 3", "01/03", "1/3" -> "1/3" */
export function parseInstallment(input: string | undefined): string | null {
  if (!input) return null;
  const m = /(\d+)\s*(?:de|\/)\s*(\d+)/i.exec(input);
  return m ? `${+m[1]}/${+m[2]}` : null;
}

export function cleanDescription(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

/**
 * Stable dedupe keys for rows without a bank-provided id. Identical rows inside the same
 * file get an occurrence counter so two equal purchases on one day are both kept, while
 * re-importing the same file creates nothing new.
 */
export function assignRefs(prefix: string, accountId: number, rows: ParsedRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    if (row.externalId) return `${prefix}:${accountId}:${row.externalId}`;
    const base = `${row.date}|${row.amount.toFixed(2)}|${normalizeText(row.description)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const hash = createHash("sha1").update(`${base}|${n}`).digest("hex").slice(0, 24);
    return `${prefix}:${accountId}:${hash}`;
  });
}
