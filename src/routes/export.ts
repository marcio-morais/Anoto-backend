import { Router } from "express";
import { buildBackup } from "../backup.js";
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

exportRouter.get(
  "/export/backup.json",
  wrap(async (_req, res) => {
    res.set("Cache-Control", "no-store").json(await buildBackup(query));
  }),
);
