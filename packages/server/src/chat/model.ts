import Anthropic from "@anthropic-ai/sdk";
import type { ChatMessage } from "./validation";
import type { TokenUsage } from "./pricing";

export interface ModelReply {
  text: string;
  model: string;
  usage: TokenUsage;
  /** True when the model declined to answer (stop reason "refusal"). */
  refused: boolean;
}

/** The only thing the chat engine needs from an AI provider, so the provider is a setting and tests can fake it. */
export interface ChatModel {
  readonly name: string;
  complete(args: { system: string; messages: ChatMessage[]; maxTokens: number }): Promise<ModelReply>;
}

export class ModelBusyError extends Error {}
export class ModelUnavailableError extends Error {}

/**
 * How to turn thinking off. Haiku 5.5 accepts "disabled"; Sonnet 5.5 rejects it with a 400 and wants "between_tools"
 * instead (allowed at the default effort). The SDK's types may not list the newer value yet, hence the cast.
 */
export function thinkingOff(model: string): Anthropic.ThinkingConfigParam {
  if (model.startsWith("claude-sonnet-5-5")) return { type: "between_tools" } as unknown as Anthropic.ThinkingConfigParam;
  return { type: "disabled" };
}

export interface AnthropicModelOptions {
  apiKey?: string;
  model: string;
  timeoutMs?: number;
}

/**
 * Claude through the official SDK. The system prompt is one block marked cacheable, so repeat chats read it from
 * the prompt cache at a tenth of the input price. Thinking is off: this is a short-answer shopper chat, and
 * Haiku 5.5 allows that at the default effort. No sampling settings are sent (Haiku 5.5 rejects non-default ones).
 */
export function createAnthropicModel(options: AnthropicModelOptions): ChatModel {
  const client = new Anthropic({ apiKey: options.apiKey, timeout: options.timeoutMs ?? 45_000 });
  return {
    name: options.model,
    async complete({ system, messages, maxTokens }) {
      try {
        const response = await client.messages.create({
          model: options.model,
          max_tokens: maxTokens,
          thinking: thinkingOff(options.model),
          system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
          messages,
        });
        const text = response.content
          .filter((b): b is Anthropic.TextBlock => b.type === "text")
          .map((b) => b.text)
          .join("")
          .trim();
        return {
          text,
          model: response.model,
          refused: (response.stop_reason as string | null) === "refusal",
          usage: {
            inputTokens: response.usage.input_tokens,
            outputTokens: response.usage.output_tokens,
            cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
            cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
          },
        };
      } catch (err) {
        if (err instanceof Anthropic.RateLimitError) throw new ModelBusyError(err.message);
        if (err instanceof Anthropic.APIError) throw new ModelUnavailableError(`${err.status ?? "?"} ${err.message}`);
        throw new ModelUnavailableError(err instanceof Error ? err.message : String(err));
      }
    },
  };
}
