/** CSV export tailored to a Brazilian Excel: BOM, ";" separator, decimal comma, dd/mm/yyyy. */

export interface ExportRow {
  date: string; // yyyy-mm-dd
  description: string;
  amount: number;
  categoryName: string | null;
  accountName: string | null;
  paidByName: string | null;
  isShared: boolean;
  splitPercent: number;
  status: "pending" | "paid";
  dueDate: string | null;
  installment: string | null;
  source: "manual" | "csv" | "ofx" | "pluggy";
  notes: string | null;
  matchedTransactionId: number | null;
  hasManualMatch: boolean;
}

const SOURCE = { manual: "Manual", csv: "CSV", ofx: "OFX", pluggy: "Pluggy" } as const;

const brDate = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "");

const quote = (value: string) => (/[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/** Free text may come from a bank: keep a spreadsheet from running it as a formula. */
const text = (value: string | null) => {
  const v = value ?? "";
  return quote(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
};

const COLUMNS: [string, (r: ExportRow) => string][] = [
  ["Data", (r) => brDate(r.date)],
  ["Descrição", (r) => text(r.description)],
  ["Valor", (r) => r.amount.toFixed(2).replace(".", ",")],
  ["Categoria", (r) => text(r.categoryName)],
  ["Conta", (r) => text(r.accountName)],
  ["Quem pagou", (r) => text(r.paidByName)],
  ["Compartilhado", (r) => (r.isShared ? "Sim" : "Não")],
  ["% de quem pagou", (r) => (r.isShared ? String(r.splitPercent).replace(".", ",") : "")],
  ["Situação", (r) => (r.status === "pending" ? "Pendente" : "Paga")],
  ["Vencimento", (r) => brDate(r.dueDate)],
  ["Parcela", (r) => text(r.installment)],
  ["Origem", (r) => SOURCE[r.source]],
  ["Observações", (r) => text(r.notes)],
  // a reconciled manual row is left out of the totals: say so, or a spreadsheet sum counts it twice
  ["Conciliado", (r) => (r.matchedTransactionId ? "Sim (não conta)" : r.hasManualMatch ? "Sim" : "")],
];

export function toCsv(rows: ExportRow[]): string {
  const lines = [COLUMNS.map(([title]) => title), ...rows.map((r) => COLUMNS.map(([, value]) => value(r)))];
  return "﻿" + lines.map((cells) => cells.join(";")).join("\r\n") + "\r\n";
}
