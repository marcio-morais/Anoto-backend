// Names the person gives to the bank's unreadable descriptions. They only change what is shown and what the
// search finds: the entry keeps the bank's text, which dedup, rules and exports still use.
import { pickRule } from "./categorize.js";
import { query } from "./db.js";

export interface Nickname {
  id: number;
  pattern: string; // normalized
  name: string;
}

export const loadNicknames = () => query<Nickname>("select id, pattern, name from nicknames order by name, id");

export const nicknameFor = (description: string, nicknames: Nickname[]) => pickRule(description, nicknames);
