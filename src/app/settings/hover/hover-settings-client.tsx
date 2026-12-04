"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { en } from "@/i18n/en.ts";

type State = "not_configured" | "not_connected" | "connected" | "needs_reconnect";
const day = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" });

export function HoverSettingsClient({ state, refreshedAt }: { state: State; refreshedAt: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function disconnect() {
    if (!window.confirm(en.hover.disconnectConfirm)) return;
    setBusy(true);
    const res = await fetch("/api/hover/disconnect", { method: "POST" }).catch(() => null);
    setBusy(false);
    if (res?.ok) { setMsg(en.hover.disconnected); router.refresh(); }
  }

  type Check = { ok: true; userCount: number; assignee: { name: string; email: string; how: "estimator" | "connecting_admin" | "hover_admin" } | null; estimators: { name: string; found: boolean; hoverName: string | null }[] } | { ok: false; error: string };
  const [check, setCheck] = useState<Check | { ok: false; error: "not_connected" } | null>(null);
  const [checking, setChecking] = useState(false);
  async function runCheck() {
    setChecking(true); setCheck(null);
    const res = await fetch("/api/hover/test", { method: "POST" }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as Check | { error: string } | null;
    setChecking(false);
    setCheck(res?.ok && body && "ok" in body ? body : { ok: false, error: body && "error" in body && body.error === "not_configured" ? "not_connected" : "no answer" });
  }
  const T = en.hover.test;

  return (
    <div className="panel">
      {state === "not_configured" && <p className="warn">{en.hover.notConfigured}</p>}
      {state === "not_connected" && <p>{en.hover.notConnected}</p>}
      {state === "needs_reconnect" && <p className="warn">{en.hover.needsReconnect}</p>}
      {state === "connected" && <p className="ok">{en.hover.connected(refreshedAt ? day(refreshedAt) : "")}</p>}
      {msg && <p className="ok" role="status">{msg}</p>}
      {(state === "not_connected" || state === "needs_reconnect") && (
        <p><a href="/api/hover/connect">{state === "needs_reconnect" ? en.hover.reconnect : en.hover.connect}</a></p>
      )}
      {(state === "connected" || state === "needs_reconnect") && (
        <p><button type="button" disabled={busy} onClick={disconnect}>{en.hover.disconnect}</button></p>
      )}
      {state === "connected" && (
        <div>
          <h2 className="small-heading">{T.title}</h2>
          <p className="muted small-text">{T.help}</p>
          <p><button type="button" disabled={checking} onClick={runCheck}>{checking ? T.running : T.button}</button></p>
          {check && !check.ok && <p className="error" role="status">{check.error === "not_connected" ? T.notConnected : T.failed(check.error)}</p>}
          {check && check.ok && (
            <div role="status">
              <p>{T.users(check.userCount)}</p>
              {check.assignee && check.assignee.how !== "estimator"
                ? <p>{T.assignee(check.assignee.name, check.assignee.email, T.usedFor[check.assignee.how])}</p>
                : <p className="warn">{T.noAssignee}</p>}
              <p className="small-heading">{T.estimatorsTitle}</p>
              {check.estimators.length === 0 ? <p className="muted">{T.noEstimators}</p> : (
                <ul>{check.estimators.map((e) => <li key={e.name}>{e.name}: {e.found && e.hoverName ? T.found(e.hoverName) : T.notFound}</li>)}</ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
