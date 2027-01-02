"use client";

import {
  ArrowUpRight,
  CalendarClock,
  CircleCheck,
  CircleHelp,
  CirclePause,
  CircleX,
  CloudOff,
  MapPin,
  Radio,
  Rocket,
  TriangleAlert,
} from "lucide-react";
import { useDash, useLaunches, useNow } from "../DashContext";
import { useElementSize } from "../charts";
import { cx } from "../ui";
import { EmptyState, SetupButton, StaleBadge, WidgetHeader } from "./common";
import { FlyingRocket, LaunchScene } from "./launchScene";
import { useLinkProps } from "./services";
import {
  DAY,
  countdown,
  distanceLabel,
  hasDate,
  hasLaunched,
  launchStage,
  launchesFor,
  rocketShape,
  sitesFor,
  webcastStage,
  whenLabel,
} from "@/lib/launches";
import { formatTime, hostOf } from "@/lib/format";

const STATUS = {
  go: { Icon: CircleCheck, color: "var(--good)", label: "Confirmed" },
  unconfirmed: { Icon: CircleHelp, color: "var(--warn)", label: "Not confirmed" },
  undated: { Icon: CalendarClock, color: "var(--text-3)", label: "Date may change" },
  hold: { Icon: CirclePause, color: "var(--warn)", label: "On hold" },
  flying: { Icon: FlyingRocket, color: "var(--text-2)", label: "In flight" },
  success: { Icon: CircleCheck, color: "var(--good)", label: "Launched" },
  partial: { Icon: TriangleAlert, color: "var(--warn)", label: "Partial failure" },
  failure: { Icon: CircleX, color: "var(--bad)", label: "Launch failed" },
};

// For these the big text is the status itself.
const statusIsHeadline = (launch) => hasLaunched(launch) || launch.status === "hold";

const joined = (...parts) => parts.filter(Boolean).join(" · ");

function LaunchLink({ launch, className, children }) {
  const linkProps = useLinkProps(`https://spacelaunchnow.app/launch/${launch.slug}/`);
  if (!launch.slug) return <div className={className}>{children}</div>;
  return (
    <a
      {...linkProps}
      className={cx(
        className,
        "hover:bg-[var(--hover)] transition",
        "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
      )}
    >
      {children}
    </a>
  );
}

// The one thing to read from across the room: time left, what's happening, or
// the date when there's no exact time to count down to.
function Headline({ launch, when, now, className, style }) {
  const left = countdown(launch, now);
  const props = { className: cx("font-semibold tracking-tight leading-none whitespace-nowrap", className), style };

  if (left) {
    return (
      <div {...props} role="timer" aria-label={`Liftoff in ${left.spoken}`}>
        <span className="text-fg-3 font-medium">T−</span>
        <span className="tabular-nums">{left.text}</span>
      </div>
    );
  }
  if (statusIsHeadline(launch)) return <div {...props}>{STATUS[launch.status].label}</div>;
  return <div {...props}>{launch.precision === "time" ? "Liftoff due" : when.date}</div>;
}

// Every second on the last day, so the countdown runs and turns over on time.
function useLaunchClock(launch) {
  const close = launch.precision === "time" && !hasLaunched(launch) && Math.abs(launch.net - Date.now()) < DAY;
  return useNow(close ? 1000 : 15000);
}

function useWhen(launch, now) {
  const { settings } = useDash();
  const { hour12 } = settings.clock;
  const when = whenLabel(launch, now, { hour12 });
  const timed = launch.precision === "time";
  const overdue = timed && !statusIsHeadline(launch) && launch.net <= now;
  const closes = launch.windowEnd && timed && !hasLaunched(launch) && launch.windowEnd > now;
  return {
    when,
    // Without an exact time the headline is the date, unless it's the status.
    detail: overdue
      ? "Waiting for an update"
      : timed || statusIsHeadline(launch)
        ? joined(when.date, when.time)
        : when.time,
    window: closes ? `Window closes ${formatTime(new Date(launch.windowEnd), { hour12 })}` : null,
  };
}

function Status({ launch }) {
  const { Icon, color, label } = STATUS[launch.status];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <Icon size={13} className="shrink-0" style={{ color }} />
      {label}
    </span>
  );
}

// Just the symbol, for where there's no room to spell it out.
function StatusIcon({ launch }) {
  const { Icon, color, label } = STATUS[launch.status];
  return (
    <span title={label} className="inline-flex shrink-0">
      <Icon size={13} style={{ color }} role="img" aria-label={label} />
    </span>
  );
}

function Webcast({ launch, now }) {
  const { stream, name } = launch;
  const linkProps = useLinkProps(stream?.url);
  const stage = webcastStage(launch, now);
  if (!stage) return null;
  const live = stage === "live";
  const label = live ? "Webcast live" : "Watch";
  const icon = <Radio size={13} className={cx("shrink-0", live ? "text-accent" : "text-fg-3")} />;

  if (!stream) {
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        {icon} {label}
      </span>
    );
  }
  return (
    <a
      {...linkProps}
      title={[stream.by, hostOf(stream.url).replace(/^www\./, "")].filter(Boolean).join(" on ")}
      aria-label={`${label}: ${name}`}
      className={cx(
        "group inline-flex items-center gap-1.5 whitespace-nowrap rounded -my-1 py-1 font-medium text-fg",
        "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
      )}
    >
      {icon}
      <span className="underline decoration-[var(--text-3)] underline-offset-2 group-hover:decoration-current">
        {label}
      </span>
      <ArrowUpRight size={12} className="-ml-1 shrink-0 text-fg-3 group-hover:text-fg" />
    </a>
  );
}

function Next({ launch, site, place, narrow, tight, oneLine }) {
  const now = useLaunchClock(launch);
  const { when, detail, window } = useWhen(launch, now);
  const stage = narrow ? null : launchStage(launch, now);
  // With a webcast running, it goes without saying that it's confirmed.
  const showStatus = !statusIsHeadline(launch) && !(launch.webcast && launch.status === "go");
  return (
    // The text stops short of the rocket.
    <div className={cx(stage && (place === "beside" ? "pr-8" : "pr-[max(6rem,22%)]"))}>
      {stage && <LaunchScene stage={stage} place={place} rocket={rocketShape(launch.rocket)} />}
      <LaunchLink launch={launch} className="block rounded-lg -mx-1.5 px-1.5">
        <div className={cx("font-semibold leading-snug", narrow ? "text-sm line-clamp-2" : "text-[17px] truncate")}>
          {launch.name}
        </div>
        <div className="text-xs text-fg-2 truncate mt-0.5">
          {joined(launch.rocket, !narrow && launch.provider, site)}
        </div>
      </LaunchLink>
      <Headline
        launch={launch}
        when={when}
        now={now}
        className={narrow ? "mt-2.5" : "mt-3"}
        style={{ fontSize: narrow ? "min(24px, 12cqw)" : "clamp(28px, 9cqw, 40px)" }}
      />
      {detail && <div className={cx("mt-2 truncate", narrow ? "text-xs" : "text-sm")}>{detail}</div>}
      {!tight && (
        <div
          className={cx(
            "flex flex-wrap content-start items-center gap-x-3 gap-y-1 text-xs text-fg-2 mt-1.5",
            // What doesn't fit on the line is left out rather than cut in half. The
            // height is fixed beside the rocket too, so the ground never moves.
            (oneLine || stage) && "h-5 overflow-hidden",
          )}
        >
          {showStatus && <Status launch={launch} />}
          <Webcast launch={launch} now={now} />
          {!narrow && window && <span className="text-fg-3 whitespace-nowrap">{window}</span>}
        </div>
      )}
    </div>
  );
}

function Row({ launch, site, now, narrow, roomy }) {
  const { when } = useWhen(launch, now);
  const { Icon, color, label } = STATUS[launch.status];
  const faint = !hasDate(launch);
  // A vague date already says that it isn't settled. An exact one doesn't.
  const showStatus = launch.status !== "undated" || !faint;

  if (narrow) {
    return (
      <LaunchLink launch={launch} className="block rounded-lg px-1.5 py-1.5">
        <div className="text-[13px] font-medium truncate">{launch.name}</div>
        <div className="text-[11px] text-fg-3 flex items-center gap-1.5">
          <span className="truncate">{joined(when.date, when.time)}</span>
          {showStatus && launch.status !== "go" && <StatusIcon launch={launch} />}
        </div>
      </LaunchLink>
    );
  }
  return (
    <LaunchLink
      launch={launch}
      className="grid grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg px-1.5 py-1.5"
    >
      <div className="min-w-0">
        <div className={cx("text-[13px] whitespace-nowrap", faint ? "text-fg-2" : "font-medium")}>{when.date}</div>
        {when.time && <div className="text-[11px] text-fg-3 whitespace-nowrap">{when.time}</div>}
      </div>
      <div className="min-w-0">
        <div className={cx("text-[13px] truncate", faint ? "text-fg-2" : "font-medium")}>{launch.name}</div>
        <div className="text-[11px] text-fg-3 truncate">{joined(launch.rocket, site ?? launch.provider)}</div>
      </div>
      {showStatus &&
        (roomy ? (
          <span className="flex items-center gap-1.5 text-[11px] text-fg-3">
            {label}
            <Icon size={13} style={{ color }} />
          </span>
        ) : (
          <StatusIcon launch={launch} />
        ))}
    </LaunchLink>
  );
}

function Compact({ launch, site, width, stale }) {
  const now = useLaunchClock(launch);
  const { when, detail } = useWhen(launch, now);
  const wide = width >= 340;
  const headline = (
    <Headline launch={launch} when={when} now={now} style={{ fontSize: "min(20px, 12cqw)" }} />
  );
  // Nothing to add when it's confirmed.
  const status = launch.status !== "go" && <StatusIcon launch={launch} />;
  return (
    <LaunchLink launch={launch} className="h-full flex items-center gap-3 rounded-[inherit] px-4">
      {wide && <Rocket size={22} className="shrink-0 text-fg-3" />}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium truncate">{launch.name}</span>
          <span className="text-[11px] text-fg-3 shrink-0 empty:hidden">
            <StaleBadge error={stale} />
          </span>
        </div>
        {wide ? (
          <div className="text-xs text-fg-3 truncate mt-0.5">{joined(launch.rocket, site)}</div>
        ) : (
          <div className="flex items-center gap-2 mt-1.5">
            {headline}
            {status}
            {width >= 280 && detail && <span className="text-xs text-fg-3 truncate ml-auto">{detail}</span>}
          </div>
        )}
      </div>
      {wide && (
        <div className="shrink-0 text-right">
          {headline}
          <div className="flex items-center justify-end gap-1.5 text-xs text-fg-3 mt-1">
            {status}
            {detail}
          </div>
        </div>
      )}
    </LaunchLink>
  );
}

// Why there's nothing to list, and what to do about it.
function Nothing({ data, scope, dated, metric, short }) {
  const say = (title, hint, extra) => (
    <EmptyState icon={short ? null : Rocket} title={title} hint={short ? null : hint} {...extra} />
  );
  if (scope.needsHome) {
    return say("Where are you?", "Set your location to find the launch sites near you.", {
      ...(short ? {} : { icon: MapPin }),
      action: <SetupButton tab="general">Set location</SetupButton>,
    });
  }
  if (dated && scope.sites.some((s) => s.planned)) {
    return say("No dates yet", "Launches are planned here, but none has a date.");
  }
  if (scope.range) {
    const closest = data.sites.find((s) => data.nearest.includes(s.id));
    return say(
      `No launches within ${metric ? scope.range.metric : scope.range.imperial}`,
      closest && `The nearest planned launch is from ${closest.name}, ${distanceLabel(closest.km, metric)} away.`,
    );
  }
  const [only, ...others] = scope.sites;
  return say("No launches planned", only && !others.length && `Nothing is listed for ${only.name} right now.`);
}

export function LaunchesWidget({ config }) {
  const [ref, { width, height }] = useElementSize();
  const { settings } = useDash();
  const { data, error } = useLaunches();
  const now = useNow(15000);
  const metric = settings.weather.units === "metric";
  // Less than the full layout needs, whatever the row height is set to.
  const short = height < 170;
  const dated = config.dates === "dated";

  let content = null;
  if (!data) {
    content = error && (
      <EmptyState
        icon={short ? null : CloudOff}
        title="Launch schedule unavailable"
        hint={short ? null : "Couldn't reach the launch service. Trying again shortly."}
      />
    );
  } else if (width > 0) {
    const scope = sitesFor(data, config.site);
    const launches = launchesFor(data.launches, scope.sites, now, { datedOnly: dated });
    const [next, ...later] = launches;
    const active = scope.sites.filter((s) => s.planned);
    const names = Object.fromEntries(scope.sites.map((s) => [s.id, s.name]));
    // When the header names the only site, the launches don't need to.
    const siteOf = (launch) => (active.length > 1 || scope.range ? names[launch.site] : null);
    const stale = error
      ? error === "fetch-failed"
        ? "Couldn't reach the launch service."
        : "Can't reach the dashboard server."
      : data.stale &&
        `Not updated since ${new Date(data.updatedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;

    if (!next) {
      content = <Nothing data={data} scope={scope} dated={dated} metric={metric} short={short} />;
    } else if (short) {
      content = <Compact launch={next} site={names[next.site]} width={width} stale={stale} />;
    } else {
      const wide = width >= 620;
      const narrow = width < 260;
      const showList = later.length > 0 && (wide || height >= 290);
      // In flight the rocket's trail runs down the right of the list below it.
      const trail = showList && !wide && !narrow && launchStage(next, now) !== null;
      const title = scope.range
        ? `Launches within ${metric ? scope.range.metric : scope.range.imperial}`
        : active.length > 2
          ? "Launches worldwide"
          : active.map((s) => s.name).join(" & ");

      content = (
        <div className={cx("h-full isolate flex flex-col", narrow ? "gap-2.5 p-3.5" : "gap-3 p-4")}>
          <WidgetHeader
            icon={next.status === "flying" ? FlyingRocket : Rocket}
            title={title}
            right={
              <>
                <StaleBadge error={stale} />
                {!narrow && active.length < 3 && !scope.range && distanceLabel(active[0].km, metric)}
              </>
            }
          />
          <div className={cx("flex-1 min-h-0 flex", wide ? "gap-5" : "flex-col gap-3")}>
            <div className={cx("relative min-w-0", !showList ? "flex-1" : wide && "w-[40%] max-w-[360px]")}>
              <Next
                launch={next}
                site={siteOf(next)}
                place={showList ? (wide ? "beside" : "above") : undefined}
                narrow={narrow}
                tight={height < 200}
                oneLine={height < 230}
              />
            </div>
            {showList && (
              <ul
                aria-label="Later launches"
                className={cx(
                  "flex-1 min-h-0 min-w-0 overflow-y-auto no-scrollbar fade-bottom pb-5",
                  wide ? "border-l border-line pl-3.5" : "-mx-1.5 border-t border-line pt-2",
                  trail && "pr-[34%]",
                )}
              >
                {later.map((l) => (
                  <li key={l.id}>
                    <Row
                      launch={l}
                      site={siteOf(l)}
                      now={now}
                      narrow={narrow || (trail && width < 420)}
                      roomy={width >= (wide ? 860 : 420) && !trail}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      );
    }
  }

  return (
    <div ref={ref} className={cx("h-full rounded-[inherit]", !data && !error && "animate-pulse")}>
      {content}
    </div>
  );
}
