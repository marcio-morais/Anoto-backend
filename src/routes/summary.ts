import { Router } from "express";
import { query } from "../db.js";
import { accountIds, monthRange, wrap } from "../http.js";
import { buildSummary, type SummaryTx } from "../summary.js";

export const summaryRouter = Router();

summaryRouter.get(
  "/summary",
  wrap(async (req, res) => {
    const month = String(req.query.month ?? new Date().toISOString().slice(0, 7));
    const [start, end] = monthRange(month);
    const accounts = accountIds(req.query.accounts);
    const [txs, users] = await Promise.all([
      query<SummaryTx>(
        `select t.id, t.date, t.description, t.amount, t.installment,
                t.category_id as "categoryId", c.name as "categoryName", c.type as "categoryType",
                t.paid_by_user_id as "paidByUserId", t.is_shared as "isShared", t.split_percent as "splitPercent"
         from transactions t left join categories c on c.id = t.category_id
         where t.date >= $1 and t.date < $2 and t.matched_transaction_id is null
           and ($3::int[] is null or t.account_id = any($3::int[]))`,
        [start, end, accounts ?? null],
      ),
      query<{ id: number; name: string }>("select id, name from users order by id"),
    ]);
    res.json({ month, ...buildSummary(txs, users) });
  }),
);
