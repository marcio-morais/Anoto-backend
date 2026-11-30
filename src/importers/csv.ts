import Papa from "papaparse";
import { normalizeText } from "../text.js";
import { cleanDescription, parseDate, parseInstallment, parseNumber, type ParsedRow } from "./common.js";

interface Columns {
  date: number;
  desc: number[];
  amount: number;
  debit: number;
  credit: number;
  installment: number;
}

export interface CsvResult {
  rows: ParsedRow[];
  warnings: string[];
}

function detectHeader(row: string[]): Columns | null {
  const cols: Columns = { date: -1, desc: [], amount: -1, debit: -1, credit: -1, installment: -1 };
  row.forEach((cell, i) => {
    const h = normalizeText(cell);
    if (!h) return;
    if (cols.date < 0 && /(^| )(data|date|dt)( |$)/.test(h)) cols.date = i;
    else if (cols.installment < 0 && /(parcela|installment)/.test(h)) cols.installment = i;
    else if (cols.debit < 0 && /(debito|saida|debit)/.test(h)) cols.debit = i;
    else if (cols.credit < 0 && /(credito|entrada|credit)/.test(h)) cols.credit = i;
    else if (cols.amount < 0 && /(valor|amount|montante|quantia)/.test(h)) cols.amount = i;
    else if (/(descri|historico|lancamento|estabelecimento|titulo|title|memo|detalhe)/.test(h)) cols.desc.push(i);
  });
  const hasAmount = cols.amount >= 0 || cols.debit >= 0 || cols.credit >= 0;
  return cols.date >= 0 && cols.desc.length > 0 && hasAmount ? cols : null;
}

/** Headerless files: guess columns from the first rows. */
function guessColumns(rows: string[][]): Columns | null {
  const sample = rows.slice(0, 20);
  const width = Math.max(...sample.map((r) => r.length), 0);
  if (!width) return null;
  const score = (test: (cell: string) => boolean) =>
    Array.from({ length: width }, (_, i) => sample.filter((r) => r[i] !== undefined && test(r[i])).length);
  const dateScores = score((c) => parseDate(c) !== null);
  const numScores = score((c) => !Number.isNaN(parseNumber(c)) && parseDate(c) === null);
  const date = dateScores.indexOf(Math.max(...dateScores));
  if (dateScores[date] < Math.ceil(sample.length / 2)) return null;
  let amount = -1;
  for (let i = width - 1; i >= 0; i--) {
    if (i !== date && numScores[i] >= Math.ceil(sample.length / 2)) {
      amount = i;
      break;
    }
  }
  if (amount < 0) return null;
  let desc = -1;
  let bestLen = 0;
  for (let i = 0; i < width; i++) {
    if (i === date || i === amount) continue;
    const avg = sample.reduce((acc, r) => acc + (r[i]?.length ?? 0), 0) / sample.length;
    if (avg > bestLen) {
      bestLen = avg;
      desc = i;
    }
  }
  if (desc < 0) return null;
  return { date, desc: [desc], amount, debit: -1, credit: -1, installment: -1 };
}

export function parseCsv(text: string, opts: { invertSign?: boolean } = {}): CsvResult {
  const parsed = Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: "greedy" });
  const data = parsed.data.map((r) => r.map((c) => (c ?? "").toString()));
  if (data.length === 0) throw new Error("The CSV file is empty.");

  let cols: Columns | null = null;
  let start = 0;
  for (let i = 0; i < Math.min(data.length, 30); i++) {
    const found = detectHeader(data[i]);
    if (found) {
      cols = found;
      start = i + 1;
      break;
    }
  }
  const warnings: string[] = [];
  if (!cols) {
    cols = guessColumns(data);
    if (!cols) {
      throw new Error(
        "Could not detect the columns. The CSV needs a header with date, description and amount (or debit/credit) columns.",
      );
    }
    warnings.push("No header row found; columns were guessed (date, description, amount).");
  }

  const rows: ParsedRow[] = [];
  let skipped = 0;
  for (const raw of data.slice(start)) {
    const date = parseDate(raw[cols.date] ?? "");
    const descParts = cols.desc.map((i) => cleanDescription(raw[i] ?? "")).filter(Boolean);
    const description = [...new Set(descParts)].join(" - ");

    let amount = NaN;
    if (cols.amount >= 0) {
      amount = parseNumber(raw[cols.amount] ?? "");
    } else {
      const debit = cols.debit >= 0 ? parseNumber(raw[cols.debit] ?? "") : NaN;
      const credit = cols.credit >= 0 ? parseNumber(raw[cols.credit] ?? "") : NaN;
      if (!Number.isNaN(debit) && debit !== 0) amount = -Math.abs(debit);
      else if (!Number.isNaN(credit) && credit !== 0) amount = Math.abs(credit);
    }

    if (!date || !description || Number.isNaN(amount) || amount === 0) {
      skipped++;
      continue;
    }
    rows.push({
      date,
      description,
      amount: Math.round((opts.invertSign ? -amount : amount) * 100) / 100,
      installment: cols.installment >= 0 ? parseInstallment(raw[cols.installment]) : null,
    });
  }
  if (skipped > 0) warnings.push(`${skipped} row(s) skipped (no valid date, description or amount).`);
  if (rows.length === 0) throw new Error("No valid transactions found in the CSV.");
  return { rows, warnings };
}
