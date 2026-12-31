"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { uid } from "./format";
import { adopt, join, receive, sending, share, start, unsaved } from "./sharing";
import { clearUpload, loadLocal, loadUpload, otherTabsCopy, saveLocal } from "./store";

// Plain polling, because browsers allow only a few open streams per site and
// service health already uses one in every tab.
const POLL_MS = 5000;
const SAVE_MS = 500;
const TIMEOUT_MS = 15000;
// Browsers only let a request finish after its page closes if it's this small,
// in bytes, and refuse larger ones that ask for it.
const MAX_KEEPALIVE = 60000;

async function send(url, options) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: "no-store", ...options, signal: ctrl.signal });
    const body = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok && res.status !== 409) {
      throw new Error(body?.error ?? `The dashboard server had a problem (HTTP ${res.status}).`);
    }
    return { status: res.status, body };
  } catch (e) {
    const unreachable = e.name === "AbortError" || e instanceof TypeError;
    throw unreachable ? new Error("The dashboard server can't be reached.") : e;
  } finally {
    clearTimeout(timer);
  }
}

// Another tab's copy, if it has changes the server didn't have yet.
function otherTabsChanges() {
  const other = otherTabsCopy();
  return other?.sync && other.state.settings?.sounds && unsaved(other) ? other : null;
}

// Changes from another tab aren't overwritten: that tab may be closed, and this
// one picks them up soon. With the server away, this tab's own changes matter more.
function keepLocal(data, away) {
  if (otherTabsChanges() && !(away && unsaved(data))) return;
  saveLocal(data);
}

export const imageUrl = (id) => `/api/dashboard/background/${id}`;

// False only if the server says it doesn't have the image.
export async function hasImage(id) {
  const res = await fetch(imageUrl(id), { method: "HEAD" }).catch(() => null);
  return res?.status !== 404;
}

export async function uploadImage(blob) {
  const { body } = await send("/api/dashboard/background", { method: "POST", body: blob });
  return body.id;
}

// The dashboard's state, kept the same on every device. Changes show here at
// once and are saved to the server shortly after; other devices' changes are
// picked up every few seconds. `shared` is the server's copy when the page loaded.
export function useSharedLayout(services, shared) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const latest = useRef(null);
  latest.current = data;
  const busy = useRef(false);
  const again = useRef(false);
  const page = useRef({ id: uid(), saves: 0 });
  // Whether the last save may have got through without an answer. Then the next
  // request asks what the server has before anything else is sent.
  const unsure = useRef(true);
  const away = useRef(false);
  const left = useRef({ text: null, times: 0 });

  useEffect(() => {
    setData(start(loadLocal(), shared, services));
  }, [services, shared]);

  // One request at a time, except that a closing page can't wait for its turn.
  const exchange = useCallback(
    async (closing = false) => {
      const now = latest.current;
      if (!now) return;
      if (busy.current && !closing) {
        again.current = true;
        return;
      }
      busy.current = true;
      const save = unsaved(now) && (closing || !unsure.current);
      const saving = save ? sending(now, `${page.current.id}.${++page.current.saves}`) : null;
      const { id, rev } = now.sync ?? now.found ?? {};
      try {
        let answer;
        if (saving) {
          if (saving.data !== now) {
            const { sent } = saving.data.sync;
            setData((d) => (d.sync ? { ...d, sync: { ...d.sync, sent } } : d));
            keepLocal(saving.data, away.current);
          }
          const { state, save, also } = saving;
          const body = JSON.stringify({ id, rev, state, save, also });
          answer = await send("/api/dashboard", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: new Blob([body]).size < MAX_KEEPALIVE,
          });
        } else {
          answer = await send(rev == null ? "/api/dashboard" : `/api/dashboard?id=${id ?? ""}&rev=${rev}`);
        }
        const { status, body } = answer;
        if (saving && status === 200) {
          setData((d) =>
            d.sync ? { ...d, sync: { id: body.id, rev: body.rev, base: saving.state, saves: d.sync.saves } } : d,
          );
        } else if (body) {
          setData((d) => receive(d, body, services));
        }
        away.current = false;
        if (saving || !unsaved(now)) setError(null);
        else again.current = true;
        unsure.current = false;
      } catch (e) {
        if (saving) unsure.current = true;
        away.current = true;
        setError(e.message);
      } finally {
        busy.current = false;
        if (again.current) {
          again.current = false;
          setTimeout(exchange, SAVE_MS);
        }
      }
    },
    [services],
  );

  // Save here first, then on the server.
  useEffect(() => {
    if (!data) return;
    const local = setTimeout(() => keepLocal(data, away.current), 250);
    const server = unsaved(data) && setTimeout(exchange, SAVE_MS);
    return () => {
      clearTimeout(local);
      clearTimeout(server);
    };
  }, [data, exchange]);

  const ready = Boolean(data);
  useEffect(() => {
    if (!ready) return;
    exchange();
    // A device that plays schedules has to hear about changes to them even with
    // the dashboard in a background tab.
    const listening = () => !document.hidden || latest.current.state.settings.sounds.schedulesHere;
    const timer = setInterval(() => {
      if (!listening()) return;
      // An open tab saves within seconds, so changes that stay put were left
      // behind by one that closed.
      const other = away.current ? null : otherTabsChanges();
      const times = other && other.text === left.current.text ? left.current.times + 1 : 0;
      left.current = { text: other?.text, times };
      if (times >= 2) {
        other.take();
        setData((d) => adopt(d, other, services));
      }
      exchange();
    }, POLL_MS);
    // Leaving the page may be the last chance to save.
    const onVisibility = () => {
      if (!document.hidden) return exchange();
      keepLocal(latest.current, away.current);
      if (unsaved(latest.current)) exchange(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ready, exchange, services]);

  const setState = useCallback((next) => {
    setData((d) => {
      const state = typeof next === "function" ? next(d.state) : next;
      return state === d.state ? d : { ...d, state };
    });
  }, []);

  // An image that's only in this browser goes to the server first. `found` is
  // from before that, so a layout shared in the meantime isn't replaced unseen.
  const shareLayout = useCallback(async () => {
    const { state, found } = latest.current;
    const { background } = state.settings.appearance;
    const local = background.image ? null : loadUpload();
    const image = local ? await uploadImage(await (await fetch(local)).blob()) : background.image;
    clearUpload();
    setData((d) => {
      if (d.sync || !found) return d;
      const { settings } = d.state;
      const appearance = { ...settings.appearance, background: { ...settings.appearance.background, image } };
      return share({ found, state: { ...d.state, settings: { ...settings, appearance } } });
    });
  }, []);

  const joinLayout = useCallback(() => {
    setData((d) => (d.found?.id ? join(d, d.found, services) : d));
  }, [services]);

  // "shared", or "sharing" until the server has taken this device's layout.
  // Otherwise what it could do: "offer" its layout to the others, "choose"
  // between two, or "unknown" until the server answers.
  let status = "unknown";
  if (data?.sync) status = data.sync.base ? "shared" : "sharing";
  else if (data?.found) status = data.found.id ? "choose" : "offer";

  return {
    state: data?.state ?? null,
    setState,
    sharing: { status, error, unsaved: Boolean(data) && unsaved(data), share: shareLayout, join: joinLayout },
  };
}
