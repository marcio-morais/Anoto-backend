import bcrypt from "bcryptjs";
import { query } from "./db.js";

/** Creates a user, or replaces name and password when the e-mail already exists. */
export async function saveUser(name: string, email: string, password: string): Promise<void> {
  const hash = await bcrypt.hash(password, 12);
  await query(
    `insert into users (name, email, password_hash) values ($1, lower($2), $3)
     on conflict (email) do update set name = excluded.name, password_hash = excluded.password_hash,
       token_version = users.token_version + 1`,
    [name, email, hash],
  );
}
