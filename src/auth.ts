import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "./config.js";
import { query } from "./db.js";
import { HttpError, wrap } from "./http.js";
import { sendPasswordResetEmail } from "./mailer.js";

export interface AuthUser {
  id: number;
  name: string;
  email: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/** Verifies the token and that no password change happened after it was issued. */
export const requireAuth = wrap(async (req: Request, _res: Response, next: NextFunction) => {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  let payload: AuthUser & { v?: number };
  try {
    payload = jwt.verify(token, config.jwtSecret) as unknown as AuthUser & { v?: number };
  } catch {
    throw new HttpError(401, "Not authenticated");
  }
  const [user] = await query<{ token_version: number }>("select token_version from users where id = $1", [payload.id]);
  // tokens issued before versioning have no `v` and count as version 0
  if (!user || user.token_version !== (payload.v ?? 0)) throw new HttpError(401, "Not authenticated");
  req.user = { id: payload.id, name: payload.name, email: payload.email };
  next();
});

// Minimal brute-force protection: 8 failed attempts per ip+email every 10 minutes.
const failures = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 8;

export const authRouter = Router();

type SessionUser = AuthUser & { token_version: number };

function issueSession(user: SessionUser): { token: string; user: AuthUser } {
  const authUser: AuthUser = { id: user.id, name: user.name, email: user.email };
  return { token: jwt.sign({ ...authUser, v: user.token_version }, config.jwtSecret, { expiresIn: "30d" }), user: authUser };
}

authRouter.post(
  "/login",
  wrap(async (req, res) => {
    const { email, password } = z.object({ email: z.string().email().max(254), password: z.string().min(1) }).parse(req.body);
    const key = `${req.ip}|${email.toLowerCase()}`;
    const entry = failures.get(key);
    if (entry && entry.resetAt > Date.now() && entry.count >= MAX_FAILURES) {
      throw new HttpError(429, "Too many attempts. Try again in a few minutes.");
    }

    const [user] = await query<SessionUser & { password_hash: string }>(
      "select id, name, email, token_version, password_hash from users where lower(email) = lower($1)",
      [email],
    );
    const ok = user ? await bcrypt.compare(password, user.password_hash) : false;
    if (!user || !ok) {
      const current = entry && entry.resetAt > Date.now() ? entry : { count: 0, resetAt: Date.now() + WINDOW_MS };
      current.count++;
      failures.set(key, current);
      throw new HttpError(401, "Invalid email or password");
    }
    failures.delete(key);

    res.json(issueSession(user));
  }),
);

authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// ---- Password reset by e-mail, password change and profile ------------------------------------

const HOUR_MS = 60 * 60 * 1000;
const RESET_TTL_MINUTES = 30;
const hits = new Map<string, { count: number; resetAt: number }>();

/** Counts a hit for `key` and says whether it went over `max` within the window. */
function tooMany(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = hits.get(key);
  const current = entry && entry.resetAt > now ? entry : { count: 0, resetAt: now + windowMs };
  current.count++;
  hits.set(key, current);
  return current.count > max;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const passwordSchema = z.string().min(8, "at least 8 characters").max(200);

// Always answers the same way so the endpoint does not reveal which e-mails have an account.
authRouter.post(
  "/forgot-password",
  wrap(async (req, res) => {
    const { email } = z.object({ email: z.string().email().max(254) }).parse(req.body);
    if (tooMany(`forgot-ip|${req.ip}`, 10, HOUR_MS)) throw new HttpError(429, "Too many attempts. Try again later.");
    const skip = tooMany(`forgot-mail|${email.toLowerCase()}`, 3, HOUR_MS);

    const [user] = skip
      ? []
      : await query<{ id: number; name: string; email: string }>(
          "select id, name, email from users where lower(email) = lower($1)",
          [email],
        );
    if (user) {
      // a new request invalidates the previous links
      await query("update password_resets set used_at = now() where user_id = $1 and used_at is null", [user.id]);
      const resetToken = randomBytes(32).toString("base64url");
      await query(
        `insert into password_resets (user_id, token_hash, expires_at)
         values ($1, $2, now() + ($3 || ' minutes')::interval)`,
        [user.id, sha256(resetToken), String(RESET_TTL_MINUTES)],
      );
      const link = `${config.appUrl}/?reset=${resetToken}`;
      // not awaited on purpose: the response time must not depend on the account existing
      sendPasswordResetEmail(user.email, user.name, link).catch((err: Error) =>
        console.error("Password reset email failed:", err.message),
      );
    }
    res.json({ ok: true });
  }),
);

authRouter.post(
  "/reset-password",
  wrap(async (req, res) => {
    const { token: resetToken, password } = z
      .object({ token: z.string().min(20).max(200), password: passwordSchema })
      .parse(req.body);
    if (tooMany(`reset-ip|${req.ip}`, 20, HOUR_MS)) throw new HttpError(429, "Too many attempts. Try again later.");

    // Single atomic update: a token can only be redeemed once, even with concurrent requests.
    const [row] = await query<{ user_id: number }>(
      `update password_resets set used_at = now()
       where token_hash = $1 and used_at is null and expires_at > now()
       returning user_id`,
      [sha256(resetToken)],
    );
    if (!row) throw new HttpError(400, "Reset link is invalid or has expired");

    await query("update users set password_hash = $1, token_version = token_version + 1 where id = $2", [
      await bcrypt.hash(password, 12),
      row.user_id,
    ]);
    await query("update password_resets set used_at = now() where user_id = $1 and used_at is null", [row.user_id]);
    res.json({ ok: true });
  }),
);

/** Throws 429 when the user already failed the current-password check too many times. */
function assertNotLocked(userId: number) {
  const entry = hits.get(`change-pw|${userId}`);
  if (entry && entry.resetAt > Date.now() && entry.count >= MAX_FAILURES) {
    throw new HttpError(429, "Too many attempts. Try again in a few minutes.");
  }
}

/** For destructive actions: checks the logged user's password, with the same lockout as a password change. */
export async function confirmPassword(userId: number, password: string): Promise<void> {
  assertNotLocked(userId);
  const [user] = await query<{ password_hash: string }>("select password_hash from users where id = $1", [userId]);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    tooMany(`change-pw|${userId}`, MAX_FAILURES, WINDOW_MS);
    // 400, not 401: the session is fine and the app must not log the user out
    throw new HttpError(400, "Current password is incorrect");
  }
  hits.delete(`change-pw|${userId}`);
}

authRouter.post(
  "/change-password",
  requireAuth,
  wrap(async (req, res) => {
    const { currentPassword, newPassword } = z
      .object({ currentPassword: z.string().min(1), newPassword: passwordSchema })
      .parse(req.body);
    const userId = req.user!.id;
    assertNotLocked(userId);

    const [user] = await query<{ password_hash: string }>("select password_hash from users where id = $1", [userId]);
    if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
      tooMany(`change-pw|${userId}`, MAX_FAILURES, WINDOW_MS);
      throw new HttpError(400, "Current password is incorrect");
    }
    hits.delete(`change-pw|${userId}`);
    const [updated] = await query<SessionUser>(
      `update users set password_hash = $1, token_version = token_version + 1
       where id = $2 returning id, name, email, token_version`,
      [await bcrypt.hash(newPassword, 12), userId],
    );
    await query("update password_resets set used_at = now() where user_id = $1 and used_at is null", [userId]);
    // a fresh token keeps this device logged in
    res.json({ ok: true, ...issueSession(updated) });
  }),
);

// Name and e-mail. Changing the e-mail needs the current password. Returns a fresh token because
// the name and e-mail are embedded in it.
authRouter.patch(
  "/me",
  requireAuth,
  wrap(async (req, res) => {
    const body = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        email: z.string().trim().email().max(200).optional(),
        currentPassword: z.string().optional(),
      })
      .parse(req.body);
    const userId = req.user!.id;
    const [current] = await query<{ email: string; password_hash: string }>(
      "select email, password_hash from users where id = $1",
      [userId],
    );
    if (!current) throw new HttpError(404, "User not found");

    if (body.email && body.email.toLowerCase() !== current.email.toLowerCase()) {
      assertNotLocked(userId);
      if (!body.currentPassword || !(await bcrypt.compare(body.currentPassword, current.password_hash))) {
        tooMany(`change-pw|${userId}`, MAX_FAILURES, WINDOW_MS);
        throw new HttpError(400, "Current password is required to change the e-mail");
      }
      hits.delete(`change-pw|${userId}`);
    }

    try {
      const [updated] = await query<SessionUser>(
        `update users set name = coalesce($1, name), email = coalesce(lower($2), email)
         where id = $3 returning id, name, email, token_version`,
        [body.name ?? null, body.email ?? null, userId],
      );
      res.json(issueSession(updated));
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new HttpError(409, "E-mail already in use");
      throw err;
    }
  }),
);
