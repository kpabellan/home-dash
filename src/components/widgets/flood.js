"use client";

import { useEffect, useState } from "react";
import { CircleCheck, CircleHelp, Droplets, Siren, TriangleAlert, Waves } from "lucide-react";
import { useDash, useFlood, useNow } from "../DashContext";
import { LineChart, Meter, useElementSize } from "../charts";
import { Button, cx } from "../ui";
import { EmptyState, SetupButton, WidgetHeader } from "./common";
import { scheduleLabel } from "./sounds";
import { HOUR, STATUS_LABELS, nearestHour, reaches } from "@/lib/flood";
import { formatTime } from "@/lib/format";
import { refreshPoll } from "@/lib/usePoll";

const STATUS = {
  unlikely: { Icon: CircleCheck, color: "var(--good)" },
  watch: { Icon: TriangleAlert, color: "var(--warn)" },
  likely: { Icon: Waves, color: "var(--bad)" },
  unknown: { Icon: CircleHelp, color: "var(--text-3)" },
};

const inches = (v) => (v == null ? "—" : `${v.toFixed(2)} in`);

// The server is asked every minute, so three without an answer means it's gone.
const LOST_AFTER_MS = 3 * 60 * 1000;

// The latest result, downgraded to "unknown" once it's too old to trust. Goes
// by the time since it arrived, so a wrong clock on this device doesn't matter.
function useFloodStatus() {
  const { data, error, updatedAt } = useFlood();
  useNow(15000);
  // A phone waking up shows the old result until it re-renders, so do that now.
  const [, wake] = useState(0);
  useEffect(() => {
    const onVisible = () => wake((n) => n + 1);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onVisible);
    };
  }, []);

  if (!data) {
    if (!error) return null;
    return { configured: true, status: "unknown", message: "Can't reach the dashboard server.", offline: true };
  }
  const elapsed = Date.now() - updatedAt;
  if (elapsed < -60000 || elapsed > Math.min(LOST_AFTER_MS, Math.max(90000, data.validFor))) {
    return {
      ...data,
      status: "unknown",
      message: error || elapsed < 0 ? "Lost contact with the dashboard server." : "Checking again…",
      offline: true,
      rain12: null,
      rain3: null,
      alerts: null,
      chart: [],
    };
  }
  return data;
}

// When the road might flood, in one line. Never says "not forecast" unless the
// forecast is there to back it up.
function outlook(data, now, hour12) {
  const at = (t) => scheduleLabel(nearestHour(t), now, hour12);
  if (data.reachedNow && data.rain12 != null) return "12-hour rain is at flood level now";
  if (data.reachesAt) {
    // Without the server, the last prediction can be long past.
    if (data.offline && data.reachesAt < now) return "May have reached flood level since";
    if (data.reachesAt - now < HOUR) return "Could reach flood level within the hour";
    return `Could reach flood level around ${at(data.reachesAt)}${data.orEarlier ? " or earlier" : ""}`;
  }
  if (data.status === "unknown" || !data.forecastUntil) return null;
  if (data.forecastUntil - now > 46 * HOUR) return "Not forecast to reach flood level in the next 48 hours";
  return `Not forecast to reach flood level through ${at(data.forecastUntil)}`;
}

function Status({ data, now, hour12, compact }) {
  const { Icon, color } = STATUS[data.status];
  const next = outlook(data, now, hour12);
  return (
    <div className={cx("flex shrink-0", compact ? "gap-2" : "gap-3")}>
      <Icon size={compact ? 20 : 30} style={{ color }} className="shrink-0 mt-0.5" />
      <div className="min-w-0">
        <div className={cx("font-semibold leading-tight tracking-tight", compact ? "text-[15px]" : "text-xl")}>
          {STATUS_LABELS[data.status]}
        </div>
        {data.message && <div className="text-xs text-fg-2 mt-0.5">{data.message}</div>}
        {next && !(compact && data.message) && <div className="text-xs text-fg-2 mt-0.5">{next}</div>}
      </div>
    </div>
  );
}

function Alerts({ data, now, hour12, max, compact }) {
  if (data.offline) return null;
  if (!data.alerts) return <div className="shrink-0 text-xs text-fg-3">Couldn&apos;t check for weather alerts</div>;
  if (!data.alerts.length) return null;
  const more = data.alerts.length - max;
  return (
    <ul className="shrink-0 space-y-1 text-xs">
      {data.alerts.slice(0, max).map((a, i) => {
        const upcoming = a.from && a.from > now;
        const time = upcoming ? a.from : a.until;
        return (
          <li key={a.event} className="flex items-center gap-1.5 min-w-0">
            <Siren size={13} className="shrink-0 text-fg-3" />
            <span className="font-medium text-fg truncate">{a.event}</span>
            {time && !compact && (
              <span className="text-fg-3 whitespace-nowrap">
                {upcoming ? "from" : "until"} {scheduleLabel(new Date(time), now, hour12)}
              </span>
            )}
            {i === max - 1 && more > 0 && <span className="text-fg-3 shrink-0">+{more}</span>}
          </li>
        );
      })}
    </ul>
  );
}

// Blue for rain, then the status colors, on the same cutoffs as the status.
function levelColor(rain, level, watchShare) {
  if (reaches(rain, level)) return "var(--bad)";
  if (reaches(rain, level * watchShare)) return "var(--warn)";
  return "var(--series-1)";
}

// No bar at all without a total: an empty one would look like a dry day.
function RainMeter({ label, title, rain, level, watchShare, partial, narrow }) {
  return (
    <div className="flex-1 min-w-0" title={title}>
      <div className="flex items-baseline justify-between gap-2 text-xs mb-1.5">
        <span className="text-fg-3 truncate">{label}</span>
        <span className="tabular-nums whitespace-nowrap">
          {partial && rain != null && <span className="text-fg-3">at least </span>}
          <span className="font-medium">{rain == null ? "No reading" : rain.toFixed(2)}</span>
          {rain != null && <span className="text-fg-3">{partial && narrow ? " in" : ` / ${inches(level)}`}</span>}
        </span>
      </div>
      {rain != null && <Meter value={(rain / level) * 100} color={levelColor(rain, level, watchShare)} />}
    </div>
  );
}

function Meters({ data, narrow }) {
  if (!data.levels) return null;
  const { rain12, rain3, watchShare } = data.levels;
  const partial = data.hoursReported < 12;
  return (
    <div className="flex gap-4 shrink-0">
      <RainMeter
        label={narrow ? "12 h" : "12 hours"}
        title="Rain in the last 12 hours"
        rain={data.rain12}
        level={rain12}
        watchShare={watchShare}
        partial={partial}
        narrow={narrow}
      />
      <RainMeter
        label={narrow ? "3 h" : "3 hours"}
        title="Heaviest 3 hours of the last 12"
        rain={data.rain3}
        level={rain3}
        watchShare={watchShare}
        partial={partial}
        narrow={narrow}
      />
    </div>
  );
}

const MEASURED = "var(--text-2)";
const FORECAST = "var(--text-3)";

function Key({ color, dashed, children }) {
  return (
    <span className="flex items-center gap-1.5">
      <svg width={16} height={2} aria-hidden>
        <line
          x1={1}
          x2={15}
          y1={1}
          y2={1}
          stroke={color}
          strokeWidth={2}
          strokeDasharray={dashed ? "2 4" : undefined}
        />
      </svg>
      {children}
    </span>
  );
}

function RainChart({ data, now, hour12, compact }) {
  const { chart, levels } = data;
  if (!chart?.length || !levels) return <div className="flex-1 min-h-0" />;
  const last = chart.length - 1;
  const nowIndex = Math.min(last, Math.max(0, (now - chart[0].t) / HOUR));
  // Matches how LineChart spaces its points.
  const left = (i) => `calc((100% - 6px) * ${i / last})`;
  const days = chart
    .map(({ t }, i) => ({ date: nearestHour(t), i }))
    .filter(
      ({ date, i }) =>
        date.getHours() === 0 && Math.abs(i - nowIndex) > last * (compact ? 0.2 : 0.12) && i < last * 0.93,
    );
  const peak = data.peak && data.status !== "unknown" ? `, forecast to peak at ${inches(data.peak.rain)}` : "";

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3 text-[11px] text-fg-3 shrink-0">
        <span className="truncate">{compact ? "12-hour rain" : "Rolling 12-hour rain"}</span>
        <span className="flex gap-3 shrink-0">
          {!compact && <Key color={MEASURED}>Measured</Key>}
          <Key color={FORECAST} dashed>
            Forecast
          </Key>
        </span>
      </div>
      <div
        className="flex-1 min-h-0 relative"
        role="img"
        aria-label={`Rolling 12-hour rain: ${inches(data.rain12)} now${peak}. Flood level ${inches(levels.rain12)}.`}
      >
        <div className="absolute inset-y-0 w-px bg-[var(--hairline)]" style={{ left: left(nowIndex) }} />
        <LineChart
          series={[
            {
              key: "forecast",
              label: "forecast",
              values: chart.map((c) => c.forecast),
              color: FORECAST,
              dashed: true,
              dot: false,
            },
            { key: "measured", label: "measured", values: chart.map((c) => c.measured), color: MEASURED },
          ]}
          times={chart.map((c) => c.t)}
          line={{
            value: levels.rain12,
            color: "var(--bad)",
            label: `${compact ? "" : "Flood level "}${inches(levels.rain12)}`,
          }}
          format={inches}
          formatTime={(at) => scheduleLabel(at, now, hour12)}
          nullLabel={null}
        />
      </div>
      <div className="relative h-4 leading-4 text-[11px] text-fg-3 shrink-0" aria-hidden>
        {/* With no forecast "now" is the right edge, so the label sits before it. */}
        <span
          className={cx("absolute text-fg-2", nowIndex > last * 0.95 ? "-translate-x-full" : "-translate-x-1/2")}
          style={{ left: left(nowIndex) }}
        >
          Now
        </span>
        {days.map(({ date, i }) => (
          <span key={i} className="absolute -translate-x-1/2" style={{ left: left(i) }}>
            {date.toLocaleDateString([], { weekday: "short" })}
          </span>
        ))}
      </div>
    </div>
  );
}

// Today's 12-hour rain next to the totals that closed the road before.
function PastFloods({ data, max }) {
  const floods = (data.pastFloods ?? []).slice(0, max);
  if (!floods.length) return null;
  const { rain12: level, watchShare } = data.levels;
  const top = Math.max(level, data.rain12 ?? 0, ...floods.map((f) => f.rain12));
  const rows = [
    { id: "now", label: "Now", rain: data.rain12, color: levelColor(data.rain12, level, watchShare) },
    ...floods.map((f) => ({ id: f.id, label: f.label, rain: f.rain12, color: "var(--text-3)" })),
  ];
  return (
    <div className="shrink-0">
      <div className="text-[11px] text-fg-3 mb-1">Most rain in 12 hours, past floods</div>
      {rows.map((r) => (
        <div key={r.id} className="h-5 grid grid-cols-[5.5rem_1fr_3.2rem] items-center gap-2 text-xs">
          <span className={cx("truncate", r.id === "now" ? "font-medium" : "text-fg-2")}>{r.label}</span>
          {r.rain == null ? <span /> : <Meter value={(r.rain / top) * 100} color={r.color} height={4} />}
          <span className="text-right tabular-nums">{inches(r.rain)}</span>
        </div>
      ))}
    </div>
  );
}

function useReport(onSaved) {
  const { toast } = useDash();
  const [busy, setBusy] = useState(false);

  const undo = async (id) => {
    const res = await fetch(`/api/flood/reports?id=${id}`, { method: "DELETE" }).catch(() => null);
    toast(res?.ok ? "Report removed" : "Couldn't remove that report.");
    refreshPoll("/api/flood");
    onSaved?.();
  };

  const send = async (kind) => {
    setBusy(true);
    const res = await fetch("/api/flood/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind }),
    }).catch(() => null);
    const body = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return toast(body?.error ?? "Couldn't save. The dashboard server didn't answer.");
    const rain = body.rain12 == null ? "without a rain total" : `with ${inches(body.rain12)} of rain`;
    toast(`Saved “${kind === "water" ? "Water on road" : "Clear"}” ${rain}`, {
      label: "Undo",
      run: () => undo(body.id),
    });
    refreshPoll("/api/flood");
    onSaved?.();
  };
  return { busy, send };
}

export function ReportButtons({ onSaved, className }) {
  const { busy, send } = useReport(onSaved);
  return (
    <div className={cx("flex gap-2 shrink-0", className)}>
      <Button className="flex-1 whitespace-nowrap" disabled={busy} onClick={() => send("water")}>
        <Droplets size={14} /> Water on road
      </Button>
      <Button className="flex-1" disabled={busy} onClick={() => send("clear")}>
        Clear
      </Button>
    </div>
  );
}

export function FloodWidget() {
  const [ref, { width, height }] = useElementSize();
  const { settings } = useDash();
  const data = useFloodStatus();
  const now = new Date();
  const { hour12 } = settings.clock;

  let content = null;
  if (data && !data.configured) {
    content = (
      <EmptyState
        icon={Waves}
        title="Which road floods?"
        hint="Set its location to see when rain may flood it."
        action={<SetupButton tab="flood">Set location</SetupButton>}
      />
    );
  } else if (data && width > 0) {
    // Sized by the space there is, so a short row height drops the extras and
    // never the status or the safety note.
    const wide = width >= 620;
    const short = height < 180;
    const compact = width < 260 || (short && !wide);
    const crowded = short || (height < 260 && Boolean(data.message));
    // A long explanation or a report leaves less room for the lists.
    const busy = Boolean(data.message || data.waterReportedAt) && height < 500;
    const shared = { data, now, hour12 };
    const header = (
      <WidgetHeader
        icon={Waves}
        title={data.name || "Flood watch"}
        right={
          !compact &&
          data.gaugeAt && (
            <span title="Latest report from the rain gauge">
              {data.gauge} {scheduleLabel(new Date(data.gaugeAt), now, hour12)}
            </span>
          )
        }
      />
    );
    const reported = data.waterReportedAt && (
      <div className="shrink-0 flex items-center gap-1.5 text-xs text-fg-2">
        <Droplets size={13} className="text-fg-3" /> Water reported at{" "}
        {formatTime(new Date(data.waterReportedAt), { hour12 })}
      </div>
    );
    const safety = (
      <p className="shrink-0 text-[11px] leading-snug text-fg-3">
        Estimate only. It can&apos;t see the road. Never drive through water.
      </p>
    );

    // Only the part above the safety note can ever be cut off.
    content = (
      <div className={cx("h-full flex flex-col", compact ? "gap-2 p-3.5" : "gap-3 p-4", short && "!p-3")}>
        {!crowded && header}
        {wide ? (
          <div className="flex-1 min-h-0 flex gap-6 overflow-hidden">
            <div className="w-[42%] max-w-[420px] flex flex-col gap-3">
              <Status {...shared} />
              <Alerts {...shared} max={height < 300 || (busy && height < 400) ? 1 : busy ? 2 : 3} />
              {!short && reported}
              {height >= 300 && <Meters data={data} narrow={width < 800} />}
              {height >= 400 && data.levels && <PastFloods data={data} max={height >= 500 ? 6 : busy ? 2 : 3} />}
              {height >= 300 && !data.offline && <ReportButtons className="mt-auto" />}
            </div>
            <div className="flex-1 min-w-0 flex flex-col">
              <RainChart {...shared} />
            </div>
          </div>
        ) : (
          <div className={cx("flex-1 min-h-0 flex flex-col overflow-hidden", compact ? "gap-2" : "gap-3")}>
            <Status {...shared} compact={compact} />
            <Alerts {...shared} max={height >= 520 ? 2 : 1} compact={compact} />
            {height >= 300 && reported}
            {height >= 260 && !compact && <Meters data={data} narrow={width < 400} />}
            {height >= 260 && <RainChart {...shared} compact={compact} />}
            {height >= 520 && !compact && data.levels && <PastFloods data={data} max={3} />}
            {height >= 400 && !compact && !data.offline && <ReportButtons />}
          </div>
        )}
        {safety}
      </div>
    );
  }

  return (
    <div ref={ref} className={cx("h-full", !data && "animate-pulse")}>
      {content}
    </div>
  );
}
