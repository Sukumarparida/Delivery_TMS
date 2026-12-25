"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicChatPayload } from "@/lib/chat/handlers";

const STATUS_LABELS: Record<
  PublicChatPayload["status"],
  { label: string; tone: string }
> = {
  PENDING_OUTREACH: { label: "Starting", tone: "bg-slate-200 text-slate-700" },
  ACTIVE: { label: "Active", tone: "bg-emerald-100 text-emerald-800" },
  AWAITING_CONFIRMATION: {
    label: "Confirm Action",
    tone: "bg-amber-100 text-amber-800",
  },
  REMINDED: { label: "Reminded", tone: "bg-amber-100 text-amber-800" },
  HANDED_OVER: {
    label: "Support Agent",
    tone: "bg-indigo-100 text-indigo-800",
  },
  RESOLVED: { label: "Resolved", tone: "bg-emerald-100 text-emerald-800" },
  OPTED_OUT: { label: "Opted Out", tone: "bg-rose-100 text-rose-800" },
  CLOSED_POLITELY: { label: "Closed", tone: "bg-slate-200 text-slate-700" },
};

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return "";
  }
}

export function WhatsAppChat({
  token,
  initialData,
}: {
  token: string;
  initialData: PublicChatPayload;
}) {
  const [chat, setChat] = useState<PublicChatPayload>(initialData);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/chat/${encodeURIComponent(token)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as PublicChatPayload;
      setChat(data);
    } catch {
      // Ignore transient polling errors
    }
  }, [token]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat.messages.length]);

  useEffect(() => {
    if (chat.closed) return;
    const timer = setInterval(() => {
      void refresh();
    }, 4000);
    return () => clearInterval(timer);
  }, [chat.closed, refresh]);

  async function sendText(text: string) {
    const trimmed = text.trim();
    if (!trimmed || sending || chat.closed) return;

    setSending(true);
    setError(null);
    setInput("");

    try {
      const res = await fetch(`/api/chat/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: trimmed }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(body.error ?? "Failed to send message. Please try again.");
        setInput(trimmed);
        return;
      }
      const updated = (await res.json()) as PublicChatPayload;
      setChat(updated);
    } catch {
      setError("Network error. Please try again.");
      setInput(trimmed);
    } finally {
      setSending(false);
    }
  }

  const badge = STATUS_LABELS[chat.status] ?? {
    label: chat.status,
    tone: "bg-slate-200 text-slate-700",
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-200 sm:p-4">
      <div className="flex h-screen w-full max-w-md flex-col overflow-hidden bg-[#efeae2] shadow-xl sm:h-[85vh] sm:rounded-2xl sm:border sm:border-slate-300">
        {/* WhatsApp-style Header */}
        <header className="flex items-center justify-between bg-[#075E54] px-4 py-3 text-white shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500 font-bold text-white">
              D
            </div>
            <div>
              <h1 className="text-sm font-semibold leading-tight">
                Dellivery Support · {chat.brand}
              </h1>
              <p className="text-xs text-emerald-100">
                AWB {chat.awb} · ₹{chat.codAmount} COD
              </p>
            </div>
          </div>
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.tone}`}
          >
            {badge.label}
          </span>
        </header>

        {/* Status notice */}
        {chat.status === "HANDED_OVER" && (
          <div className="bg-indigo-50 px-4 py-2 text-xs text-indigo-800 border-b border-indigo-100">
            Connected to our NDR support desk. An agent will reply here shortly.
          </div>
        )}
        {chat.closed && (
          <div className="bg-slate-100 px-4 py-2 text-xs text-slate-700 border-b border-slate-200">
            {chat.status === "OPTED_OUT"
              ? "You have opted out. No further messages will be sent."
              : chat.status === "RESOLVED"
                ? "Your delivery update has been confirmed."
                : "This conversation is closed."}
          </div>
        )}

        {/* Messages area */}
        <main className="flex-1 space-y-2.5 overflow-y-auto px-3 py-4">
          {chat.messages.map((msg) => {
            const isCustomer = msg.role === "CUSTOMER";
            return (
              <div
                key={msg.id}
                className={`flex ${isCustomer ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[82%] rounded-lg px-3 py-2 text-sm shadow-sm ${
                    isCustomer
                      ? "rounded-tr-none bg-[#d9fdd3] text-slate-900"
                      : "rounded-tl-none bg-white text-slate-900"
                  }`}
                >
                  {!isCustomer && (
                    <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700">
                      {msg.role === "AGENT" ? "Support Agent" : "Dellivery Bot"}
                    </p>
                  )}
                  <p className="whitespace-pre-wrap break-words leading-relaxed">
                    {msg.content}
                  </p>
                  <p className="mt-1 text-right text-[10px] text-slate-500">
                    {formatTime(msg.createdAt)}
                  </p>
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </main>

        {/* Quick-reply chips */}
        {!chat.closed && chat.status === "AWAITING_CONFIRMATION" && (
          <div className="flex gap-2 border-t border-slate-200 bg-[#f0f2f5] px-3 py-2">
            <button
              type="button"
              disabled={sending}
              onClick={() => void sendText("Yes, correct")}
              className="rounded-full bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              Yes, correct
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => void sendText("No")}
              className="rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              No, change
            </button>
          </div>
        )}

        {error && (
          <div className="bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
            {error}
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendText(input);
          }}
          className="flex items-center gap-2 border-t border-slate-200 bg-[#f0f2f5] px-3 py-2.5"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={sending || chat.closed}
            placeholder={
              chat.closed
                ? "Conversation closed"
                : "Type a message (or STOP to opt out)..."
            }
            className="flex-1 rounded-full border border-slate-300 bg-white px-4 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none disabled:bg-slate-100"
          />
          <button
            type="submit"
            disabled={sending || chat.closed || !input.trim()}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[#075E54] text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-40"
            aria-label="Send message"
          >
            {sending ? "..." : "➤"}
          </button>
        </form>
      </div>
    </div>
  );
}
