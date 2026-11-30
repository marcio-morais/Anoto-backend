/** Destructive data actions: reset and restore, each behind the password and a typed word, with a copy first. */
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { confirmPassword } from "../auth.js";
import { BackupError, parseBackup, replaceData, runOn, saveSnapshot, wipeData, type Backup } from "../backup.js";
import { query, withTx } from "../db.js";
import { HttpError, idParam, wrap } from "../http.js";

export const dataRouter = Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

async function snapshotData(id: number): Promise<unknown> {
  const [row] = await query<{ data: unknown }>("select data from data_snapshots where id = $1", [id]);
  if (!row) throw new HttpError(404, "Copy not found");
  return row.data;
}

/** The backup comes either from an uploaded file or from a server copy. */
async function incomingBackup(file: Express.Multer.File | undefined, snapshotId: unknown): Promise<Backup | null> {
  if (!file && !snapshotId) return null;
  let input: unknown;
  if (file) {
    try {
      input = JSON.parse(file.buffer.toString("utf8").replace(/^﻿/, ""));
    } catch {
      throw new HttpError(422, "This file is not an Anotô backup");
    }
  } else {
    input = await snapshotData(idParam(String(snapshotId)));
  }
  try {
    return parseBackup(input);
  } catch (err) {
    if (err instanceof BackupError) throw new HttpError(422, err.message);
    throw err;
  }
}

dataRouter.get(
  "/data/snapshots",
  wrap(async (_req, res) => {
    res.json(
      await query(
        `select id, reason, created_at as "createdAt", transactions_count as transactions
         from data_snapshots order by id desc`,
      ),
    );
  }),
);

dataRouter.get(
  "/data/snapshots/:id",
  wrap(async (req, res) => {
    res.set("Cache-Control", "no-store").json(await snapshotData(idParam(req.params.id)));
  }),
);

/** What would be replaced and by what, so an old file is noticed before confirming. */
dataRouter.post(
  "/data/preview",
  upload.single("file"),
  wrap(async (req, res) => {
    const incoming = await incomingBackup(req.file, req.body?.snapshotId);
    const [current] = await query(
      `select (select count(*)::int from transactions) as transactions, (select count(*)::int from accounts) as accounts,
              (select count(*)::int from categories) as categories, (select count(*)::int from category_rules) as rules`,
    );
    res.json({
      current,
      exportedAt: incoming?.exportedAt ?? null,
      incoming: incoming && {
        transactions: incoming.transactions.length,
        accounts: incoming.accounts.length,
        categories: incoming.categories.length,
        rules: incoming.categoryRules.length,
      },
    });
  }),
);

dataRouter.post(
  "/data/reset",
  wrap(async (req, res) => {
    const { password } = z.object({ password: z.string().min(1), confirm: z.literal("APAGAR") }).parse(req.body);
    await confirmPassword(req.user!.id, password);
    await withTx(async (client) => {
      const run = runOn(client);
      await saveSnapshot(run, "reset", req.user!.id);
      await wipeData(run);
    });
    res.json({ ok: true });
  }),
);

dataRouter.post(
  "/data/restore",
  upload.single("file"),
  wrap(async (req, res) => {
    const body = z
      .object({ password: z.string().min(1), confirm: z.literal("RESTAURAR"), snapshotId: z.string().optional() })
      .parse(req.body);
    await confirmPassword(req.user!.id, body.password);
    // read before saving the new copy, which may push this one out
    const backup = await incomingBackup(req.file, body.snapshotId);
    if (!backup) throw new HttpError(400, "Send a backup file or choose a copy");
    try {
      await withTx(async (client) => {
        const run = runOn(client);
        await saveSnapshot(run, "restore", req.user!.id);
        await replaceData(run, backup);
      });
    } catch (err) {
      // Postgres classes 22 (bad value) and 23 (constraint): the file's content is the problem
      const code = (err as { code?: string }).code ?? "";
      if (err instanceof BackupError || /^2[23]/.test(code)) throw new HttpError(422, "The backup is inconsistent; nothing was changed");
      throw err;
    }
    res.json({ ok: true });
  }),
);
