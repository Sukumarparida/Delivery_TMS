import fs from "node:fs";
import path from "node:path";
import { GeminiLlmProvider } from "../src/lib/llm/provider";
import {
  createHeuristicClassifierLlm,
  runEvalDataset,
  type EvalBreakdownEntry,
  type EvalReport,
  type SampleConversationRow,
} from "../src/lib/eval/runner";

function parseArgs(argv: string[]) {
  let provider: "heuristic" | "gemini" = "heuristic";
  let limit: number | null = null;
  let writeReport = true;

  for (const arg of argv) {
    if (arg.startsWith("--provider=")) {
      const val = arg.split("=")[1];
      if (val === "gemini" || val === "heuristic") provider = val;
    } else if (arg.startsWith("--limit=")) {
      const n = Number(arg.split("=")[1]);
      if (Number.isFinite(n) && n > 0) limit = Math.floor(n);
    } else if (arg === "--no-write") {
      writeReport = false;
    }
  }
  return { provider, limit, writeReport };
}

function formatTable(entries: Record<string, EvalBreakdownEntry>): string {
  const lines = [
    "| Group | Total | Passed | Failed | Accuracy |",
    "|---|---:|---:|---:|---:|",
  ];
  for (const [key, val] of Object.entries(entries).sort()) {
    lines.push(
      `| ${key} | ${val.total} | ${val.passed} | ${val.failed} | ${val.accuracyPct.toFixed(1)}% |`,
    );
  }
  return lines.join("\n");
}

function renderMarkdownReport(report: EvalReport): string {
  const lines = [
    `# Evaluation Report (${report.mode})`,
    "",
    `- **Model**: \`${report.model}\``,
    `- **Cases**: ${report.totalCases} (${report.passedCases} passed, ${report.failedCases} failed)`,
    `- **Outcome accuracy**: **${report.accuracyPct.toFixed(1)}%**`,
    `- **Rescued count**: ${report.rescuedCount} (reattempt / address_update / prepaid)`,
    `- **LLM calls**: ${report.totalLlmCalls}`,
    `- **Tokens**: ${report.totalInputTokens} input / ${report.totalOutputTokens} output`,
    `- **Estimated total LLM cost**: ₹${report.totalCostInr.toFixed(4)}`,
    `- **Estimated LLM cost per rescued shipment**: ${report.costPerRescuedInr !== null ? `₹${report.costPerRescuedInr.toFixed(4)}` : "N/A"} (target: ₹10.00 or less)`,
    "",
    "> Note: When run with `--provider=heuristic`, token counts and rupee cost are estimated (~4 chars/token) using Gemini Flash-class rates (₹0.015/1k input, ₹0.06/1k output) to benchmark the state machine offline without calling the live API. Run with `--provider=gemini` for live model accuracy and real usage metadata.",
    "",
    "## Accuracy by Language",
    formatTable(report.byLanguage),
    "",
    "## Accuracy by Reason Code",
    formatTable(report.byReason),
    "",
    "## Accuracy by Gold Action",
    formatTable(report.byAction),
  ];

  if (report.failures.length > 0) {
    lines.push(
      "",
      "## Failures (first 25)",
      "| Conversation | Language | Reason | Expected | Predicted | Detail |",
      "|---|---|---|---|---|---|",
      ...report.failures.slice(0, 25).map(
        (f) =>
          `| ${f.conversationId} | ${f.language} | ${f.reasonCode} | ${f.goldAction} | ${f.predictedAction} | ${f.failureReason ?? ""} |`,
      ),
    );
  }

  return `${lines.join("\n")}\n`;
}

async function main() {
  const { provider, limit, writeReport } = parseArgs(process.argv.slice(2));
  const dataPath = path.join(process.cwd(), "data", "sample_conversations.jsonl");

  if (!fs.existsSync(dataPath)) {
    console.error("Missing data/sample_conversations.jsonl");
    process.exit(1);
  }

  const allRows = fs
    .readFileSync(dataPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as SampleConversationRow);

  const rows = limit ? allRows.slice(0, limit) : allRows;

  const llm =
    provider === "gemini"
      ? new GeminiLlmProvider({
          apiKey: process.env.GEMINI_API_KEY ?? "",
          modelName: process.env.GEMINI_MODEL ?? "gemini-2.5-flash",
        })
      : createHeuristicClassifierLlm();

  const report = await runEvalDataset({
    rows,
    llm,
    mode: provider,
  });

  const md = renderMarkdownReport(report);
  console.log(md);

  if (writeReport) {
    const outPath = path.join(process.cwd(), "docs", "eval_report.md");
    fs.writeFileSync(outPath, md, "utf8");
    console.log(`Saved report to ${outPath}`);
  }
}

main().catch((err) => {
  console.error("Eval failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
