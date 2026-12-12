import { useEffect, useState } from "react";

type Connection = "checking" | "ready" | "unavailable";

const messages: Record<Connection, string> = {
  checking: "Checking the routing API connection…",
  ready: "Routing API connected.",
  unavailable: "Routing API unavailable.",
};

export function App() {
  const [connection, setConnection] = useState<Connection>("checking");

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(5000),
    ]);

    void fetch("/api/health/", {
      signal,
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Health check failed.");
        const body: unknown = await response.json();
        if (
          !body ||
          typeof body !== "object" ||
          !("status" in body) ||
          body.status !== "ok"
        ) {
          throw new Error("Invalid health response.");
        }
        if (!controller.signal.aborted) setConnection("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setConnection("unavailable");
      });

    return () => controller.abort();
  }, []);

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <h1 className="text-2xl font-semibold tracking-tight">
        Weather-aware truck routing
      </h1>
      <p className="mt-2 text-sm text-slate-600" role="status">
        {messages[connection]}
      </p>
    </main>
  );
}
