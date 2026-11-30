import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDate, parseNumber, parseInstallment, assignRefs } from "../src/importers/common.js";
import { parseCsv } from "../src/importers/csv.js";
import { parseOfx } from "../src/importers/ofx.js";
import { pickCategory } from "../src/categorize.js";
import { normalizeText } from "../src/text.js";
import { DEFAULT_RULES } from "../src/seed.js";

test("parseNumber handles Brazilian and international formats", () => {
  assert.equal(parseNumber("1.234,56"), 1234.56);
  assert.equal(parseNumber("-12,30"), -12.3);
  assert.equal(parseNumber("R$ 1.000,00"), 1000);
  assert.equal(parseNumber("(45,90)"), -45.9);
  assert.equal(parseNumber("12.30"), 12.3);
  assert.equal(parseNumber("1,234.56"), 1234.56);
  assert.equal(parseNumber("1.234"), 1234);
  assert.equal(parseNumber("0.500"), 0.5);
  assert.equal(parseNumber("45,90-"), -45.9);
  assert.ok(Number.isNaN(parseNumber("abc")));
  assert.ok(Number.isNaN(parseNumber("")));
});

test("parseDate handles common bank formats", () => {
  assert.equal(parseDate("2026-10-05"), "2026-10-05");
  assert.equal(parseDate("05/10/2026"), "2026-10-05");
  assert.equal(parseDate("05-10-26"), "2026-10-05");
  assert.equal(parseDate("20261005120000[-3:BRT]"), "2026-10-05");
  assert.equal(parseDate("31/02/2026"), null);
  assert.equal(parseDate("hello"), null);
});

test("parseInstallment", () => {
  assert.equal(parseInstallment("3 de 10"), "3/10");
  assert.equal(parseInstallment("03/10"), "3/10");
  assert.equal(parseInstallment("Única"), null);
});

test("CSV: Nubank style (positive = expense, invertSign)", () => {
  const csv = "date,title,amount\n2026-10-03,Supermercado Sol Loja 12,150.30\n2026-10-04,Uber *Trip,22.90\n";
  const { rows } = parseCsv(csv, { invertSign: true });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { date: "2026-10-03", description: "Supermercado Sol Loja 12", amount: -150.3, installment: null });
});

test("CSV: semicolon, decimal comma, preamble and installment column (card statement style)", () => {
  const csv = [
    "Extrato de cartão",
    "",
    "Data de Compra;Nome no Cartão;Final do Cartão;Categoria;Descrição;Parcela;Valor (em R$)",
    "03/10/2026;ANA;0000;Compras;Supermercado Central Loja 3;2 de 3;1.250,90",
    "04/10/2026;ANA;0000;Saúde;Drogaria;Única;89,90",
  ].join("\n");
  const { rows } = parseCsv(csv, { invertSign: true });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].description, "Supermercado Central Loja 3");
  assert.equal(rows[0].amount, -1250.9);
  assert.equal(rows[0].installment, "2/3");
  assert.equal(rows[1].installment, null);
});

test("CSV: separate debit/credit columns and multiple description columns (bank statement style)", () => {
  const csv = [
    "Data Lançamento;Histórico;Descrição;Valor;Saldo",
    "05/10/2026;Pix enviado;Fulano de Tal;-100,00;1.000,00",
    "06/10/2026;Pix recebido;Beltrano;250,00;1.250,00",
  ].join("\n");
  const { rows } = parseCsv(csv);
  assert.equal(rows[0].description, "Pix enviado - Fulano de Tal");
  assert.equal(rows[0].amount, -100);
  assert.equal(rows[1].amount, 250);

  const csv2 = "Data,Histórico,Débito,Crédito\n05/10/2026,Padaria,12.50,\n06/10/2026,Salário,,5000.00\n";
  const r2 = parseCsv(csv2).rows;
  assert.equal(r2[0].amount, -12.5);
  assert.equal(r2[1].amount, 5000);
});

test("CSV: headerless file is guessed", () => {
  const csv = "05/10/2026,Mercado Central,-45.90\n06/10/2026,Posto Shell,-120.00\n";
  const { rows, warnings } = parseCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].description, "Mercado Central");
  assert.equal(rows[0].amount, -45.9);
  assert.ok(warnings.length > 0);
});

test("CSV: unusable file throws a readable error", () => {
  assert.throws(() => parseCsv("foo,bar\n1,2\n"), /Could not detect/);
});

test("OFX: SGML (no closing tags) and XML flavours", () => {
  const sgml = `OFXHEADER:100
DATA:OFXSGML
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261005120000[-3:BRT]
<TRNAMT>-45.90
<FITID>abc123
<MEMO>MERCADO CENTRAL &amp; CIA
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261006
<TRNAMT>5000,00
<FITID>abc124
<NAME>SALARIO
</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const rows = parseOfx(sgml);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { date: "2026-10-05", description: "MERCADO CENTRAL & CIA", amount: -45.9, externalId: "abc123" });
  assert.equal(rows[1].amount, 5000);
  assert.equal(rows[1].description, "SALARIO");

  const xml = "<OFX><STMTTRN><DTPOSTED>20261007</DTPOSTED><TRNAMT>-10.00</TRNAMT><FITID>x1</FITID><MEMO>Café</MEMO></STMTTRN></OFX>";
  assert.equal(parseOfx(xml)[0].amount, -10);
});

test("assignRefs is stable and keeps identical rows in one file", () => {
  const rows = [
    { date: "2026-10-05", description: "Cafe", amount: -10 },
    { date: "2026-10-05", description: "Cafe", amount: -10 },
  ];
  const a = assignRefs("csv", 1, rows);
  const b = assignRefs("csv", 1, rows);
  assert.notEqual(a[0], a[1]);
  assert.deepEqual(a, b);
  assert.notEqual(assignRefs("csv", 2, rows)[0], a[0]);
});

test("categorization follows the saved rules", () => {
  const rules = DEFAULT_RULES.map(([pattern], i) => ({ pattern, categoryId: i + 1 }));
  const idOf = (pattern: string) => rules.find((r) => r.pattern === normalizeText(pattern))!.categoryId;
  assert.equal(pickCategory("SUPERMERCADO*SOL 12", rules), idOf("Supermercado"));
  assert.equal(pickCategory("ATACADISTA CENTRAL", rules), idOf("Atacadista"));
  assert.equal(pickCategory("DROGARIA POPULAR", rules), idOf("Drogaria"));
  assert.equal(pickCategory("UBER* ONE", rules), idOf("Uber One"));
  assert.equal(pickCategory("UBER *TRIP HELP.UBER.COM", rules), idOf("Uber"));
  assert.equal(pickCategory("IOF COMPRA INTERNACIONAL", rules), idOf("IOF"));
  assert.equal(pickCategory("Bioformula Farmacia", rules), null);
  assert.equal(pickCategory("PAGAMENTO DE FATURA CARTAO", rules), idOf("Pagamento de fatura"));
});

test("rules of 4+ letters match the start of a word, because banks glue text to merchant names", () => {
  const rules = ["uber", "canva", "supermercado", "iof", "99", "uber one"].map((pattern, i) => ({ pattern, categoryId: i + 1 }));
  const idOf = (pattern: string) => rules.find((r) => r.pattern === pattern)!.categoryId;
  assert.equal(pickCategory("DL*UberRidesSao Paulo", rules), idOf("uber"));
  assert.equal(pickCategory("EBN *CANVA04952 01/12", rules), idOf("canva"));
  assert.equal(pickCategory("SUPERMERCADOS EXEMPLO", rules), idOf("supermercado"));
  assert.equal(pickCategory("UBER* ONE", rules), idOf("uber one"), "the longest rule still wins");
  // never in the middle of a word, and short rules still need the whole word
  assert.equal(pickCategory("Reuberson Comercio", rules), null);
  assert.equal(pickCategory("IOFERTA DA SEMANA", rules), null);
  assert.equal(pickCategory("PEDIDO 99510354", rules), null);
  assert.equal(pickCategory("99 RIDE", rules), idOf("99"));
});
