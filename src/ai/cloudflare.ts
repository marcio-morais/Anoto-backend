// Cloudflare Workers AI, through its OpenAI-compatible endpoint.
import { config } from "../config.js";
import { AiError, type AiMessage, type AiProvider } from "./provider.js";

const DEFAULT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const TIMEOUT_MS = 60_000;

const wire = (m: AiMessage) => {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  if (m.role === "assistant" && m.toolCalls?.length) {
    return {
      role: "assistant",
      content: m.content,
      tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
    };
  }
  return { role: m.role, content: m.content };
};

export const cloudflareProvider: AiProvider = {
  async chat(messages, tools) {
    const { accountId, token, model } = config.ai;
    let message: any;
    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: model || DEFAULT_MODEL,
          messages: messages.map(wire),
          ...(tools.length && { tools: tools.map((t) => ({ type: "function", function: t })) }),
          temperature: 0,
          max_tokens: 2000,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        const detail = (await res.text()).slice(0, 300);
        throw new AiError(res.status === 429 ? "quota" : "unavailable", `Workers AI ${res.status}: ${detail}`);
      }
      message = ((await res.json()) as any)?.choices?.[0]?.message;
    } catch (err) {
      if (err instanceof AiError) throw err;
      throw new AiError("unavailable", `Workers AI request failed: ${err instanceof Error ? err.message : err}`);
    }
    if (!message) throw new AiError("unavailable", "Workers AI answered without a message");
    return {
      text: typeof message.content === "string" ? message.content.trim() : "",
      toolCalls: (message.tool_calls ?? []).map((c: any, i: number) => ({
        id: c.id || `call-${i}`,
        name: c.function?.name ?? "",
        arguments: c.function?.arguments ?? "",
      })),
    };
  },
};
