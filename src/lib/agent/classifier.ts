import { z } from "zod";
import type { Language } from "@prisma/client";
import type { LlmProvider } from "@/lib/llm/provider";
import { maskForLlmAndLogs } from "./pii-guard";
import type { LlmClassification } from "./types";

const classificationSchema = z.object({
  intent: z
    .enum([
      "opt_out",
      "abuse",
      "no_promise",
      "off_topic",
      "reattempt",
      "address_update",
      "prepaid",
      "rto",
      "confirm_yes",
      "confirm_no",
      "unclear",
    ])
    .default("unclear"),
  language: z.enum(["en", "hinglish", "hi", "ta"]).nullable().default(null),
  dayOffset: z.number().int().min(-30).max(30).nullable().default(null),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .default(null),
  slot: z.enum(["morning", "afternoon", "evening"]).nullable().default(null),
  insistsNotOrdered: z.boolean().default(false),
});

const CLASSIFIER_SYSTEM_PROMPT = `You are a strict classifier for a delivery rescue chatbot in India.
Return ONLY a JSON object matching this exact schema:
{
  "intent": "opt_out" | "abuse" | "no_promise" | "off_topic" | "reattempt" | "address_update" | "prepaid" | "rto" | "confirm_yes" | "confirm_no" | "unclear",
  "language": "en" | "hinglish" | "hi" | "ta" | null,
  "dayOffset": integer (0=today, 1=tomorrow/kal/நாளை, 2=day after tomorrow/parso/परसों/நாளை மறுநாள்) or null,
  "date": "YYYY-MM-DD" or null,
  "slot": "morning" | "afternoon" | "evening" | null,
  "insistsNotOrdered": boolean
}
Rules:
- NEVER write customer replies, promises, discounts, refunds, or free delivery.
- Classify intent ONLY from the masked customer message provided.
- Never attempt to reconstruct redacted placeholders like [REDACTED_PHONE], [REDACTED_ADDRESS], or [REDACTED_PINCODE].`;

/**
 * Invokes the single LLM provider strictly for intent classification,
 * language detection, and date/slot extraction.
 * Input text is ALWAYS masked before leaving the process.
 */
export async function classifyCustomerMessage(params: {
  llm: LlmProvider;
  rawCustomerText: string;
  currentLanguage: Language;
  todayIst: string;
}): Promise<LlmClassification> {
  const masked = maskForLlmAndLogs(params.rawCustomerText);

  const response = await params.llm.generate({
    systemPrompt: CLASSIFIER_SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: `Today (IST): ${params.todayIst}\nPrevious language: ${params.currentLanguage}\nCustomer message (masked): ${masked}`,
      },
    ],
    temperature: 0,
    maxOutputTokens: 160,
    jsonMode: true,
  });

  const parsedJson = parseJsonObject(response.text);
  const validated = classificationSchema.safeParse(parsedJson);

  if (!validated.success) {
    return {
      intent: "unclear",
      language: null,
      dayOffset: null,
      date: null,
      slot: null,
      insistsNotOrdered: false,
      inputTokens: response.inputTokens,
      outputTokens: response.outputTokens,
      model: response.model,
    };
  }

  return {
    ...validated.data,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    model: response.model,
  };
}

function parseJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
      } catch {
        return {};
      }
    }
    return {};
  }
}
