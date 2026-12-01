import { Router } from "express";
import { z } from "zod";
import { answerQuestion } from "../ai/chat.js";
import { cloudflareProvider } from "../ai/cloudflare.js";
import { aiFailure } from "../ai/failure.js";
import { config } from "../config.js";
import { HttpError, wrap } from "../http.js";

export const chatRouter = Router();

const body = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) }))
    .min(1)
    .max(10)
    .refine((m) => m.at(-1)?.role === "user", "the last message must be a question"),
});

// "2026-11-30" in Brazil, whatever the server clock's time zone is
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

chatRouter.post(
  "/chat",
  wrap(async (req, res) => {
    // Only one provider today. A new one is a file next to cloudflare.ts, picked here by config.ai.provider.
    if (!config.ai.configured) throw new HttpError(503, "O chat não está configurado");
    const { messages } = body.parse(req.body);
    try {
      res.json(await answerQuestion(cloudflareProvider, messages, today()));
    } catch (err) {
      aiFailure(err);
    }
  }),
);
