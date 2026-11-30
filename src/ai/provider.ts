/** What the chat needs from a language model. Each provider is one file that implements AiProvider. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string; // JSON, as the model wrote it
}

export type AiMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

export interface AiReply {
  text: string;
  toolCalls: ToolCall[];
}

export interface AiProvider {
  chat(messages: AiMessage[], tools: ToolSpec[]): Promise<AiReply>;
}

export class AiError extends Error {
  constructor(
    public kind: "quota" | "unavailable",
    message: string,
  ) {
    super(message);
  }
}
