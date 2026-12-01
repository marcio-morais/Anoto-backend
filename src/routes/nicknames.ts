import { Router } from "express";
import { z } from "zod";
import { cloudflareProvider } from "../ai/cloudflare.js";
import { aiFailure } from "../ai/failure.js";
import { suggestMerchant } from "../ai/merchant.js";
import { config } from "../config.js";
import { query } from "../db.js";
import { HttpError, idParam, wrap } from "../http.js";
import { loadNicknames } from "../nicknames.js";
import { normalizeText } from "../text.js";

export const nicknamesRouter = Router();

const body = z.object({
  // shorter patterns would rename far too much
  pattern: z.string().max(200).transform(normalizeText).pipe(z.string().min(3, "at least 3 letters or digits")),
  name: z.string().trim().min(1).max(100),
});

nicknamesRouter.get(
  "/nicknames",
  wrap(async (_req, res) => {
    res.json(await loadNicknames());
  }),
);

const suggestBody = z.object({ name: z.string().trim().min(2).max(200) });

// only a suggestion: nothing is saved
nicknamesRouter.post(
  "/nicknames/suggest",
  wrap(async (req, res) => {
    if (!config.ai.configured) throw new HttpError(503, "A IA não está configurada");
    const { name } = suggestBody.parse(req.body);
    try {
      res.json({ suggestion: await suggestMerchant(cloudflareProvider, name) });
    } catch (err) {
      aiFailure(err);
    }
  }),
);

// the same pattern again renames
nicknamesRouter.post(
  "/nicknames",
  wrap(async (req, res) => {
    const { pattern, name } = body.parse(req.body);
    const [row] = await query(
      `insert into nicknames (pattern, name) values ($1, $2)
       on conflict (pattern) do update set name = excluded.name
       returning id, pattern, name`,
      [pattern, name],
    );
    res.status(201).json(row);
  }),
);

nicknamesRouter.delete(
  "/nicknames/:id",
  wrap(async (req, res) => {
    const rows = await query("delete from nicknames where id = $1 returning id", [idParam(req.params.id)]);
    if (!rows.length) throw new HttpError(404, "Apelido não encontrado");
    res.status(204).end();
  }),
);
