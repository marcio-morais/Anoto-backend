import { Router } from "express";
import { z } from "zod";
import { query, withTx } from "../db.js";
import { HttpError, wrap } from "../http.js";
import { normalizeText } from "../text.js";

export const reconcileRouter = Router();

interface Pair {
  mId: number;
  mDate: string;
  mDescription: string;
  mAmount: number;
  iId: number;
  iDate: string;
  iDescription: string;
  iAmount: number;
  iSource: string;
  dayDiff: number;
}

function tokenOverlap(a: string, b: string): number {
  const ta = new Set(normalizeText(a).split(" ").filter((t) => t.length > 2));
  const tb = new Set(normalizeText(b).split(" ").filter((t) => t.length > 2));
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / Math.min(ta.size, tb.size);
}

/** Manual rows vs imported/Pluggy rows with the same amount and a date within 4 days. */
export async function findCandidates(): Promise<Pair[]> {
  const rows = await query<Omit<Pair, "dayDiff"> & { dayDiff: number }>(
    `select m.id as "mId", m.date as "mDate", m.description as "mDescription", m.amount as "mAmount",
            i.id as "iId", i.date as "iDate", i.description as "iDescription", i.amount as "iAmount",
            i.source as "iSource", abs(i.date - m.date)::int as "dayDiff"
     from transactions m
     join transactions i
       on i.source <> 'manual'
      and abs(i.amount - m.amount) < 0.005
      and abs(i.date - m.date) <= 4
     where m.source = 'manual'
       and m.matched_transaction_id is null
       and not exists (select 1 from transactions x where x.matched_transaction_id = i.id)
     order by m.date desc, m.id`,
  );
  return rows;
}

reconcileRouter.get(
  "/reconcile/suggestions",
  wrap(async (_req, res) => {
    const pairs = await findCandidates();
    const grouped = new Map<number, Pair[]>();
    for (const p of pairs) grouped.set(p.mId, [...(grouped.get(p.mId) ?? []), p]);

    const suggestions = [...grouped.values()].map((candidates) => {
      const ranked = candidates
        .map((c) => ({ ...c, score: tokenOverlap(c.mDescription, c.iDescription) * 2 - c.dayDiff * 0.3 }))
        .sort((a, b) => b.score - a.score);
      const first = ranked[0];
      return {
        manual: { id: first.mId, date: first.mDate, description: first.mDescription, amount: first.mAmount },
        candidates: ranked.map((c) => ({
          id: c.iId,
          date: c.iDate,
          description: c.iDescription,
          amount: c.iAmount,
          source: c.iSource,
          dayDiff: c.dayDiff,
        })),
      };
    });
    res.json(suggestions);
  }),
);

async function matchPair(manualId: number, importedId: number) {
  await withTx(async (client) => {
    const manual = (await client.query("select * from transactions where id = $1 for update", [manualId])).rows[0];
    const imported = (await client.query("select * from transactions where id = $1 for update", [importedId])).rows[0];
    if (!manual || !imported) throw new HttpError(404, "Transaction not found");
    if (manual.source !== "manual" || imported.source === "manual") {
      throw new HttpError(400, "Match a manual entry with an imported or Pluggy entry");
    }
    if (manual.matched_transaction_id) throw new HttpError(409, "This manual entry is already reconciled");
    const taken = await client.query("select 1 from transactions where matched_transaction_id = $1", [importedId]);
    if (taken.rowCount) throw new HttpError(409, "The imported entry is already reconciled");

    // The imported row is the source of truth for date/amount; it inherits what the user typed by hand.
    await client.query(
      `update transactions set
         category_id = coalesce($2, category_id),
         paid_by_user_id = coalesce($3, paid_by_user_id),
         is_shared = $4 or is_shared,
         split_percent = case when $4 then $5 else split_percent end,
         notes = coalesce(notes, $6),
         updated_at = now()
       where id = $1`,
      [importedId, manual.category_id, manual.paid_by_user_id, manual.is_shared, manual.split_percent, manual.notes],
    );
    await client.query("update transactions set matched_transaction_id = $2, updated_at = now() where id = $1", [
      manualId,
      importedId,
    ]);
  });
}

reconcileRouter.post(
  "/reconcile/match",
  wrap(async (req, res) => {
    const body = z.object({ manualId: z.number().int(), importedId: z.number().int() }).parse(req.body);
    await matchPair(body.manualId, body.importedId);
    res.json({ ok: true });
  }),
);

reconcileRouter.post(
  "/reconcile/unmatch",
  wrap(async (req, res) => {
    const body = z.object({ manualId: z.number().int() }).parse(req.body);
    await query("update transactions set matched_transaction_id = null, updated_at = now() where id = $1", [
      body.manualId,
    ]);
    res.json({ ok: true });
  }),
);

/** Matches every pair that is unambiguous: one candidate for the manual row, one manual row for that candidate. */
reconcileRouter.post(
  "/reconcile/auto",
  wrap(async (_req, res) => {
    const pairs = await findCandidates();
    const byManual = new Map<number, Pair[]>();
    const byImported = new Map<number, Pair[]>();
    for (const p of pairs) {
      byManual.set(p.mId, [...(byManual.get(p.mId) ?? []), p]);
      byImported.set(p.iId, [...(byImported.get(p.iId) ?? []), p]);
    }
    let matched = 0;
    for (const p of pairs) {
      if (byManual.get(p.mId)!.length === 1 && byImported.get(p.iId)!.length === 1) {
        await matchPair(p.mId, p.iId);
        matched++;
      }
    }
    res.json({ matched, ambiguous: byManual.size - matched });
  }),
);
