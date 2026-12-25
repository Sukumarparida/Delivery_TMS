import { getEnv, type AppEnv } from "@/lib/env";
import { redactSensitiveText } from "@/lib/security/pii";

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmGenerateRequest {
  systemPrompt: string;
  messages: LlmMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  jsonMode?: boolean;
}

export interface LlmGenerateResponse {
  text: string;
  model: string;
  provider: "gemini" | "mock";
  inputTokens: number;
  outputTokens: number;
}

export interface LlmProvider {
  readonly providerName: "gemini" | "mock";
  readonly modelName: string;
  generate(request: LlmGenerateRequest): Promise<LlmGenerateResponse>;
}

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

/**
 * Single Gemini REST adapter. Model name always comes from GEMINI_MODEL env var.
 * Sanitizes outgoing text as a defense-in-depth layer (callers must still mask PII).
 */
export class GeminiLlmProvider implements LlmProvider {
  readonly providerName = "gemini" as const;
  readonly modelName: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: {
    apiKey: string;
    modelName: string;
    fetchFn?: typeof fetch;
  }) {
    if (!options.apiKey) {
      throw new Error("GEMINI_API_KEY is required when LLM_PROVIDER=gemini");
    }
    this.apiKey = options.apiKey;
    this.modelName = options.modelName;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async generate(request: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.modelName)}:generateContent`;

    const body = {
      systemInstruction: {
        parts: [{ text: redactSensitiveText(request.systemPrompt) }],
      },
      contents: request.messages.map((msg) => ({
        role: msg.role === "assistant" ? "model" : "user",
        parts: [{ text: redactSensitiveText(msg.content) }],
      })),
      generationConfig: {
        temperature: request.temperature ?? 0.2,
        maxOutputTokens: request.maxOutputTokens ?? 512,
        ...(request.jsonMode ? { responseMimeType: "application/json" } : {}),
      },
    };

    const res = await this.fetchFn(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": this.apiKey,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new Error(`Gemini API request failed with status ${res.status}`);
    }

    const data = (await res.json()) as GeminiApiResponse;
    const text =
      data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ??
      "";

    return {
      text,
      model: this.modelName,
      provider: this.providerName,
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }
}

export class MockLlmProvider implements LlmProvider {
  readonly providerName = "mock" as const;
  readonly modelName: string;

  constructor(modelName = "mock-model") {
    this.modelName = modelName;
  }

  async generate(request: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    const lastUser = [...request.messages]
      .reverse()
      .find((m) => m.role === "user");
    const safeContent = redactSensitiveText(lastUser?.content ?? "");
    return {
      text: request.jsonMode
        ? JSON.stringify({ note: "mock", echoedLength: safeContent.length })
        : `Mock response (received ${safeContent.length} chars)`,
      model: this.modelName,
      provider: this.providerName,
      inputTokens: 0,
      outputTokens: 0,
    };
  }
}

export function createLlmProvider(env: AppEnv = getEnv()): LlmProvider {
  if (env.LLM_PROVIDER === "mock") {
    return new MockLlmProvider(env.GEMINI_MODEL);
  }
  return new GeminiLlmProvider({
    apiKey: env.GEMINI_API_KEY ?? "",
    modelName: env.GEMINI_MODEL,
  });
}
