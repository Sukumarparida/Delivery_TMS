export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-16">
      <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
          Dellivery NDR Rescue
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
          Automated COD NDR Rescue
        </h1>
        <p className="mt-3 text-slate-600">
          Flow: NDR (polling + webhook) &rarr; orchestrator &rarr; web chat
          &rarr; TMS write-back &rarr; ops console.
        </p>

        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <a
            href="/ops"
            className="rounded-lg border border-indigo-200 bg-indigo-50 p-4 transition hover:bg-indigo-100"
          >
            <h2 className="text-sm font-semibold text-indigo-900">
              Ops Console &rarr;
            </h2>
            <p className="mt-1 text-xs text-indigo-700">
              Live conversations, filters, timeline, takeover, and metrics
            </p>
          </a>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Health Endpoint
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              <a
                href="/api/health"
                className="font-mono text-indigo-600 hover:underline"
              >
                GET /api/health
              </a>
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
