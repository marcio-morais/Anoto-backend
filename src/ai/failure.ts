import { HttpError } from "../http.js";
import { AiError } from "./provider.js";

/** What the web app sees when the provider fails. Anything else is thrown as it came. */
export function aiFailure(err: unknown): never {
  if (!(err instanceof AiError)) throw err;
  console.error(err.message);
  // never pass the provider's 401/403 on: the web app would take it as an expired session
  if (err.kind === "quota") throw new HttpError(429, "A cota gratuita da IA acabou por agora. Tente mais tarde.");
  throw new HttpError(502, "A IA não respondeu. Tente de novo em instantes.");
}
