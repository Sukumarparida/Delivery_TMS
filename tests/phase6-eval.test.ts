import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  createHeuristicClassifierLlm,
  runEvalDataset,
  type SampleConversationRow,
} from "@/lib/eval/runner";

describe("Phase 6: eval harness over sample_conversations.jsonl", () => {
  const samplePath = path.join(process.cwd(), "data", "sample_conversations.jsonl");

  it.skipIf(!fs.existsSync(samplePath))(
    "runs full 300-conversation eval and computes accuracy, breakdowns, and cost per rescued shipment",
    async () => {
      const rows = fs
        .readFileSync(samplePath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as SampleConversationRow);

      const report = await runEvalDataset({
        rows,
        llm: createHeuristicClassifierLlm(),
        mode: "heuristic",
      });

      expect(report.totalCases).toBe(300);
      expect(report.accuracyPct).toBeGreaterThanOrEqual(95);
      expect(report.rescuedCount).toBeGreaterThan(150);
      expect(report.costPerRescuedInr).not.toBeNull();
      expect(report.costPerRescuedInr!).toBeLessThanOrEqual(10);

      // Verify breakdowns exist across all 4 languages and 5 reason codes
      expect(Object.keys(report.byLanguage).sort()).toEqual([
        "en",
        "hi",
        "hinglish",
        "ta",
      ]);
      expect(Object.keys(report.byReason)).toHaveLength(5);

      const formatTable = (
        entries: Record<
          string,
          { total: number; passed: number; failed: number; accuracyPct: number }
        >,
      ) =>
        [
          "| Group | Total | Passed | Failed | Accuracy |",
          "|---|---:|---:|---:|---:|",
          ...Object.entries(entries)
            .sort()
            .map(
              ([k, v]) =>
                `| ${k} | ${v.total} | ${v.passed} | ${v.failed} | ${v.accuracyPct.toFixed(1)}% |`,
            ),
        ].join("\n");

      const md = [
        `# Evaluation Report (${report.mode})`,
        "",
        `- **Model**: \`${report.model}\``,
        `- **Dataset**: \`data/sample_conversations.jsonl\` (${report.totalCases} labeled conversations)`,
        `- **Passed / Failed**: ${report.passedCases} / ${report.failedCases}`,
        `- **Outcome accuracy**: **${report.accuracyPct.toFixed(1)}%**`,
        `- **Rescued count**: ${report.rescuedCount} (reattempt / address_update / prepaid)`,
        `- **LLM calls**: ${report.totalLlmCalls}`,
        `- **Estimated tokens**: ${report.totalInputTokens} input / ${report.totalOutputTokens} output`,
        `- **Estimated total LLM cost**: ₹${report.totalCostInr.toFixed(4)}`,
        `- **Estimated LLM cost per rescued shipment**: ₹${report.costPerRescuedInr!.toFixed(4)} (target: ₹10.00 or less)`,
        "",
        "> Note: Run in **heuristic offline mode** (`createHeuristicClassifierLlm`) to verify the deterministic state machine end-to-end across all 300 labeled conversations without live API spend. Token counts and rupee cost are estimated (~4 chars/token at Gemini Flash-class rates: ₹0.015/1k input, ₹0.06/1k output). For live Gemini accuracy and actual `usageMetadata`, run `npx tsx scripts/eval.ts --provider=gemini`.",
        "",
        "## Accuracy by Language",
        formatTable(report.byLanguage),
        "",
        "## Accuracy by Reason Code",
        formatTable(report.byReason),
        "",
        "## Accuracy by Gold Action",
        formatTable(report.byAction),
        "",
        ...(report.failures.length > 0
          ? [
              "## Failures",
              "| Conversation | Language | Reason | Expected | Predicted | Detail |",
              "|---|---|---|---|---|---|",
              ...report.failures.map(
                (f) =>
                  `| ${f.conversationId} | ${f.language} | ${f.reasonCode} | ${f.goldAction} | ${f.predictedAction} | ${f.failureReason ?? ""} |`,
              ),
              "",
            ]
          : ["## Failures", "None — 300/300 passed in offline heuristic eval.", ""]),
      ].join("\n");

      const outPath = path.join(process.cwd(), "docs", "eval_report.md");
      fs.writeFileSync(outPath, md, "utf8");
    },
  );
});
