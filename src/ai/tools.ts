// The only way the model reaches the data: four read-only queries. Totals come from buildSummary, so the chat
// and the Resumo can't disagree. Nothing here returns account numbers, e-mails or user ids.
import { z } from "zod";
import { query } from "../db.js";
import { monthRange } from "../http.js";
import { loadNicknames, nicknameFor } from "../nicknames.js";
import { buildSummary, type SummaryTx } from "../summary.js";
import { normalizeText } from "../text.js";
import type { ToolSpec } from "./provider.js";

const MAX_ROWS = 50;
const DEFAULT_ROWS = 20;
const MAX_FILE_ROWS = 2000;

/** Entries the person can download. They go to the app with the answer, never to the model. */
export interface ChatFile {
  title: string;
  rows: { date: string; description: string; category: string; account: string | null; amount: number; installment: string | null }[];
}

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const dayLabel = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const round = (n: number) => Math.round(n * 100) / 100;

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "use YYYY-MM");
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")
  .refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), "this date does not exist");

const schemas = {
  month_totals: z.object({ month }),
  compare_months: z.object({ month_a: month, month_b: month }),
  search_transactions: z.object({
    category: z.string().max(100).optional(),
    text: z.string().max(100).optional(),
    from: day.optional(),
    to: day.optional(),
    order: z.enum(["date", "largest_expense"]).optional(),
    limit: z.coerce.number().int().min(1).optional(),
  }),
  committed_installments: z.object({ month }),
};

// Same rows the Resumo uses: manual entries already reconciled with an imported one are left out.
const SELECT = `
  select t.id, t.date, t.description, t.amount, t.installment,
         t.category_id as "categoryId", c.name as "categoryName", c.type as "categoryType",
         t.paid_by_user_id as "paidByUserId", t.is_shared as "isShared", t.split_percent as "splitPercent",
         a.name as "accountName"
  from transactions t left join categories c on c.id = t.category_id left join accounts a on a.id = t.account_id
  where t.matched_transaction_id is null`;

type Entry = SummaryTx & { accountName: string | null; original: string };

/** Entries as the app shows them: under their nickname, keeping the bank's text for searching. */
async function entries(sql: string, params: unknown[]): Promise<Entry[]> {
  const [rows, nicknames] = await Promise.all([query<Entry>(sql, params), loadNicknames()]);
  return rows.map((t) => ({ ...t, original: t.description, description: nicknameFor(t.description, nicknames)?.name ?? t.description }));
}

async function entriesOf(m: string) {
  const [start, end] = monthRange(m);
  return entries(`${SELECT} and t.date >= $1 and t.date < $2 order by t.date, t.id`, [start, end]);
}

const summaryOf = async (m: string) => buildSummary(await entriesOf(m), []);

function fileOf(title: string, entries: Entry[]): ChatFile | undefined {
  if (entries.length === 0) return undefined;
  const rows = entries.slice(0, MAX_FILE_ROWS).map((t) => ({
    date: t.date,
    description: t.description,
    category: t.categoryName ?? "Sem categoria",
    account: t.accountName?.trim() ?? null,
    amount: t.amount,
    installment: t.installment ?? null,
  }));
  return { title: title.charAt(0).toUpperCase() + title.slice(1), rows };
}

const byCategory = (lines: { category: string; total: number }[]) => lines.map((l) => ({ category: l.category, total: l.total }));
const row = (t: SummaryTx) => ({ date: t.date, description: t.description, amount: t.amount, category: t.categoryName ?? "Sem categoria" });

type Args<K extends keyof typeof schemas> = z.infer<(typeof schemas)[K]>;
type Outcome = { result: unknown; label: string | null; file?: ChatFile };

const impl: { [K in keyof typeof schemas]: (args: Args<K>) => Promise<Outcome> } = {
  async month_totals({ month: m }) {
    const s = await summaryOf(m);
    return {
      label: `totais de ${monthLabel(m)}`,
      result: {
        month: m,
        spent: s.expense,
        income: s.income,
        balance: s.net,
        transfers_not_counted: s.transfers,
        spent_by_category: byCategory(s.expenseByCategory),
        income_by_category: byCategory(s.incomeByCategory),
      },
    };
  },

  async compare_months({ month_a, month_b }) {
    const [a, b] = await Promise.all([summaryOf(month_a), summaryOf(month_b)]);
    const lines = new Map<string, { category: string; spent_a: number; spent_b: number }>();
    for (const [summary, key] of [[a, "spent_a"], [b, "spent_b"]] as const) {
      for (const l of summary.expenseByCategory) {
        const line = lines.get(l.category) ?? { category: l.category, spent_a: 0, spent_b: 0 };
        line[key] = l.total;
        lines.set(l.category, line);
      }
    }
    const changes = [...lines.values()]
      .map((l) => ({ ...l, difference: round(l.spent_b - l.spent_a) }))
      .sort((x, y) => Math.abs(y.difference) - Math.abs(x.difference));
    return {
      label: `comparou ${monthLabel(month_a)} e ${monthLabel(month_b)}`,
      result: { month_a, month_b, spent_a: a.expense, spent_b: b.expense, difference: round(b.expense - a.expense), changes },
    };
  },

  async search_transactions({ category, text, from, to, order, limit }) {
    let wanted: { name: string; type: string } | undefined;
    if (category) {
      const all = await query<{ name: string; type: string }>("select name, type from categories order by name");
      const key = normalizeText(category);
      wanted = all.find((c) => normalizeText(c.name) === key);
      if (!wanted && key !== "sem categoria") {
        return { label: null, result: { error: `unknown category "${category}". Existing: ${all.map((c) => c.name).join(", ")}, Sem categoria` } };
      }
    }
    const rows = await entries(
      `${SELECT} and ($1::date is null or t.date >= $1) and ($2::date is null or t.date <= $2) order by t.date desc, t.id desc`,
      [from ?? null, to ?? null],
    );
    const needle = text ? normalizeText(text) : "";
    const found = rows.filter((t) => {
      if (needle && !normalizeText(t.description).includes(needle) && !normalizeText(t.original).includes(needle)) return false;
      if (wanted) return t.categoryName === wanted.name;
      if (category) return t.categoryName === null;
      // bill payments and moves between own accounts are not spending: only when asked for by category
      return t.categoryType !== "transfer";
    });
    if (order === "largest_expense") found.sort((x, y) => x.amount - y.amount);
    const totals = buildSummary(found, []);

    const period = from && to ? `de ${dayLabel(from)} a ${dayLabel(to)}` : from ? `desde ${dayLabel(from)}` : to && `até ${dayLabel(to)}`;
    const subject = [category && (wanted?.name ?? "Sem categoria"), text && `"${text}"`].filter(Boolean).join(" ");
    const top = order === "largest_expense";
    const title = [subject || (top ? "maiores gastos" : "lançamentos"), period].filter(Boolean).join(", ");
    const filters = [
      category && `categoria ${wanted?.name ?? "Sem categoria"}`,
      text && `"${text}"`,
      period,
      order === "largest_expense" && "maiores gastos primeiro",
    ].filter(Boolean);
    return {
      // "the five largest" is a file of five; any other search downloads whole
      file: fileOf(title, top && limit ? found.slice(0, limit) : found),
      label: `buscou lançamentos${filters.length ? `: ${filters.join(", ")}` : ""}`,
      result: {
        count: found.length,
        total_spent: totals.expense,
        total_received: totals.income,
        ...(wanted?.type === "transfer" && { total_transfers: totals.transfers }),
        transactions: found.slice(0, Math.min(limit ?? DEFAULT_ROWS, MAX_ROWS)).map(row),
      },
    };
  },

  async committed_installments({ month: m }) {
    const entries = await entriesOf(m);
    const items = buildSummary(entries, []).expenseByCategory.flatMap((l) => l.items).filter((i) => i.installment);
    const listed = new Set(items.map((i) => i.id));
    items.sort((x, y) => x.date.localeCompare(y.date));
    return {
      file: fileOf(`parcelas de ${monthLabel(m)}`, entries.filter((t) => listed.has(t.id))),
      label: `parcelas de ${monthLabel(m)}`,
      result: {
        month: m,
        total: round(-items.reduce((s, i) => s + i.amount, 0)),
        transactions: items.slice(0, MAX_ROWS).map((i) => ({ date: i.date, description: i.description, amount: i.amount, installment: i.installment })),
      },
    };
  },
};

export async function runTool(name: string, args: unknown): Promise<Outcome> {
  if (!Object.hasOwn(schemas, name)) return { label: null, result: { error: `unknown function "${name}"` } };
  const key = name as keyof typeof schemas;
  // small models often send "" or null for what they don't want to filter by
  const given = Object.fromEntries(Object.entries(args ?? {}).filter(([, v]) => v !== null && v !== ""));
  const parsed = schemas[key].safeParse(given);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ");
    return { label: null, result: { error: detail } };
  }
  return (impl[key] as (a: unknown) => Promise<Outcome>)(parsed.data);
}

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ToolSpec => ({
  name,
  description,
  parameters: { type: "object", properties, required },
});

export async function toolSpecs(): Promise<ToolSpec[]> {
  const categories = await query<{ name: string }>("select name from categories order by name");
  const aMonth = { type: "string", description: "Month as YYYY-MM" };
  const aDay = { type: "string", description: "Date as YYYY-MM-DD, inclusive" };
  return [
    fn("month_totals", "Spending, income, balance and spending per category for one month.", { month: aMonth }, ["month"]),
    fn("compare_months", "Spending of two months and the difference per category (b minus a).", { month_a: aMonth, month_b: aMonth }, ["month_a", "month_b"]),
    fn(
      "search_transactions",
      "Entries matching the filters, with how many there are and their totals. Negative amount is money out. Newest first.",
      {
        category: { type: "string", description: `One of: ${categories.map((c) => c.name).join(", ")}, Sem categoria` },
        text: { type: "string", description: "Part of the description" },
        from: aDay,
        to: aDay,
        order: { type: "string", enum: ["date", "largest_expense"] },
        limit: { type: "integer", description: `Rows to return, ${DEFAULT_ROWS} by default, ${MAX_ROWS} at most` },
      },
    ),
    fn("committed_installments", "Installments registered in a month, past or future.", { month: aMonth }, ["month"]),
  ];
}
