import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "@/lib/env";
import { getPhoneLast4, hashPhone, redactSensitiveText } from "@/lib/security/pii";
import {
  GeminiLlmProvider,
  MockLlmProvider,
  createLlmProvider,
} from "@/lib/llm/provider";
import { GET as healthGet } from "@/app/api/health/route";

describe("Phase 0: environment config", () => {
  it("loads safe defaults when optional secrets are omitted", () => {
    const env = loadEnv({
      NODE_ENV: "test",
    });

    expect(env.TMS_BASE_URL).toBe("https://d2fx6o52qv8n2b.cloudfront.net");
    expect(env.GEMINI_MODEL).toBe("gemini-2.5-flash");
    expect(env.REMINDER_DELAY_MINUTES).toBe(60);
    expect(env.HANDOVER_DELAY_MINUTES).toBe(60);
  });

  it("coerces timing values and respects custom GEMINI_MODEL", () => {
    const env = loadEnv({
      NODE_ENV: "test",
      GEMINI_MODEL: "gemini-2.5-pro",
      REMINDER_DELAY_MINUTES: "30",
      HANDOVER_DELAY_MINUTES: "90",
    });

    expect(env.GEMINI_MODEL).toBe("gemini-2.5-pro");
    expect(env.REMINDER_DELAY_MINUTES).toBe(30);
    expect(env.HANDOVER_DELAY_MINUTES).toBe(90);
  });
});

describe("Phase 0: PII helpers", () => {
  it("hashes normalized Indian phone numbers consistently", () => {
    const h1 = hashPhone("+91 98765 43210", "test-secret");
    const h2 = hashPhone("9876543210", "test-secret");
    const h3 = hashPhone("9876543211", "test-secret");

    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).not.toContain("9876543210");
  });

  it("extracts last 4 digits safely", () => {
    expect(getPhoneLast4("+91-98765-43210")).toBe("3210");
  });

  it("redacts phone numbers and API keys from free text", () => {
    const raw =
      "Call me at +91 98765 43210 or 9123456789 key AIzaSyD1234567890abcdef1234567890";
    const safe = redactSensitiveText(raw);

    expect(safe).not.toContain("98765 43210");
    expect(safe).not.toContain("9123456789");
    expect(safe).not.toContain("AIzaSyD1234567890");
    expect(safe).toContain("[REDACTED_PHONE]");
    expect(safe).toContain("[REDACTED_API_KEY]");
  });
});

describe("Phase 0: LLM provider abstraction", () => {
  it("creates mock provider when LLM_PROVIDER=mock", async () => {
    const env = loadEnv({
      NODE_ENV: "test",
      LLM_PROVIDER: "mock",
      GEMINI_MODEL: "gemini-2.5-flash",
    });
    const provider = createLlmProvider(env);

    expect(provider).toBeInstanceOf(MockLlmProvider);
    expect(provider.modelName).toBe("gemini-2.5-flash");

    const res = await provider.generate({
      systemPrompt: "Be helpful",
      messages: [{ role: "user", content: "Hello" }],
    });
    expect(res.provider).toBe("mock");
    expect(res.text.length).toBeGreaterThan(0);
  });

  it("requires GEMINI_API_KEY when LLM_PROVIDER=gemini", () => {
    const env = loadEnv({
      NODE_ENV: "test",
      LLM_PROVIDER: "gemini",
      GEMINI_API_KEY: "",
    });
    expect(() => createLlmProvider(env)).toThrow("GEMINI_API_KEY");
  });

  it("uses GEMINI_MODEL from config and redacts phone numbers before sending", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "Sure, let's reschedule." }] } }],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6 },
      }),
    });

    const provider = new GeminiLlmProvider({
      apiKey: "dummy-test-key",
      modelName: "custom-gemini-model",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const res = await provider.generate({
      systemPrompt: "NDR assistant",
      messages: [{ role: "user", content: "Call 9876543210 tomorrow" }],
    });

    expect(res.text).toBe("Sure, let's reschedule.");
    expect(res.model).toBe("custom-gemini-model");
    expect(res.inputTokens).toBe(12);
    expect(res.outputTokens).toBe(6);

    const [calledUrl, calledInit] = mockFetch.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(calledUrl).toContain("/models/custom-gemini-model:generateContent");
    expect(calledUrl).not.toContain("dummy-test-key");
    expect(String(calledInit.body)).not.toContain("9876543210");
    expect(String(calledInit.body)).toContain("[REDACTED_PHONE]");
  });
});

describe("Phase 0: health route & repository hygiene", () => {
  it("returns ok without leaking secrets", async () => {
    const response = await healthGet();
    const json = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(json.status).toBe("ok");
    expect(json.service).toBe("dellivery-ndr-rescue");
    expect(json).not.toHaveProperty("GEMINI_API_KEY");
    expect(json).not.toHaveProperty("TMS_API_KEY");
    expect(json).not.toHaveProperty("DATABASE_URL");
  });

  it("ignores .env and data/ in .gitignore and defines all 6 Prisma models", () => {
    const root = process.cwd();
    const gitignore = fs.readFileSync(path.join(root, ".gitignore"), "utf8");
    expect(gitignore).toMatch(/^\.env$/m);
    expect(gitignore).toMatch(/^\/data$/m);

    const schema = fs.readFileSync(
      path.join(root, "prisma", "schema.prisma"),
      "utf8",
    );
    for (const model of [
      "model Shipment",
      "model Conversation",
      "model Message",
      "model Event",
      "model TmsWrite",
      "model OptOut",
    ]) {
      expect(schema).toContain(model);
    }
  });
});
