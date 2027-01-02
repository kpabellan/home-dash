"use client";

import { useMemo, useState } from "react";
import { WIDGETS } from "./widgets/registry";
import { useDash, useLaunches, useProxmox } from "./DashContext";
import { Button, Field, Modal, Select, inputClass } from "./ui";
import { RANGES, distanceLabel } from "@/lib/launches";

function timeZones() {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [
      "UTC",
      "America/New_York",
      "America/Chicago",
      "America/Denver",
      "America/Los_Angeles",
      "Europe/London",
      "Europe/Paris",
      "Asia/Tokyo",
    ];
  }
}

// Lists the cluster's nodes; keeps a saved node selectable even if it's offline
// or the API is unreachable right now.
function NodeSelect({ value, onChange, emptyLabel }) {
  const { data } = useProxmox();
  const names = (data?.nodes ?? []).map((n) => n.name);
  if (value && !names.includes(value)) names.push(value);
  return (
    <Select
      value={value ?? ""}
      onChange={onChange}
      options={[{ value: "", label: emptyLabel ?? "Any" }, ...names.map((n) => ({ value: n, label: n }))]}
    />
  );
}

// Where a metric tile gets its numbers: this server, the cluster, or one node.
function MetricSourceSelect({ value, onChange }) {
  const { proxmoxAvailable } = useDash();
  const { data } = useProxmox(proxmoxAvailable);
  const nodes = (data?.nodes ?? []).map((n) => n.name);
  if (value?.startsWith("node:") && !nodes.includes(value.slice(5))) nodes.push(value.slice(5));
  const options = [
    { value: "auto", label: proxmoxAvailable ? "Automatic (Proxmox cluster)" : "Automatic (this server)" },
    { value: "host", label: "This server (where Home Dash runs)" },
    ...(proxmoxAvailable
      ? [
          { value: "cluster", label: "Proxmox cluster" },
          ...nodes.map((n) => ({ value: `node:${n}`, label: `Proxmox node: ${n}` })),
        ]
      : []),
  ];
  return (
    <>
      <Select value={value || "auto"} onChange={onChange} options={options} />
      {!proxmoxAvailable && (
        <p className="text-xs text-fg-3 mt-2">Connect Proxmox to show your cluster or a node here.</p>
      )}
    </>
  );
}

// Near home, anywhere, or one site, listed from nearest to farthest.
function LaunchSiteSelect({ value = "nearest", onChange }) {
  const { settings } = useDash();
  const { data } = useLaunches();
  const metric = settings.weather.units === "metric";
  const sites = data?.sites ?? [];
  const nearest = sites.filter((s) => data.nearest.includes(s.id)).map((s) => s.name);
  const siteOptions = sites.map((s) => ({
    value: `site:${s.id}`,
    label: [s.name, distanceLabel(s.km, metric), s.planned ? `${s.planned} planned` : "none planned"]
      .filter(Boolean)
      .join(" · "),
  }));
  // Keeps the saved site selected while the list can't be loaded.
  if (value.startsWith("site:") && !siteOptions.some((o) => o.value === value)) {
    siteOptions.unshift({ value, label: "The site chosen before" });
  }
  return (
    <>
      <Select
        value={value}
        onChange={onChange}
        options={[
          { value: "nearest", label: nearest.length ? `Nearest to me (${nearest.join(", ")})` : "Nearest to me" },
          ...RANGES.map((r) => ({ value: r.value, label: `Within ${metric ? r.metric : r.imperial} of me` })),
          { value: "any", label: "Anywhere in the world" },
          ...(siteOptions.length ? [{ label: "One launch site", options: siteOptions }] : []),
        ]}
      />
      {data && !data.located && (
        <p className="text-xs text-fg-3 mt-2">Set your location in Settings → General to see what&apos;s near you.</p>
      )}
    </>
  );
}

export default function TileConfigModal({ tile, services, onClose, onSave }) {
  const def = tile ? WIDGETS[tile.type] : null;
  // Only what's changed here is saved, so it can't undo a change made on another
  // device while this is open.
  const [changes, setChanges] = useState({});
  const draft = { ...tile?.config, ...changes };
  const zones = useMemo(() => timeZones(), []);

  if (!tile || !def) return null;
  const set = (key, value) => setChanges((c) => ({ ...c, [key]: value }));

  return (
    <Modal
      open
      onClose={onClose}
      title={`${def.name} settings`}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => onSave(tile.id, changes)}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(tile.id, changes);
        }}
      >
        {def.fields.map((f) => (
          <Field key={f.key} label={f.label}>
            {f.type === "text" && (
              <input
                value={draft[f.key] ?? ""}
                onChange={(e) => set(f.key, e.target.value)}
                placeholder={f.placeholder}
                className={inputClass}
              />
            )}
            {f.type === "select" && (
              <Select value={draft[f.key] ?? f.options[0].value} onChange={(v) => set(f.key, v)} options={f.options} />
            )}
            {f.type === "service" && (
              <Select
                value={draft[f.key] ?? ""}
                onChange={(v) => set(f.key, v)}
                options={services.map((s) => ({ value: s.id, label: s.name }))}
              />
            )}
            {f.type === "metricSource" && <MetricSourceSelect value={draft[f.key]} onChange={(v) => set(f.key, v)} />}
            {f.type === "launchSite" && <LaunchSiteSelect value={draft[f.key]} onChange={(v) => set(f.key, v)} />}
            {f.type === "pveNode" && (
              <NodeSelect value={draft[f.key]} onChange={(v) => set(f.key, v)} emptyLabel={f.emptyLabel} />
            )}
            {f.type === "timezone" && (
              <Select
                value={draft[f.key] ?? ""}
                onChange={(v) => set(f.key, v)}
                options={[
                  { value: "", label: "Local time" },
                  ...zones.map((z) => ({ value: z, label: z.replace(/_/g, " ") })),
                ]}
              />
            )}
          </Field>
        ))}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
