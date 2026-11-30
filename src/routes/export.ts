import { Router } from "express";
import { query } from "../db.js";
import { toCsv, type ExportRow } from "../export.js";
import { wrap } from "../http.js";
import { TX_SELECT } from "./transactions.js";

export const exportRouter = Router();

exportRouter.get(
  "/export/transactions.csv",
  wrap(async (_req, res) => {
    const rows = await query<ExportRow>(`${TX_SELECT} order by t.date, t.id`);
    res.set("Cache-Control", "no-store").type("text/csv; charset=utf-8").send(toCsv(rows));
  }),
);

/** Every data table. Password hashes, token versions and reset tokens are left out on purpose. */
exportRouter.get(
  "/export/backup.json",
  wrap(async (_req, res) => {
    const [users, categories, categoryRules, accounts, pluggyItems, imports, transactions] = await Promise.all([
      query(`select id, name, email, created_at as "createdAt" from users order by id`),
      query("select * from categories order by id"),
      query("select * from category_rules order by id"),
      query("select * from accounts order by id"),
      query("select * from pluggy_items order by item_id"),
      query("select * from imports order by id"),
      query("select * from transactions order by id"),
    ]);
    res.set("Cache-Control", "no-store").json({
      app: "anoto",
      version: 1,
      exportedAt: new Date().toISOString(),
      users,
      categories,
      categoryRules,
      accounts,
      pluggyItems,
      imports,
      transactions,
    });
  }),
);
