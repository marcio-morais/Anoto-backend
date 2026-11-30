import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { pickCategory } from "../categorize.js";
import { query, withTx } from "../db.js";
import { HttpError, wrap } from "../http.js";
import { assignRefs, type ParsedRow } from "../importers/common.js";
import { parseCsv } from "../importers/csv.js";
import { parseOfx } from "../importers/ofx.js";
import { decodeText } from "../text.js";
import { loadRules } from "./categories.js";

export const importRouter = Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

importRouter.post(
  "/import",
  upload.single("file"),
  wrap(async (req, res) => {
    if (!req.file) throw new HttpError(400, "Attach a file in the 'file' field");
    const fields = z
      .object({
        accountId: z.coerce.number().int(),
        // credit card exports usually list purchases as positive numbers
        invertSign: z.enum(["true", "false"]).default("false"),
      })
      .parse(req.body);

    const [account] = await query<{ id: number; owner_user_id: number | null }>(
      "select id, owner_user_id from accounts where id = $1",
      [fields.accountId],
    );
    if (!account) throw new HttpError(404, "Account not found");

    const name = req.file.originalname;
    const lower = name.toLowerCase();
    const text = decodeText(req.file.buffer);

    let sourceType: "csv" | "ofx";
    let rows: ParsedRow[];
    let warnings: string[] = [];
    try {
      if (lower.endsWith(".ofx") || lower.endsWith(".qfx") || /<OFX>/i.test(text.slice(0, 2000))) {
        sourceType = "ofx";
        rows = parseOfx(text);
        if (fields.invertSign === "true") rows = rows.map((r) => ({ ...r, amount: -r.amount }));
      } else if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
        sourceType = "csv";
        const parsed = parseCsv(text, { invertSign: fields.invertSign === "true" });
        rows = parsed.rows;
        warnings = parsed.warnings;
      } else {
        throw new Error("Unsupported file type. Send a .csv or .ofx file.");
      }
    } catch (err) {
      throw new HttpError(422, err instanceof Error ? err.message : "Could not read the file");
    }

    const refs = assignRefs(sourceType, account.id, rows);
    const rules = await loadRules();
    const paidBy = account.owner_user_id ?? req.user!.id;

    const result = await withTx(async (client) => {
      const imp = await client.query(
        `insert into imports (file_name, source_type, account_id, imported_by, rows_total)
         values ($1, $2, $3, $4, $5) returning id`,
        [name, sourceType, account.id, req.user!.id, rows.length],
      );
      const importId: number = imp.rows[0].id;
      let imported = 0;
      let categorized = 0;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const categoryId = pickCategory(row.description, rules);
        const ins = await client.query(
          `insert into transactions
             (account_id, date, description, amount, category_id, source, paid_by_user_id,
              installment, external_ref, import_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           on conflict (external_ref) where external_ref is not null do nothing
           returning id`,
          [account.id, row.date, row.description, row.amount, categoryId, sourceType, paidBy, row.installment ?? null, refs[i], importId],
        );
        if (ins.rowCount) {
          imported++;
          if (categoryId) categorized++;
        }
      }
      await client.query("update imports set rows_new = $2 where id = $1", [importId, imported]);
      return { importId, imported, categorized };
    });

    res.status(201).json({
      fileName: name,
      type: sourceType,
      total: rows.length,
      imported: result.imported,
      duplicates: rows.length - result.imported,
      categorized: result.categorized,
      warnings,
    });
  }),
);

importRouter.get(
  "/imports",
  wrap(async (_req, res) => {
    res.json(
      await query(
        `select i.id, i.file_name as "fileName", i.source_type as "sourceType", i.imported_at as "importedAt",
                i.rows_total as "rowsTotal", i.rows_new as "rowsNew", a.name as "accountName"
         from imports i left join accounts a on a.id = i.account_id
         order by i.imported_at desc limit 30`,
      ),
    );
  }),
);
