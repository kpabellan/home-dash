// How one device keeps up with the layout every device shares. Pure functions
// over what the device knows:
//
//   state  the layout on screen, including the few things that stay its own
//   sync   { id, rev, base }: the last save it shares, or null if it doesn't yet.
//          A null base means "replace whatever is there". Also `sent`, saves that
//          got no answer, as { save, state }; `also`, the names of earlier ones
//          whose changes are part of `state`; and `saves`, from the server.
//   found  while not sharing, the server's copy (its id is null if there's none)
//
// `doc` is the server's copy: { id, rev, state, saves }, where `saves` names the
// last save it took from each page.

import { merge, same } from "./merge.js";
import { defaultState, hydrate } from "./store.js";

const KEEP_SENT = 5;
const KEEP_ALSO = 10;

// Everything except what belongs to one device: the open board, whether it
// plays schedules, and the sounds in its player. A new device starts with the
// sounds that were set up when the layout was first shared.
export function sharedPart({ activeBoard, ...state }, base) {
  const { schedulesHere, ...sounds } = state.settings.sounds;
  if (base) sounds.tracks = base.settings.sounds?.tracks ?? [];
  return { ...state, settings: { ...state.settings, sounds } };
}

// Whether this device has changes the server hasn't saved.
export function unsaved({ state, sync }) {
  return Boolean(sync) && !(sync.base && same(sharedPart(state, sync.base), sync.base));
}

const playsSchedules = ({ sounds }) => sounds.schedulesHere && sounds.schedules.some((s) => s.enabled);

function withShared(state, shared, services, own) {
  const next = hydrate({ ...shared, activeBoard: state.activeBoard }, services);
  return { ...next, settings: { ...next.settings, sounds: { ...next.settings.sounds, ...own } } };
}

// Switches this device to the shared layout. Schedules stay off unless it was
// already playing some, so a phone doesn't start up along with the speakers.
// Sounds already in its player stay there.
export function join({ state }, doc, services) {
  const { tracks } = state.settings.sounds;
  const own = { schedulesHere: Boolean(playsSchedules(state.settings)), ...(tracks.length > 0 && { tracks }) };
  return {
    state: withShared(state, doc.state, services, own),
    sync: { id: doc.id, rev: doc.rev, base: doc.state, saves: doc.saves },
  };
}

// Makes this device's layout the shared one, replacing `found`.
export function share({ state, found }) {
  return { state, sync: { id: found.id, rev: found.rev, base: null } };
}

// Compares layouts by what's on screen, because ids are random.
function looks({ settings, boards }) {
  const { tracks, schedulesHere, ...sounds } = settings.sounds;
  return [
    { ...settings, sounds },
    boards.map((b) => [b.name, b.tiles.map(({ type, w, h, config }) => [type, w, h, config])]),
  ];
}

// For a device that isn't sharing yet. With nothing of its own to lose it just
// joins in; otherwise `found` is set, and the person decides.
function settle(state, doc, services) {
  const untouched = same(looks(state), looks(defaultState(services)));
  if (!doc.id) {
    if (!untouched) return { state, sync: null, found: doc };
    return { state, sync: { id: null, rev: 0, base: sharedPart(state) } };
  }
  const equal = untouched || same(looks(state), looks(hydrate(doc.state, services)));
  if (!equal) return { state, sync: null, found: doc };
  return join({ state }, doc, services);
}

// Notes a save that's about to be sent, so that this device recognises it later
// even if the answer never arrives. Trying the same state again reuses its name.
// `also` names other saves whose changes are part of this one.
export function sending(data, name) {
  const state = sharedPart(data.state, data.sync.base);
  let sent = data.sync.sent ?? [];
  const last = sent.at(-1);
  const save = last && same(last.state, state) ? last.save : name;
  const also = [...(data.sync.also ?? []), ...sent.map((s) => s.save)].filter((s) => s !== save);
  if (save === last?.save) return { data, state, save, also };
  sent = [...sent, { save, state }].slice(-KEEP_SENT);
  return { data: { ...data, sync: { ...data.sync, sent } }, state, save, also };
}

function combine(base, mine, theirs) {
  const merged = merge(base, mine, theirs);
  return merged.boards.length ? merged : { ...merged, boards: theirs.boards };
}

// Takes in the server's copy, keeping any changes made here since the last save.
export function receive(data, doc, services) {
  const { state, sync } = data;
  if (!sync) return settle(state, doc, services);
  if (doc.id === sync.id && doc.rev === sync.rev) return data;
  // If the server took a save from here, that's what later changes build on.
  const sent = sync.sent ?? [];
  const taken = sent.findLastIndex((s) => doc.saves?.includes(s.save));
  const base = sent[taken]?.state ?? sync.base;
  // A different layout, or a different one to replace: that needs a new decision.
  const unrelated = !doc.id || !base || (sync.id && sync.id !== doc.id);
  if (unrelated) return settle(state, doc, services);

  const merged = combine(base, sharedPart(state, base), doc.state);
  const { tracks, schedulesHere } = state.settings.sounds;
  // The first layout this device gets from the others works like joining.
  const known = sync.id || taken >= 0;
  const own = { tracks, schedulesHere: known ? schedulesHere : Boolean(playsSchedules(state.settings)) };
  const also = [...(taken < 0 ? (sync.also ?? []) : []), ...sent.slice(taken + 1).map((s) => s.save)];
  return {
    state: withShared(state, merged, services, own),
    sync: { id: doc.id, rev: doc.rev, base: doc.state, saves: doc.saves, also: also.slice(-KEEP_ALSO) },
  };
}

// Picks up changes that a closed tab of this browser never got to the server.
// Where both changed the same thing, this tab wins.
export function adopt(data, left, services) {
  const { state, sync } = data;
  if (!sync?.base || !left.sync.base || left.sync.id !== sync.id) return { ...data };
  const sent = left.sync.sent ?? [];
  const taken = sent.findLastIndex((s) => sync.saves?.includes(s.save));
  const base = sent[taken]?.state ?? left.sync.base;
  const merged = combine(base, sharedPart(state, sync.base), sharedPart(left.state, base));
  const { tracks, schedulesHere } = state.settings.sounds;
  const also = [...(sync.also ?? []), ...(left.sync.also ?? []), ...sent.slice(taken + 1).map((s) => s.save)];
  return {
    ...data,
    state: withShared(state, merged, services, { tracks, schedulesHere }),
    sync: { ...sync, also: also.slice(-KEEP_ALSO) },
  };
}

// `raw` is what this browser saved last time, `doc` what came with the page. A
// page can be older than the browser's own copy, so an earlier save is ignored.
export function start(raw, doc, services) {
  const sync = raw?.sync ?? null;
  // Tiles for new services are added after catching up with the other devices,
  // which may already have added, moved or removed them.
  const state = hydrate(raw, sync ? [] : services);
  if (!raw && !doc) return { state, sync: { id: null, rev: 0, base: sharedPart(state) } };
  const old = sync && doc && sync.id === doc.id && doc.rev < sync.rev;
  const next = doc && !old ? receive({ state, sync }, doc, services) : { state, sync };
  const untouched = next.sync && !next.sync.id && !unsaved(next);
  next.state = hydrate(next.state, services);
  // An untouched dashboard is still untouched after gaining a service.
  return untouched ? { ...next, sync: { ...next.sync, base: sharedPart(next.state) } } : next;
}
