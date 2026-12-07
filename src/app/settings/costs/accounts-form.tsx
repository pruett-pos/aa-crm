"use client";
import { useState } from "react";
import { en } from "@/i18n/en.ts";
import { COST_KINDS, type CostKind } from "@/lib/costs/types.ts";

export function CostAccountsForm({ initial }: { initial: Partial<Record<CostKind, string>> }) {
  const [accounts, setAccounts] = useState<Partial<Record<CostKind, string>>>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const body = Object.fromEntries(COST_KINDS.map((k) => [k, accounts[k] ?? ""]));
    const res = await fetch("/api/settings/cost-accounts", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ accounts: body }) });
    const out = (await res.json().catch(() => ({}))) as { error?: string; accounts?: Partial<Record<CostKind, string>> };
    setBusy(false);
    if (!res.ok) return setMsg({ ok: false, text: en.costs.errors[out.error ?? ""] ?? en.costs.errors.generic });
    if (out.accounts) setAccounts(out.accounts);
    setMsg({ ok: true, text: en.costs.settings.saved });
  }
  return (
    <form className="stack panel" onSubmit={save}>
      {COST_KINDS.map((k) => (
        <label key={k}>{en.costs.kinds[k]}: {en.costs.settings.account}
          <input value={accounts[k] ?? ""} maxLength={100} onChange={(e) => setAccounts({ ...accounts, [k]: e.target.value })} />
        </label>
      ))}
      <button type="submit" disabled={busy}>{en.costs.settings.save}</button>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
    </form>
  );
}
