import { cleanDescription, parseDate, type ParsedRow } from "./common.js";

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function tag(block: string, name: string): string | undefined {
  // OFX 1.x is SGML: <TAG>value with no closing tag, value ends at newline or next "<"
  const m = new RegExp(`<${name}>([^<\\r\\n]*)`, "i").exec(block);
  const value = m?.[1]?.trim();
  return value ? decodeEntities(value) : undefined;
}

function ofxAmount(s: string): number {
  const cleaned = s.replace(/\s/g, "");
  const normalized = cleaned.includes(",") ? cleaned.replace(/\./g, "").replace(",", ".") : cleaned;
  return Number(normalized);
}

/** Bank (STMTTRN) and credit card OFX statements. TRNAMT sign is kept as-is: negative = money out. */
export function parseOfx(text: string): ParsedRow[] {
  const blocks = text.match(/<STMTTRN>[\s\S]*?(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|$)/gi) ?? [];
  if (blocks.length === 0) throw new Error("No transactions found in the OFX file.");

  const rows: ParsedRow[] = [];
  for (const block of blocks) {
    const posted = tag(block, "DTPOSTED");
    const amountRaw = tag(block, "TRNAMT");
    if (!posted || !amountRaw) continue;
    const date = parseDate(posted.slice(0, 8));
    const amount = ofxAmount(amountRaw);
    const description = cleanDescription(tag(block, "MEMO") ?? tag(block, "NAME") ?? "");
    if (!date || !Number.isFinite(amount) || amount === 0 || !description) continue;
    rows.push({ date, description, amount: Math.round(amount * 100) / 100, externalId: tag(block, "FITID") });
  }
  if (rows.length === 0) throw new Error("No valid transactions found in the OFX file.");
  return rows;
}
