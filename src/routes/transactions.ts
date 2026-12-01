import { Router } from "express";
import { z } from "zod";
import { pickCategory } from "../categorize.js";
import { query } from "../db.js";
import { accountIds, HttpError, idParam, monthRange, wrap } from "../http.js";
import { loadNicknames, nicknameFor } from "../nicknames.js";
import { loadRules } from "./categories.js";

export const transactionsRouter = Router();

export const TX_SELECT = `
  select t.id, t.date, t.description, t.amount,
         t.category_id as "categoryId", c.name as "categoryName", c.type as "categoryType",
         t.account_id as "accountId", a.name as "accountName",
         t.source, t.paid_by_user_id as "paidByUserId", u.name as "paidByName",
         t.is_shared as "isShared", t.split_percent as "splitPercent",
         t.status, t.due_date as "dueDate", t.installment, t.notes,
         t.matched_transaction_id as "matchedTransactionId",
         exists (select 1 from transactions m where m.matched_transaction_id = t.id) as "hasManualMatch"
  from transactions t
  left join categories c on c.id = t.category_id
  left join accounts a on a.id = t.account_id
  left join users u on u.id = t.paid_by_user_id`;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");

const txBody = z.object({
  date: isoDate,
  description: z.string().trim().min(1).max(300),
  amount: z
    .number()
    .finite()
    .refine((v) => v !== 0, "amount cannot be zero"),
  categoryId: z.number().int().nullable().optional(),
  accountId: z.number().int().nullable().optional(),
  paidByUserId: z.number().int().nullable().optional(),
  isShared: z.boolean().optional(),
  splitPercent: z.number().min(0).max(100).optional(),
  status: z.enum(["pending", "paid"]).optional(),
  dueDate: isoDate.nullable().optional(),
  installment: z.string().max(20).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

const COLUMNS: Record<keyof z.infer<typeof txBody>, string> = {
  date: "date",
  description: "description",
  amount: "amount",
  categoryId: "category_id",
  accountId: "account_id",
  paidByUserId: "paid_by_user_id",
  isShared: "is_shared",
  splitPercent: "split_percent",
  status: "status",
  dueDate: "due_date",
  installment: "installment",
  notes: "notes",
};

transactionsRouter.get(
  "/transactions",
  wrap(async (req, res) => {
    const q = z
      .object({
        month: z.string().optional(),
        categoryId: z.coerce.number().int().optional(),
        accountId: z.coerce.number().int().optional(),
        status: z.enum(["pending", "paid"]).optional(),
        shared: z.enum(["1", "0"]).optional(),
        uncategorized: z.enum(["1"]).optional(),
        q: z.string().optional(),
      })
      .parse(req.query);

    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace("?", `$${params.length}`));
    };
    if (q.month) {
      const [start, end] = monthRange(q.month);
      add("t.date >= ?", start);
      add("t.date < ?", end);
    }
    if (q.categoryId) add("t.category_id = ?", q.categoryId);
    if (q.accountId) add("t.account_id = ?", q.accountId);
    const accounts = accountIds(req.query.accounts);
    if (accounts) add("t.account_id = any(?::int[])", accounts);
    if (q.status) add("t.status = ?", q.status);
    if (q.shared) add("t.is_shared = ?", q.shared === "1");
    if (q.uncategorized) where.push("t.category_id is null");
    const nicknames = await loadNicknames();
    const needle = q.q?.toLowerCase() ?? "";
    // a search for a nickname cannot be done in SQL: fetch everything the other filters allow and pick here
    const byNickname = needle !== "" && nicknames.some((n) => n.name.toLowerCase().includes(needle));
    if (q.q && !byNickname) add("t.description ilike ?", `%${q.q}%`);

    const found = await query<{ description: string }>(
      `${TX_SELECT} ${where.length ? "where " + where.join(" and ") : ""}
       order by t.date desc, t.id desc ${byNickname ? "" : "limit 2000"}`,
      params,
    );
    let rows = found.map((t) => {
      const nickname = nicknameFor(t.description, nicknames);
      return { ...t, nickname: nickname?.name ?? null, nicknameId: nickname?.id ?? null };
    });
    if (byNickname) {
      rows = rows.filter((t) => t.description.toLowerCase().includes(needle) || t.nickname?.toLowerCase().includes(needle)).slice(0, 2000);
    }
    res.json(rows);
  }),
);

transactionsRouter.post(
  "/transactions",
  wrap(async (req, res) => {
    const body = txBody.parse(req.body);
    let categoryId = body.categoryId ?? null;
    if (categoryId === null) categoryId = pickCategory(body.description, await loadRules());

    const [row] = await query<{ id: number }>(
      `insert into transactions
         (date, description, amount, category_id, account_id, source, paid_by_user_id,
          is_shared, split_percent, status, due_date, installment, notes)
       values ($1, $2, $3, $4, $5, 'manual', $6, $7, $8, $9, $10, $11, $12)
       returning id`,
      [
        body.date,
        body.description,
        body.amount,
        categoryId,
        body.accountId ?? null,
        body.paidByUserId ?? req.user!.id,
        body.isShared ?? false,
        body.splitPercent ?? 50,
        body.status ?? "paid",
        body.dueDate ?? null,
        body.installment ?? null,
        body.notes ?? null,
      ],
    );
    const [created] = await query(`${TX_SELECT} where t.id = $1`, [row.id]);
    res.status(201).json(created);
  }),
);

transactionsRouter.patch(
  "/transactions/:id",
  wrap(async (req, res) => {
    const id = idParam(req.params.id);
    const body = txBody.partial().parse(req.body);
    const sets: string[] = [];
    const params: unknown[] = [id];
    for (const [key, column] of Object.entries(COLUMNS)) {
      const value = (body as Record<string, unknown>)[key];
      if (value === undefined) continue;
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    }
    if (sets.length === 0) throw new HttpError(400, "Nothing to update");
    const updated = await query<{ id: number }>(
      `update transactions set ${sets.join(", ")}, updated_at = now() where id = $1 returning id`,
      params,
    );
    if (updated.length === 0) throw new HttpError(404, "Transaction not found");
    const [row] = await query(`${TX_SELECT} where t.id = $1`, [id]);
    res.json(row);
  }),
);

transactionsRouter.delete(
  "/transactions/:id",
  wrap(async (req, res) => {
    await query("delete from transactions where id = $1", [idParam(req.params.id)]);
    res.status(204).end();
  }),
);
