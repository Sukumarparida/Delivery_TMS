import type { ConversationStatus } from "@prisma/client";

export interface OpsMetricRow {
  status: ConversationStatus;
  owner: "BOT" | "HUMAN";
  firstMessagedAt: Date | null;
  attemptedAt: Date;
  resolvedAt: Date | null;
  rescued: boolean;
  llmCostMicroInr: number;
}

export interface OpsMetrics {
  total: number;
  contacted: number;
  resolved: number;
  rescuedCount: number;
  rescuedPct: number;
  medianTimeToResolveMinutes: number | null;
  avgCostPerRescuedInr: number | null;
  activeCount: number;
  handedOverCount: number;
  optedOutCount: number;
}

export function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? null;
  }
  const left = sorted[mid - 1] ?? 0;
  const right = sorted[mid] ?? 0;
  return (left + right) / 2;
}

export function computeOpsMetrics(rows: OpsMetricRow[]): OpsMetrics {
  const total = rows.length;
  let contacted = 0;
  let resolved = 0;
  let rescuedCount = 0;
  let activeCount = 0;
  let handedOverCount = 0;
  let optedOutCount = 0;
  let totalLlmCostMicroInr = 0;
  const resolveMinutes: number[] = [];

  for (const row of rows) {
    totalLlmCostMicroInr += Math.max(0, row.llmCostMicroInr);

    if (row.firstMessagedAt !== null) {
      contacted += 1;
    }

    const isResolved = row.status === "RESOLVED" || row.resolvedAt !== null;
    if (isResolved) {
      resolved += 1;
      if (row.resolvedAt !== null) {
        const diffMs = row.resolvedAt.getTime() - row.attemptedAt.getTime();
        if (Number.isFinite(diffMs) && diffMs >= 0) {
          resolveMinutes.push(diffMs / 60_000);
        }
      }
    }

    if (row.rescued) {
      rescuedCount += 1;
    }

    if (
      row.status === "ACTIVE" ||
      row.status === "AWAITING_CONFIRMATION" ||
      row.status === "REMINDED"
    ) {
      activeCount += 1;
    }
    if (row.status === "HANDED_OVER" || (row.owner === "HUMAN" && !isResolved)) {
      handedOverCount += 1;
    }
    if (row.status === "OPTED_OUT") {
      optedOutCount += 1;
    }
  }

  const rescuedPct =
    contacted > 0 ? Math.round((rescuedCount / contacted) * 1000) / 10 : 0;

  const rawMedian = computeMedian(resolveMinutes);
  const medianTimeToResolveMinutes =
    rawMedian !== null ? Math.round(rawMedian * 10) / 10 : null;

  const avgCostPerRescuedInr =
    rescuedCount > 0
      ? Math.round((totalLlmCostMicroInr / 1_000_000 / rescuedCount) * 100) / 100
      : null;

  return {
    total,
    contacted,
    resolved,
    rescuedCount,
    rescuedPct,
    medianTimeToResolveMinutes,
    avgCostPerRescuedInr,
    activeCount,
    handedOverCount,
    optedOutCount,
  };
}
