"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { en } from "@/i18n/en.ts";
import { localDate } from "@/lib/commission/periods.ts";
import { stageLabel } from "@/lib/jobs/stage-display.ts";
import { shouldLookup, summarizeMatch, type MatchSummary } from "@/lib/leads/lookup.ts";
import type { Market, PmRow } from "@/lib/leads/routing.ts";
import { mondayOf } from "@/lib/leads/slots.ts";
import { DIVISIONS, LEAD_SOURCES, MARKETS, type CustomerHit } from "@/lib/leads/types.ts";
import type { Division } from "@/lib/rules.ts";
import { ChoiceGroup, ToggleGroup } from "./choice-group.tsx";
import { SlotPicker, whenLabel, type Picked, type SlotData } from "./slot-picker.tsx";

const t = en.leads.intake;
type JobTypeChoice = "insurance" | "retail" | "unsure";
type Lookup = { customers: CustomerHit[]; pms: PmRow[]; names: Record<string, string> };
type Done = { jobId: string; jobNumber: number; name: string; when: string | null; who: string | null; unassigned: boolean };
type Errors = Partial<Record<"phone" | "firstName" | "lastName" | "email" | "source" | "jobType" | "divisions" | "street" | "city" | "zip" | "market" | "slot" | "form", string>>;

const FIELD_OF: Record<string, keyof Errors> = {
  name_invalid: "firstName", contact_required: "phone", phone_invalid: "phone", phone_required: "phone", email_invalid: "email",
  address_invalid: "street", market_invalid: "market", job_type_invalid: "jobType", division_invalid: "divisions", source_invalid: "source",
  appointment_invalid: "slot", slot_invalid: "slot", slot_taken: "slot", estimator_invalid: "slot",
};
const ORDER: (keyof Errors)[] = ["phone", "firstName", "lastName", "email", "source", "jobType", "divisions", "street", "city", "zip", "market", "slot", "form"];
const serverText = (code?: string) => (en.leads.errors as Record<string, string>)[code ?? ""] ?? en.leads.errors.generic;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

function Field(props: { name: keyof Errors; label: string; error?: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="field" data-field={props.name}>
      <label id={`lbl-${props.name}`}>{props.label}</label>
      {props.children}
      {props.hint && <p className="muted small-text">{props.hint}</p>}
      {props.error && <p className="error field-error" id={`err-${props.name}`} role="alert">{props.error}</p>}
    </div>
  );
}

export function IntakeForm() {
  const phoneRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const [phone, setPhone] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [looking, setLooking] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [propertyId, setPropertyId] = useState<string>("new");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [email, setEmail] = useState("");
  const [source, setSource] = useState<string>("");
  const [jobType, setJobType] = useState<JobTypeChoice | "">("");
  const [divisions, setDivisions] = useState<Division[]>([]);
  const [address, setAddress] = useState({ street: "", city: "", state: "MO", zip: "" });
  const [market, setMarket] = useState<Market | "">("");
  const [picked, setPicked] = useState<Picked | null>(null);

  const [week, setWeek] = useState(() => mondayOf(localDate(new Date())));
  const [filter, setFilter] = useState<Market | "all">("all");
  const filterTouched = useRef(false);
  const [slots, setSlots] = useState<SlotData | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsFailed, setSlotsFailed] = useState(false);

  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);

  // ----- phone lookup (7+ digits, debounced) -----
  const debouncedPhone = useDebounced(phone, 250);
  useEffect(() => {
    if (!shouldLookup(debouncedPhone) || chosen) { if (!shouldLookup(debouncedPhone)) setLookup(null); return; }
    const ctl = new AbortController();
    setLooking(true);
    fetch(`/api/leads/lookup?phone=${encodeURIComponent(debouncedPhone)}`, { signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: Lookup | null) => setLookup(b))
      .catch(() => undefined)
      .finally(() => { if (!ctl.signal.aborted) setLooking(false); });
    return () => ctl.abort();
  }, [debouncedPhone, chosen]);

  const summaries: MatchSummary[] = lookup
    ? lookup.customers.map((c) => summarizeMatch(c, { pmRows: lookup.pms, divisions, market: market || null }))
    : [];
  const current = summaries.find((s) => s.customerId === chosen) ?? null;
  const previousEstimatorId = current?.recommendation.kind === "previous_estimator" ? current.recommendation.userId : null;
  const nameOf = (id: string) => lookup?.names[id] ?? "";

  function routeText(s: MatchSummary): string {
    const r = s.recommendation;
    if (r.kind === "previous_estimator") return t.routeTo(nameOf(r.userId) || "the same estimator");
    if (r.kind === "division_pm") return t.routePm(nameOf(r.userId) || "the manager", en.leads.divisionNames[r.division].toLowerCase());
    return r.kind === "pick_division" ? t.routePick : t.routeNone;
  }

  function useCustomer(s: MatchSummary) {
    setChosen(s.customerId);
    const hit = lookup?.customers.find((c) => c.id === s.customerId);
    setFirst(hit?.firstName ?? ""); setLast(hit?.lastName ?? ""); setEmail(hit?.email ?? "");
    if (hit?.phone) setPhone(hit.phone);
    const p = s.addresses[0];
    setPropertyId(p?.propertyId ?? "new");
    if (p) setMarket(p.market);
    setErrors({});
    // Next stop is the lead source; the name and address are already filled in.
    requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[data-field="source"] [tabindex="0"]')?.focus());
  }
  function notThem() {
    setChosen(null); setPropertyId("new"); setFirst(""); setLast(""); setEmail("");
  }
  const chosenAddress = current?.addresses.find((a) => a.propertyId === propertyId) ?? null;
  const usingNewAddress = !current || propertyId === "new";

  // Booking in the property's market: the grid follows the market until the CSR picks a filter themselves.
  useEffect(() => { if (!filterTouched.current) setFilter(market || "all"); }, [market]);

  // ----- open times -----
  const loadSlots = useCallback((w: string) => {
    setSlotsLoading(true); setSlotsFailed(false);
    return fetch(`/api/leads/slots?week=${w}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("slots"))))
      .then((b: SlotData) => setSlots(b))
      .catch(() => setSlotsFailed(true))
      .finally(() => setSlotsLoading(false));
  }, []);
  useEffect(() => { void loadSlots(week); }, [week, loadSlots]);

  // ----- submit -----
  function validate(): Errors {
    const e: Errors = {};
    if (!chosen && phone.replace(/\D/g, "").length < 10) e.phone = t.errors.phone;
    if (!chosen && !first.trim()) e.firstName = t.errors.firstName;
    if (!chosen && !last.trim()) e.lastName = t.errors.lastName;
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) e.email = t.errors.email;
    if (!source) e.source = t.errors.source;
    if (!jobType) e.jobType = t.errors.jobType;
    if (divisions.length === 0) e.divisions = t.errors.divisions;
    if (usingNewAddress) {
      if (!address.street.trim()) e.street = t.errors.street;
      if (!address.city.trim()) e.city = t.errors.city;
      if (!/^\d{5}(-\d{4})?$/.test(address.zip.trim())) e.zip = t.errors.zip;
    }
    if (!market) e.market = t.errors.market;
    return e;
  }
  function focusFirst(e: Errors) {
    const name = ORDER.find((k) => e[k]);
    if (!name) return;
    requestAnimationFrame(() => {
      const root = formRef.current?.querySelector(`[data-field="${name}"]`);
      (root?.querySelector<HTMLElement>('input, [tabindex="0"], button:not(:disabled)') ?? null)?.focus();
    });
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) return focusFirst(e);
    setBusy(true);
    const body = {
      customer: chosen ? { existingId: chosen } : { firstName: first, lastName: last, phone, email: email || undefined },
      property: current && propertyId !== "new" ? { existingId: propertyId } : address,
      market, jobType, divisions, source,
      appointmentAt: picked?.startsAt ?? null,
      overrideEstimatorId: picked?.estimatorId ?? null,
    };
    const res = await fetch("/api/leads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const out = ((await res?.json().catch(() => ({}))) ?? {}) as { error?: string; jobId?: string; jobNumber?: number; route?: { estimatorId: string | null; needsAssignment: boolean } };
    setBusy(false);
    if (!res?.ok) {
      const code = res?.status === 429 ? "rate_limited" : out.error;
      const field = FIELD_OF[code ?? ""] ?? "form";
      const next: Errors = { [field]: code === "slot_taken" ? t.slotTakenRefresh : serverText(code) };
      if (code === "slot_taken") { setPicked(null); void loadSlots(week); }
      setErrors(next);
      return focusFirst(next);
    }
    const name = chosen ? `${first} ${last}`.trim() : `${first.trim()} ${last.trim()}`;
    setDone({
      jobId: out.jobId ?? "", jobNumber: out.jobNumber ?? 0, name,
      when: picked ? whenLabel(new Date(picked.startsAt)) : null, who: picked?.estimatorName ?? null,
      unassigned: !!out.route?.needsAssignment,
    });
  }

  function nextCall() {
    setPhone(""); setLookup(null); setChosen(null); setPropertyId("new"); setFirst(""); setLast(""); setEmail("");
    setSource(""); setJobType(""); setDivisions([]); setAddress({ street: "", city: "", state: "MO", zip: "" }); setMarket("");
    setPicked(null); setErrors({}); setDone(null); filterTouched.current = false; setFilter("all");
    void loadSlots(week);
    requestAnimationFrame(() => phoneRef.current?.focus());
  }

  if (done) {
    return (
      <div className="panel booked" role="status">
        <h2>{done.when && done.who ? t.booked(done.name, done.when, done.who) : t.savedNoAppt(done.name)}</h2>
        {done.unassigned && <p className="warn">{en.leads.routedNone}</p>}
        <div className="row">
          <button type="button" autoFocus onClick={nextCall}>{t.nextCall}</button>
          <Link className="btn-link secondary-link" href={`/jobs/${done.jobId}`}>{t.openJob(done.jobNumber)}</Link>
        </div>
      </div>
    );
  }

  const matches = !chosen && lookup ? summaries : [];
  return (
    <form ref={formRef} onSubmit={submit} className="intake" noValidate>
      <div className="panel">
        <Field name="phone" label={t.phone} hint={t.phoneHint} error={errors.phone}>
          <input
            ref={phoneRef} id="src-phone" inputMode="tel" autoComplete="off" autoFocus value={phone} readOnly={!!chosen}
            aria-labelledby="lbl-phone" aria-invalid={!!errors.phone} aria-describedby={errors.phone ? "err-phone" : undefined}
            onChange={(e) => { setPhone(e.target.value); if (chosen) notThem(); }}
          />
        </Field>
        {looking && <p className="muted" role="status">{t.lookingUp}</p>}
        {!chosen && !looking && shouldLookup(phone) && lookup && lookup.customers.length === 0 && <p className="muted" role="status">{t.newCaller}</p>}
        {matches.map((s) => (
          <div key={s.customerId} className="banner" role="status">
            <p className="banner-title"><strong>{t.existing}: {s.name}</strong>{s.phone ? <span className="muted"> · {s.phone}</span> : null}</p>
            <p className="banner-route">{routeText(s)}</p>
            <button type="button" className="use-customer" onClick={() => useCustomer(s)}>{matches.length > 1 ? t.useCustomerFor(s.name) : t.useCustomer}</button>
            <p className="small-text"><strong>{t.addresses}:</strong> {s.addresses.length ? s.addresses.map((a) => a.line).join(" | ") : "-"}</p>
            <p className="small-text">
              <strong>{t.pastJobs}:</strong>{" "}
              {s.pastJobs.length === 0 ? t.noPastJobs : s.pastJobs.slice(0, 5).map((j, i) => (
                <span key={j.id}>{i > 0 && ", "}<Link href={`/jobs/${j.id}`}>{en.jobs.number} {j.jobNumber}</Link> ({stageLabel(j.stage)})</span>
              ))}
            </p>
          </div>
        ))}
        {current && (
          <div className="banner chosen" role="status">
            <p><strong>{t.usingCustomer(current.name)}</strong> <button type="button" className="secondary small" onClick={notThem}>{t.differentCustomer}</button></p>
            <p className="banner-route">{routeText(current)}</p>
          </div>
        )}
      </div>

      <div className="panel">
        {!chosen && (
          <div className="grid2">
            <Field name="firstName" label={t.firstName} error={errors.firstName}>
              <input id="src-first" autoComplete="off" value={first} aria-labelledby="lbl-firstName" aria-invalid={!!errors.firstName} aria-describedby={errors.firstName ? "err-firstName" : undefined} onChange={(e) => setFirst(e.target.value)} />
            </Field>
            <Field name="lastName" label={t.lastName} error={errors.lastName}>
              <input id="src-last" autoComplete="off" value={last} aria-labelledby="lbl-lastName" aria-invalid={!!errors.lastName} aria-describedby={errors.lastName ? "err-lastName" : undefined} onChange={(e) => setLast(e.target.value)} />
            </Field>
            <Field name="email" label={t.email} error={errors.email}>
              <input id="src-email" type="email" autoComplete="off" value={email} aria-labelledby="lbl-email" aria-invalid={!!errors.email} aria-describedby={errors.email ? "err-email" : undefined} onChange={(e) => setEmail(e.target.value)} />
            </Field>
          </div>
        )}

        <Field name="source" label={t.source} error={errors.source}>
          <ChoiceGroup label={t.source} value={source} onChange={setSource} invalid={!!errors.source} describedBy={errors.source ? "err-source" : undefined}
            options={LEAD_SOURCES.map((s) => ({ value: s, label: en.leads.sources[s] }))} />
        </Field>

        <Field name="jobType" label={t.jobType} hint={jobType === "unsure" ? t.jobTypeHint : undefined} error={errors.jobType}>
          <ChoiceGroup<JobTypeChoice> label={t.jobType} value={jobType} onChange={setJobType} invalid={!!errors.jobType} describedBy={errors.jobType ? "err-jobType" : undefined}
            options={(["insurance", "retail", "unsure"] as const).map((v) => ({ value: v, label: t.jobTypes[v] }))} />
        </Field>

        <Field name="divisions" label={t.divisions} hint={t.divisionsHint} error={errors.divisions}>
          <ToggleGroup<Division> label={t.divisions} value={divisions} onChange={setDivisions} invalid={!!errors.divisions} describedBy={errors.divisions ? "err-divisions" : undefined}
            options={DIVISIONS.map((d) => ({ value: d, label: en.leads.divisionNames[d] }))} />
        </Field>
      </div>

      <div className="panel">
        {current && (
          <Field name="street" label={t.whichAddress}>
            <ChoiceGroup<string> label={t.whichAddress} value={propertyId} onChange={(id) => { setPropertyId(id); const a = current.addresses.find((x) => x.propertyId === id); if (a) setMarket(a.market); }}
              options={[...current.addresses.map((a) => ({ value: a.propertyId, label: a.line })), { value: "new", label: t.newAddress }]} />
          </Field>
        )}
        {usingNewAddress && (
          <div className="grid2">
            <Field name="street" label={t.street} error={errors.street}>
              <input id="src-street" autoComplete="off" value={address.street} aria-labelledby="lbl-street" aria-invalid={!!errors.street} aria-describedby={errors.street ? "err-street" : undefined} onChange={(e) => setAddress({ ...address, street: e.target.value })} />
            </Field>
            <Field name="city" label={t.city} error={errors.city}>
              <input id="src-city" autoComplete="off" value={address.city} aria-labelledby="lbl-city" aria-invalid={!!errors.city} aria-describedby={errors.city ? "err-city" : undefined} onChange={(e) => setAddress({ ...address, city: e.target.value })} />
            </Field>
            <Field name="zip" label={`${t.state} / ${t.zip}`} error={errors.zip}>
              <div className="row nogap">
                <input id="src-state" className="state-input" maxLength={2} autoComplete="off" aria-label={t.state} value={address.state} onChange={(e) => setAddress({ ...address, state: e.target.value.toUpperCase() })} />
                <input id="src-zip" inputMode="numeric" maxLength={10} autoComplete="off" aria-labelledby="lbl-zip" aria-invalid={!!errors.zip} aria-describedby={errors.zip ? "err-zip" : undefined} value={address.zip} onChange={(e) => setAddress({ ...address, zip: e.target.value })} />
              </div>
            </Field>
          </div>
        )}
        {chosenAddress && !usingNewAddress && <p className="muted small-text">{chosenAddress.line}</p>}
        <Field name="market" label={t.market} error={errors.market}>
          <ChoiceGroup<Market> label={t.market} value={market} onChange={setMarket} invalid={!!errors.market} describedBy={errors.market ? "err-market" : undefined}
            options={MARKETS.map((m) => ({ value: m, label: en.leads.markets[m] }))} />
        </Field>
      </div>

      <div className="panel" data-field="slot">
        <h2>{t.appointment}</h2>
        <p className="muted small-text">{t.appointmentHint}</p>
        <SlotPicker
          data={slots} loading={slotsLoading} failed={slotsFailed} week={week} onWeek={setWeek}
          filter={filter} onFilter={(f) => { filterTouched.current = true; setFilter(f); }} preferMarket={market || null}
          previousEstimatorId={previousEstimatorId} routedEstimatorId={previousEstimatorId} picked={picked} onPick={setPicked} invalid={errors.slot}
        />
      </div>

      <div className="row" data-field="form">
        <button type="submit" className="book" disabled={busy}>{busy ? t.booking : picked ? t.book : t.saveNoAppt}</button>
        {Object.keys(errors).length > 0 && !errors.form && <span className="error">{t.fixErrors}</span>}
        {errors.form && <span className="error" role="alert">{errors.form}</span>}
      </div>
    </form>
  );
}
