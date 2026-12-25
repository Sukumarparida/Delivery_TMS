"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  OpsConversationDetail,
  OpsConversationListItem,
  OpsConversationListResponse,
} from "@/lib/ops/repository";

const STATUS_OPTIONS = [
  "",
  "ACTIVE",
  "AWAITING_CONFIRMATION",
  "REMINDED",
  "HANDED_OVER",
  "RESOLVED",
  "OPTED_OUT",
  "CLOSED_POLITELY",
  "PENDING_OUTREACH",
];

const REASON_OPTIONS = [
  "",
  "CUSTOMER_NOT_REACHABLE",
  "ADDRESS_ISSUE",
  "FUTURE_DELIVERY_REQUESTED",
  "CUSTOMER_REFUSED",
  "COD_NOT_READY",
];

const LANGUAGE_OPTIONS = ["", "en", "hinglish", "hi", "ta"];

const STATUS_BADGE: Record<string, string> = {
  ACTIVE: "bg-emerald-50 text-emerald-700 border-emerald-200",
  AWAITING_CONFIRMATION: "bg-amber-50 text-amber-700 border-amber-200",
  REMINDED: "bg-amber-50 text-amber-700 border-amber-200",
  HANDED_OVER: "bg-indigo-50 text-indigo-700 border-indigo-200",
  RESOLVED: "bg-sky-50 text-sky-700 border-sky-200",
  OPTED_OUT: "bg-rose-50 text-rose-700 border-rose-200",
  CLOSED_POLITELY: "bg-slate-100 text-slate-700 border-slate-200",
  PENDING_OUTREACH: "bg-slate-100 text-slate-600 border-slate-200",
};

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return iso;
  }
}

function formatMedian(minutes: number | null): string {
  if (minutes === null) return "—";
  if (minutes < 60) return `${minutes} min`;
  const hrs = Math.floor(minutes / 60);
  const rem = Math.round(minutes % 60);
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

export function OpsConsole() {
  const router = useRouter();
  const [data, setData] = useState<OpsConversationListResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<OpsConversationDetail | null>(null);
  const [activeTab, setActiveTab] = useState<"messages" | "timeline" | "writes">(
    "messages",
  );
  const [agentName, setAgentName] = useState("Fatima (NDR Desk)");
  const [replyText, setReplyText] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState("");
  const [reasonFilter, setReasonFilter] = useState("");
  const [brandFilter, setBrandFilter] = useState("");
  const [languageFilter, setLanguageFilter] = useState("");
  const [searchFilter, setSearchFilter] = useState("");

  const fetchList = useCallback(async () => {
    const params = new URLSearchParams();
    if (statusFilter) params.set("status", statusFilter);
    if (reasonFilter) params.set("reason", reasonFilter);
    if (brandFilter) params.set("brand", brandFilter);
    if (languageFilter) params.set("language", languageFilter);
    if (searchFilter.trim()) params.set("search", searchFilter.trim());

    try {
      const res = await fetch(`/api/ops/conversations?${params.toString()}`, {
        cache: "no-store",
      });
      if (res.status === 401) {
        router.refresh();
        return;
      }
      if (!res.ok) {
        setError("Failed to load conversations");
        return;
      }
      const json = (await res.json()) as OpsConversationListResponse;
      setData(json);
      setError(null);
    } catch {
      setError("Network error while loading conversations");
    }
  }, [
    statusFilter,
    reasonFilter,
    brandFilter,
    languageFilter,
    searchFilter,
    router,
  ]);

  const fetchDetail = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/ops/conversations/${encodeURIComponent(id)}`, {
          cache: "no-store",
        });
        if (res.status === 401) {
          router.refresh();
          return;
        }
        if (!res.ok) return;
        const json = (await res.json()) as OpsConversationDetail;
        setDetail(json);
      } catch {
        // Ignore transient polling failures
      }
    },
    [router],
  );

  useEffect(() => {
    void fetchList();
    const timer = setInterval(() => {
      void fetchList();
      if (selectedId) void fetchDetail(selectedId);
    }, 5000);
    return () => clearInterval(timer);
  }, [fetchList, fetchDetail, selectedId]);

  useEffect(() => {
    if (selectedId) {
      void fetchDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, fetchDetail]);

  async function runAction(
    endpoint: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!selectedId || actionBusy) return;
    setActionBusy(true);
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        router.refresh();
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? "Action failed");
        return;
      }
      const updated = (await res.json()) as OpsConversationDetail;
      setDetail(updated);
      void fetchList();
    } catch {
      setError("Network error while performing action");
    } finally {
      setActionBusy(false);
    }
  }

  async function signOut() {
    await fetch("/api/ops/logout", { method: "POST" });
    router.refresh();
  }

  const metrics = data?.metrics;
  const items: OpsConversationListItem[] = data?.items ?? [];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Bar */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600">
              Dellivery NDR Rescue
            </p>
            <h1 className="text-lg font-bold text-slate-900">
              Ops Console
            </h1>
          </div>
          <div className="flex items-center gap-3">
            <input
              type="text"
              value={agentName}
              onChange={(e) => setAgentName(e.target.value)}
              aria-label="Agent name"
              placeholder="Agent name"
              className="hidden rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-700 sm:block"
            />
            <button
              type="button"
              onClick={() => void fetchList()}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6">
        {/* Metrics Cards */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Contacted</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">
              {metrics?.contacted ?? "—"}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              of {metrics?.total ?? 0} total NDRs
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Resolved</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">
              {metrics?.resolved ?? "—"}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {metrics?.handedOverCount ?? 0} with desk
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Rescued %</p>
            <p className="mt-1 text-2xl font-bold text-emerald-700">
              {metrics ? `${metrics.rescuedPct}%` : "—"}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {metrics?.rescuedCount ?? 0} rescued ÷ contacted
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              Median Time to Resolve
            </p>
            <p className="mt-1 text-2xl font-bold text-slate-900">
              {formatMedian(metrics?.medianTimeToResolveMinutes ?? null)}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Target: under 2h
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">
              LLM Cost / Rescued
            </p>
            <p className="mt-1 text-2xl font-bold text-slate-900">
              {metrics?.avgCostPerRescuedInr !== null &&
              metrics?.avgCostPerRescuedInr !== undefined
                ? `₹${metrics.avgCostPerRescuedInr.toFixed(2)}`
                : "—"}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Target: ₹10 or less
            </p>
          </div>
        </section>

        {/* Filters */}
        <section className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          <input
            type="text"
            value={searchFilter}
            onChange={(e) => setSearchFilter(e.target.value)}
            placeholder="Search AWB or NDR ID..."
            className="min-w-[180px] flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            {STATUS_OPTIONS.map((s) => (
              <option key={s || "all"} value={s}>
                {s || "All statuses"}
              </option>
            ))}
          </select>
          <select
            value={reasonFilter}
            onChange={(e) => setReasonFilter(e.target.value)}
            aria-label="Filter by reason"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            {REASON_OPTIONS.map((r) => (
              <option key={r || "all"} value={r}>
                {r || "All reasons"}
              </option>
            ))}
          </select>
          <select
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            aria-label="Filter by brand"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="">All brands</option>
            {(data?.brands ?? []).map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
          <select
            value={languageFilter}
            onChange={(e) => setLanguageFilter(e.target.value)}
            aria-label="Filter by language"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            {LANGUAGE_OPTIONS.map((l) => (
              <option key={l || "all"} value={l}>
                {l || "All languages"}
              </option>
            ))}
          </select>
        </section>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        {/* Split List & Detail */}
        <section className="grid gap-4 lg:grid-cols-12">
          {/* Conversation List (PII masked) */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-5">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Conversations ({items.length})
              </h2>
              <span className="text-[11px] text-slate-400">
                PII masked · Live 5s
              </span>
            </div>
            <div className="max-h-[620px] divide-y divide-slate-100 overflow-y-auto">
              {items.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500">
                  No conversations match the current filters.
                </p>
              ) : (
                items.map((item) => {
                  const selected = item.id === selectedId;
                  const badge =
                    STATUS_BADGE[item.status] ??
                    "bg-slate-100 text-slate-700 border-slate-200";
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      className={`w-full px-4 py-3 text-left transition hover:bg-slate-50 ${
                        selected ? "bg-indigo-50/70" : ""
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-slate-900">
                          {item.awb}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge}`}
                        >
                          {item.status}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-600">
                        <span className="font-medium">{item.brand}</span>
                        <span>·</span>
                        <span>{item.reasonCode}</span>
                        <span>·</span>
                        <span className="uppercase">{item.language}</span>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                        <span>
                          {item.maskedPhone} · {item.maskedCity} · ₹{item.codAmount}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            item.owner === "HUMAN"
                              ? "bg-indigo-100 text-indigo-800"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {item.owner}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Detail Panel */}
          <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-7">
            {!detail ? (
              <div className="flex min-h-[360px] flex-1 items-center justify-center p-8 text-sm text-slate-500">
                Select a conversation to inspect messages, event timeline, and TMS writes.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="font-mono text-sm font-bold text-slate-900">
                        {detail.awb}
                      </h2>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                          STATUS_BADGE[detail.status] ??
                          "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {detail.status}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          detail.owner === "HUMAN"
                            ? "bg-indigo-100 text-indigo-800"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        Owner: {detail.owner}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      {detail.brand} · {detail.reasonCode}
                      {detail.courierRemark ? ` (${detail.courierRemark})` : ""}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {detail.customerFirstName} ({detail.maskedPhone}) ·{" "}
                      {detail.addressCity} ({detail.maskedPincode}) ·{" "}
                      {detail.paymentMode} ₹{detail.codAmount} ·{" "}
                      <span className="uppercase">{detail.language}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {detail.owner === "BOT" ? (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() =>
                          void runAction(
                            `/api/ops/conversations/${encodeURIComponent(detail.id)}/takeover`,
                            { agentName: agentName.trim() || "NDR Desk Agent" },
                          )
                        }
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        Take over (Stop bot)
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() =>
                          void runAction(
                            `/api/ops/conversations/${encodeURIComponent(detail.id)}/release`,
                            { agentName: agentName.trim() || "NDR Desk Agent" },
                          )
                        }
                        className="rounded-lg border border-emerald-600 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                      >
                        Release back to bot
                      </button>
                    )}
                  </div>
                </div>

                {/* Tabs */}
                <div className="flex border-b border-slate-200 px-5">
                  {(
                    [
                      ["messages", `Messages (${detail.messages.length})`],
                      ["timeline", `Timeline (${detail.events.length})`],
                      ["writes", `TMS Writes (${detail.tmsWrites.length})`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setActiveTab(key)}
                      className={`border-b-2 px-3 py-2.5 text-xs font-medium transition ${
                        activeTab === key
                          ? "border-indigo-600 text-indigo-700"
                          : "border-transparent text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* Tab Body */}
                <div className="max-h-[420px] flex-1 overflow-y-auto bg-slate-50 p-4">
                  {activeTab === "messages" && (
                    <div className="space-y-2.5">
                      {detail.messages.map((m) => {
                        const isCustomer = m.role === "CUSTOMER";
                        return (
                          <div
                            key={m.id}
                            className={`flex ${isCustomer ? "justify-start" : "justify-end"}`}
                          >
                            <div
                              className={`max-w-[82%] rounded-xl border px-3 py-2 text-xs shadow-sm ${
                                isCustomer
                                  ? "border-slate-200 bg-white text-slate-900"
                                  : m.role === "AGENT"
                                    ? "border-indigo-200 bg-indigo-50 text-indigo-950"
                                    : "border-emerald-200 bg-emerald-50 text-emerald-950"
                              }`}
                            >
                              <div className="mb-0.5 flex items-center justify-between gap-3 text-[10px] font-semibold uppercase text-slate-500">
                                <span>{m.role}</span>
                                <span>{formatDateTime(m.createdAt)}</span>
                              </div>
                              <p className="whitespace-pre-wrap break-words leading-relaxed">
                                {m.content}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {activeTab === "timeline" && (
                    <ol className="space-y-2">
                      {detail.events.map((ev) => (
                        <li
                          key={ev.id}
                          className="rounded-lg border border-slate-200 bg-white p-3 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-slate-900">
                              {ev.eventType}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {ev.source} · {formatDateTime(ev.createdAt)}
                            </span>
                          </div>
                          <pre className="mt-1.5 overflow-x-auto rounded bg-slate-50 p-2 font-mono text-[10px] text-slate-600">
                            {JSON.stringify(ev.payloadJson, null, 2)}
                          </pre>
                        </li>
                      ))}
                    </ol>
                  )}

                  {activeTab === "writes" && (
                    <div className="space-y-2">
                      {detail.tmsWrites.length === 0 ? (
                        <p className="py-6 text-center text-xs text-slate-500">
                          No TMS writes recorded for this conversation.
                        </p>
                      ) : (
                        detail.tmsWrites.map((w) => (
                          <div
                            key={w.id}
                            className="rounded-lg border border-slate-200 bg-white p-3 text-xs"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-slate-900">
                                {w.action}
                              </span>
                              <span
                                className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                                  w.status === "SUCCEEDED"
                                    ? "bg-emerald-100 text-emerald-800"
                                    : w.status === "FAILED" ||
                                        w.status === "DEAD_LETTER"
                                      ? "bg-rose-100 text-rose-800"
                                      : "bg-amber-100 text-amber-800"
                                }`}
                              >
                                {w.status}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-slate-600">
                              Attempts: {w.attempts} · HTTP:{" "}
                              {w.responseStatus ?? "—"} ·{" "}
                              {formatDateTime(w.completedAt ?? w.createdAt)}
                            </p>
                            {w.lastError && (
                              <p className="mt-1 text-[11px] text-rose-700">
                                Error: {w.lastError}
                              </p>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {/* Human agent reply box */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const text = replyText.trim();
                    if (!text) return;
                    setReplyText("");
                    void runAction(
                      `/api/ops/conversations/${encodeURIComponent(detail.id)}/messages`,
                      {
                        text,
                        agentName: agentName.trim() || "NDR Desk Agent",
                      },
                    );
                  }}
                  className="flex items-center gap-2 border-t border-slate-200 bg-white px-4 py-3"
                >
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    disabled={actionBusy}
                    placeholder={
                      detail.owner === "HUMAN"
                        ? "Reply as support agent..."
                        : "Send agent reply (auto-takes over from bot)..."
                    }
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={actionBusy || !replyText.trim()}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    Send
                  </button>
                </form>
              </>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
