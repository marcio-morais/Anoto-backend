import { test } from "node:test";
import assert from "node:assert/strict";
import { toCsv, type ExportRow } from "../src/export.js";

const row: ExportRow = {
  date: "2026-03-05",
  description: "Padaria",
  amount: -1250.9,
  categoryName: "Restaurante",
  accountName: "Cartão",
  paidByName: "Ana",
  isShared: true,
  splitPercent: 50,
  status: "paid",
  dueDate: null,
  installment: "2/3",
  source: "pluggy",
  notes: null,
  matchedTransactionId: null,
  hasManualMatch: false,
};
const lines = (rows: ExportRow[]) => toCsv(rows).replace(/^﻿/, "").split("\r\n").filter(Boolean);

test("export CSV: opens in a Brazilian Excel (BOM, semicolon, decimal comma, dd/mm/yyyy)", () => {
  assert.ok(toCsv([row]).startsWith("﻿"));
  const [header, first] = lines([row]);
  assert.equal(header, "Data;Descrição;Valor;Categoria;Conta;Quem pagou;Compartilhado;% de quem pagou;Situação;Vencimento;Parcela;Origem;Observações;Conciliado");
  assert.equal(first, "05/03/2026;Padaria;-1250,90;Restaurante;Cartão;Ana;Sim;50;Paga;;2/3;Pluggy;;");
});

test("export CSV: quotes separators, quotes and line breaks", () => {
  const out = toCsv([{ ...row, description: 'Loja "X"; centro', notes: "linha 1\nlinha 2" }]);
  assert.ok(out.includes(';"Loja ""X""; centro";'));
  assert.ok(out.includes(';"linha 1\nlinha 2";'));
});

test("export CSV: text that a spreadsheet would run as a formula is neutralized, amounts are not", () => {
  for (const text of ["=1+1", "+55", "-cmd", "@SUM(A1)", "\t=1"]) {
    const [, first] = lines([{ ...row, description: text }]);
    assert.ok(first.split(";")[1].replace(/^"/, "").startsWith("'"), text);
    assert.equal(first.split(";")[2], "-1250,90");
  }
});

test("export CSV: pending, due date, empty fields and reconciliation are readable", () => {
  const [, pending, manual, bank] = lines([
    { ...row, status: "pending", dueDate: "2026-04-10", categoryName: null, accountName: null, paidByName: null, isShared: false },
    { ...row, source: "manual", matchedTransactionId: 7 },
    { ...row, source: "ofx", hasManualMatch: true },
  ]);
  assert.equal(pending, "05/03/2026;Padaria;-1250,90;;;;Não;;Pendente;10/04/2026;2/3;Pluggy;;");
  assert.ok(manual.endsWith(";Manual;;Sim (não conta)"));
  assert.ok(bank.endsWith(";OFX;;Sim"));
});
