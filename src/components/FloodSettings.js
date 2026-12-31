"use client";

import { useEffect, useState } from "react";
import { MapPin, Plus, Trash2 } from "lucide-react";
import { uid } from "@/lib/format";
import { refreshPoll } from "@/lib/usePoll";
import { ReportButtons } from "./widgets/flood";
import { Button, Field, IconButton, SectionTitle, cx, inputClass } from "./ui";

const draftOf = (s) => ({
  location: "",
  name: s.name,
  station: s.station,
  rain: String(s.flood.rain),
  clearDays: String(s.flood.clearDays),
  pastFloods: s.pastFloods.map((f) => ({ ...f, rain12: String(f.rain12) })),
});

async function request(options) {
  const res = await fetch("/api/flood/settings", { cache: "no-store", ...options }).catch(() => null);
  const body = await res?.json().catch(() => null);
  if (!res?.ok || !body) throw new Error(body?.error ?? "The dashboard server couldn't be reached.");
  return body;
}

// Unlike the other tabs, these settings live on the server and apply to every
// device, so they're saved with a button rather than on each keystroke.
export default function FloodTab({ toast }) {
  const [saved, setSaved] = useState(null);
  // What the form started from. Only fields changed since are sent, so a tab
  // left open on one device can't undo changes made on another.
  const [base, setBase] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    request()
      .then((s) => {
        setSaved(s);
        setBase(draftOf(s));
        setDraft(draftOf(s));
      })
      .catch((e) => setError(e.message));
  }, []);

  // The gauge and the map are looked up after saving, so check back until both
  // are known.
  const waiting = saved?.locationSet && !(saved.gauge && saved.surveyed) && !saved.errors.length;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => request().then(setSaved, () => {}), 2000);
    return () => clearInterval(t);
  }, [waiting]);

  if (!draft) return <p className="text-sm text-fg-3">{error ?? "Loading…"}</p>;

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const setFlood = (id, patch) =>
    set({ pastFloods: draft.pastFloods.map((f) => (f.id === id ? { ...f, ...patch } : f)) });
  const changed = (...keys) => keys.some((k) => JSON.stringify(draft[k]) !== JSON.stringify(base[k]));
  const dirty = changed(...Object.keys(draft));

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await request({
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // Blank keeps the saved location.
          ...(draft.location.trim() && { location: draft.location }),
          ...(changed("name") && { name: draft.name }),
          ...(changed("station") && { station: draft.station }),
          ...(changed("rain", "clearDays") && {
            flood: {
              ...(changed("rain") && { rain: draft.rain }),
              ...(changed("clearDays") && { clearDays: draft.clearDays }),
            },
          }),
          ...(changed("pastFloods") && {
            pastFloods: draft.pastFloods.filter((f) => f.label.trim() || f.rain12.trim()),
          }),
        }),
      });
      setSaved(next);
      setBase(draftOf(next));
      setDraft(draftOf(next));
      toast("Flood settings saved for every device");
      refreshPoll("/api/flood");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const removeReport = async (id) => {
    const res = await fetch(`/api/flood/reports?id=${id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) toast("Couldn't remove that report.");
    request().then(setSaved, () => {});
    refreshPoll("/api/flood");
  };

  return (
    <>
      <form onSubmit={save} className="space-y-8">
        <section>
          <SectionTitle>Road</SectionTitle>
          <div className="space-y-4">
            <Field
              label="Location"
              hint={
                saved.locationSet
                  ? "Saved on the server and not shown here. Paste a new one to replace it."
                  : "In Google Maps, right-click the road and click the numbers to copy them. US only."
              }
            >
              <div className="relative">
                <MapPin size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" />
                <input
                  value={draft.location}
                  onChange={(e) => set({ location: e.target.value })}
                  placeholder={saved.locationSet ? "Location saved" : "Latitude, longitude"}
                  aria-label="Location"
                  autoComplete="off"
                  className={cx(inputClass, "pl-9")}
                />
              </div>
            </Field>
            <Field label="Name">
              <input
                value={draft.name}
                onChange={(e) => set({ name: e.target.value })}
                placeholder="Flood watch"
                aria-label="Name"
                className={inputClass}
              />
            </Field>
            <Field label="Rain gauge" hint={gaugeHint(saved, waiting)}>
              <input
                value={draft.station}
                onChange={(e) => set({ station: e.target.value })}
                placeholder="Nearest airport"
                aria-label="Rain gauge"
                autoCapitalize="characters"
                className={cx(inputClass, "uppercase placeholder:normal-case")}
              />
            </Field>
          </div>
          {saved.errors.length > 0 && <p className="text-xs text-fg-2 mt-3">Last check: {saved.errors.join(". ")}</p>}
        </section>

        <section>
          <SectionTitle>How it floods</SectionTitle>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Rain that floods it">
              <Amount value={draft.rain} onChange={(rain) => set({ rain })} label="Rain that floods it" />
            </Field>
            <Field label="Time to clear">
              <Amount
                value={draft.clearDays}
                onChange={(clearDays) => set({ clearDays })}
                label="Time to clear"
                unit="days"
              />
            </Field>
          </div>
          <p className="text-xs text-fg-3 mt-3 leading-relaxed">
            The rain that first puts water on the road after a dry spell, and how long the water stays once a big storm
            is over. {landHint(saved)}
          </p>
        </section>

        <section>
          <SectionTitle>Past floods</SectionTitle>
          <div className="space-y-2">
            {draft.pastFloods.map((f) => (
              <div key={f.id} className="flex items-center gap-2">
                <input
                  value={f.label}
                  onChange={(e) => setFlood(f.id, { label: e.target.value })}
                  placeholder="Month and year"
                  aria-label="When it flooded"
                  className={inputClass}
                />
                <div className="w-28 shrink-0">
                  <Amount
                    value={f.rain12}
                    onChange={(rain12) => setFlood(f.id, { rain12 })}
                    label="Most rain in 12 hours"
                  />
                </div>
                <IconButton
                  label="Remove"
                  onClick={() => set({ pastFloods: draft.pastFloods.filter((x) => x.id !== f.id) })}
                  className="shrink-0 hover:!text-[var(--bad)]"
                >
                  <Trash2 size={15} />
                </IconButton>
              </div>
            ))}
          </div>
          <Button
            onClick={() => set({ pastFloods: [...draft.pastFloods, { id: uid(), label: "", rain12: "" }] })}
            className={cx(draft.pastFloods.length > 0 && "mt-3")}
          >
            <Plus size={14} /> Add a flood
          </Button>
          <p className="text-xs text-fg-3 mt-3">Use the most rain in any 12 hours at the gauge.</p>
        </section>

        <div>
          {error && <p className="text-xs text-[var(--bad)] mb-2">{error}</p>}
          <div className="flex items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy || !dirty}>
              {busy ? "Saving…" : "Save"}
            </Button>
            <span className="text-xs text-fg-3">{dirty ? "Unsaved changes" : "Shared with every device"}</span>
          </div>
        </div>
      </form>

      <section>
        <SectionTitle>What you&apos;ve seen</SectionTitle>
        <p className="text-sm text-fg-2 mb-3">
          Say what the road is doing. It corrects the estimate straight away, and is saved with the rain at that moment.
        </p>
        <ReportButtons onSaved={() => request().then(setSaved, () => {})} />
        {saved.reports.length > 0 && (
          <ul className="rounded-xl border border-line divide-y divide-[var(--hairline)] mt-3 overflow-hidden">
            {saved.reports.map((r) => (
              <li key={r.id} className="flex items-center gap-3 pl-3 pr-1.5 py-1.5">
                <div className="flex-1 min-w-0">
                  <div className="text-sm">{r.kind === "water" ? "Water on road" : "Clear"}</div>
                  <div className="text-xs text-fg-3 truncate">
                    {new Date(r.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} ·{" "}
                    {r.rain12 == null ? "no rain reading" : `${r.rain12.toFixed(2)} in of rain in 12 hours`}
                  </div>
                </div>
                <IconButton
                  label="Delete report"
                  onClick={() => removeReport(r.id)}
                  className="hover:!text-[var(--bad)]"
                >
                  <Trash2 size={15} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <SectionTitle>Phone alerts</SectionTitle>
        <p className="text-sm text-fg-2">
          {saved.ntfy.error ??
            (saved.ntfy.configured
              ? "On. The server sends one through ntfy when the status changes."
              : "Off. Set FLOOD_NTFY_URL on the server to get them through ntfy.")}
        </p>
      </section>
    </>
  );
}

function gaugeHint({ gauge, locationSet }, waiting) {
  if (gauge) {
    const miles = gauge.miles && `about ${gauge.miles} ${gauge.miles === 1 ? "mile" : "miles"} away`;
    return `Using ${[gauge.id, gauge.name, miles].filter(Boolean).join(", ")}.`;
  }
  if (waiting) return "Looking for the nearest gauge…";
  return locationSet ? "Not found yet." : "An airport code like KJFK, or blank for the nearest one.";
}

function landHint({ land, surveyed, locationSet }) {
  if (land) {
    const size = land.acres ? `about ${land.acres} ${land.acres === 1 ? "acre" : "acres"}` : "less than an acre";
    const share = land.roadPercent ? `about ${land.roadPercent}%` : "only slightly";
    return `The road sits in a low spot of ${size}, and water reaches it when that's ${share} full.`;
  }
  if (surveyed && locationSet) return "The elevation map shows no low spot here, so a typical one is used.";
  return locationSet ? "The elevation map hasn't loaded yet, so a typical low spot is used for now." : "";
}

function Amount({ value, onChange, label, unit = "in" }) {
  return (
    <div className="relative">
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
        aria-label={`${label}, in ${unit === "in" ? "inches" : unit}`}
        className={cx(inputClass, "tabular-nums", unit === "in" ? "pr-8" : "pr-12")}
      />
      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-fg-3">{unit}</span>
    </div>
  );
}
