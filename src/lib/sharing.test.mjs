import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mergeText, moveCaret, same } from "./merge.js";
import { adopt, join, receive, sending, share, sharedPart, start, unsaved } from "./sharing.js";
import { defaultState, hydrate, tile } from "./store.js";

const SERVICES = [{ id: "files", name: "Files", group: "private" }];
const NONE = { id: null, rev: 0, state: null };

const clone = (v) => JSON.parse(JSON.stringify(v));
const tileIds = (state, board = 0) => state.boards[board].tiles.map((t) => t.id);

function layout(name = "Mine", tiles = ["a", "b", "c"]) {
  const state = defaultState(SERVICES);
  state.settings.general.title = name;
  state.boards[0].tiles = tiles.map((id) => ({ ...tile("notes", 3, 2, { text: "" }), id }));
  return state;
}

// A device sharing `state`, and the server's copy of it.
function shared(state = layout(), rev = 1) {
  const doc = clone({ id: "one", rev, state: sharedPart(state) });
  return { doc, device: () => join({ state: defaultState(SERVICES) }, clone(doc), SERVICES) };
}

function edit(data, fn) {
  const state = clone(data.state);
  fn(state);
  return { ...data, state };
}

// What the server holds after `data` saves on top of `doc`.
const saved = (data, doc) => clone({ id: doc.id, rev: doc.rev + 1, state: sharedPart(data.state, data.sync.base) });

// Saves both devices, in order, and returns what each ends up showing.
function sync(first, second, doc) {
  const one = saved(first, doc);
  const merged = receive(second, one, SERVICES);
  const two = unsaved(merged) ? saved(merged, one) : one;
  const a = receive({ ...first, sync: { id: one.id, rev: one.rev, base: one.state } }, two, SERVICES);
  const b = receive(merged, two, SERVICES);
  assert.ok(same(sharedPart(a.state, two.state), two.state), "the first device matches the server");
  assert.ok(same(sharedPart(b.state, two.state), two.state), "the second device matches the server");
  return { state: a.state, first: a, second: b };
}

// ---- Merging ---------------------------------------------------------------

test("changes to different things are both kept", () => {
  const { doc, device } = shared();
  const a = edit(device(), (s) => (s.settings.general.title = "New title"));
  const b = edit(device(), (s) => ((s.settings.clock.hour12 = false), (s.boards[0].tiles[1].w = 6)));
  const { state } = sync(a, b, doc);
  assert.equal(state.settings.general.title, "New title");
  assert.equal(state.settings.clock.hour12, false);
  assert.equal(state.boards[0].tiles[1].w, 6);
});

test("tiles added on both devices are both kept", () => {
  const { doc, device } = shared();
  const add = (id) => (s) => s.boards[0].tiles.push({ ...tile("clock", 4, 2), id });
  const { state } = sync(edit(device(), add("x")), edit(device(), add("y")), doc);
  assert.deepEqual(new Set(tileIds(state)), new Set(["a", "b", "c", "x", "y"]));
  assert.equal(tileIds(state).length, 5);
});

test("a tile moved on one device and removed on the other", () => {
  const { doc, device } = shared();
  const a = edit(device(), (s) => s.boards[0].tiles.reverse());
  const b = edit(device(), (s) => s.boards[0].tiles.splice(1, 1));
  assert.deepEqual(tileIds(sync(a, b, doc).state), ["c", "a"]);
  assert.deepEqual(tileIds(sync(b, a, doc).state), ["c", "a"]);
});

test("changing a tile beats removing it", () => {
  const { doc, device } = shared();
  const a = edit(device(), (s) => (s.boards[0].tiles[1].config.text = "Buy milk"));
  const b = edit(device(), (s) => s.boards[0].tiles.splice(1, 1));
  for (const { state } of [sync(a, b, doc), sync(b, a, doc)]) {
    assert.equal(state.boards[0].tiles.find((t) => t.id === "b")?.config.text, "Buy milk");
  }
});

test("a removed tile stays removed when the other device changed something else", () => {
  const { doc, device } = shared();
  const a = edit(device(), (s) => s.boards[0].tiles.splice(0, 1));
  const b = edit(device(), (s) => (s.settings.layout.gap = 20));
  assert.deepEqual(tileIds(sync(a, b, doc).state), ["b", "c"]);
  assert.deepEqual(tileIds(sync(b, a, doc).state), ["b", "c"]);
});

test("the last device to save wins a real conflict", () => {
  const { doc, device } = shared();
  const a = edit(device(), (s) => (s.settings.general.title = "A"));
  const b = edit(device(), (s) => (s.settings.general.title = "B"));
  assert.equal(sync(a, b, doc).state.settings.general.title, "B");
});

test("removing different boards never leaves none", () => {
  const two = layout();
  two.boards.push({ id: "second", name: "Second", tiles: [] });
  const { doc, device } = shared(two);
  const a = edit(device(), (s) => s.boards.splice(0, 1));
  const b = edit(device(), (s) => s.boards.splice(1, 1));
  const { boards } = sync(a, b, doc).state;
  assert.equal(boards.length, 1);
  assert.ok(
    two.boards.some((x) => x.id === boards[0].id),
    "it's one of the two, not a new one",
  );
});

test("notes edited on both devices keep both texts", () => {
  assert.equal(mergeText("milk", "milk\neggs", "milk\nbread"), "milk\nbread\neggs");
  assert.equal(mergeText("1\n2\n3", "1!\n2\n3", "1\n2\n3!"), "1!\n2\n3!");
  assert.equal(mergeText("1\n2\n3", "1\n2\n3!", "2\n3"), "2\n3!");
  assert.equal(mergeText("milk", "milk, eggs", "milk, bread"), "milk, bread\nmilk, eggs");
  assert.equal(mergeText(undefined, "mine", "theirs"), "theirs\nmine");
  assert.equal(mergeText("same", "same", "theirs"), "theirs");
  assert.equal(mergeText("gone", "", "gone"), "");
});

test("the cursor stays with the text around it when another device's edit arrives", () => {
  const caret = (before, after, at) => {
    const i = moveCaret(before, after, at);
    return `${after.slice(0, i)}|${after.slice(i)}`;
  };
  assert.equal(caret("one two", "one two\nthree", 3), "one| two\nthree");
  assert.equal(caret("one two", "zero\none two", 3), "zero\none| two");
  assert.equal(caret("one two", "one", 7), "one|");
  assert.equal(caret("", "new", 0), "|new");
});

test("a new service is added once, even if two devices notice it together", () => {
  const { doc, device } = shared();
  const more = [...SERVICES, { id: "photos", name: "Photos", group: "private" }];
  const [a, b] = [device(), device()].map((d) => ({ ...d, state: hydrate(d.state, more) }));
  const { state } = sync(a, b, doc);
  assert.equal(state.boards[0].tiles.filter((t) => t.config.serviceId === "photos").length, 1);
  assert.equal(state.knownServices.filter((s) => s === "photos").length, 1);
});

test("random edits on two devices always end up the same, and nothing new is lost", () => {
  let seed = 7;
  const random = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
  let next = 0;
  const change = (added) => (s) => {
    for (let i = random(4); i >= 0; i--) {
      const board = s.boards[random(s.boards.length)];
      const at = random(board.tiles.length || 1);
      const what = random(7);
      if (what === 0) board.tiles.splice(at, 1);
      else if (what === 1 && board.tiles.length) board.tiles.unshift(...board.tiles.splice(at, 1));
      else if (what === 2 && board.tiles[at]) board.tiles[at].w = 1 + random(12);
      else if (what === 3) s.settings.layout.gap = random(30);
      else if (what === 4 && s.boards.length > 1) s.boards.splice(random(s.boards.length), 1);
      else if (what === 5) s.boards.push({ id: `board${next++}`, name: "New", tiles: [] });
      else board.tiles.splice(at, 0, { ...tile("clock", 2, 2), id: `tile${next++}` });
    }
    s.boards.forEach((b) => b.tiles.forEach((t) => t.id.startsWith("tile") && added.push(t.id)));
  };
  for (let i = 0; i < 3000; i++) {
    const start = layout("Mine", ["a", "b", "c", "d"]);
    start.boards.push({ id: "second", name: "Second", tiles: [{ ...tile("clock", 2, 2), id: "e" }] });
    const { doc, device } = shared(start);
    const added = [];
    const { state } = sync(edit(device(), change(added)), edit(device(), change(added)), doc);
    const ids = state.boards.flatMap((b) => b.tiles.map((t) => t.id));
    assert.equal(new Set(ids).size, ids.length, "no tile appears twice");
    assert.ok(
      added.every((id) => ids.includes(id)),
      "every added tile is still there",
    );
    assert.ok(state.boards.length > 0);
  }
});

// ---- One device ------------------------------------------------------------

test("a new device takes the shared layout without asking", () => {
  const { doc } = shared(layout("Kitchen"));
  const data = start(null, doc, SERVICES);
  assert.equal(data.state.settings.general.title, "Kitchen");
  assert.equal(unsaved(data), false);
});

test("a device with its own layout is asked first", () => {
  const { doc } = shared(layout("Kitchen"));
  const data = start(layout("Phone", ["p"]), doc, SERVICES);
  assert.equal(data.sync, null);
  assert.equal(data.found.id, "one");
  assert.equal(data.state.settings.general.title, "Phone");
  assert.equal(unsaved(data), false);

  const joined = join(data, data.found, SERVICES);
  assert.equal(joined.state.settings.general.title, "Kitchen");
  const replacing = share(data);
  assert.ok(unsaved(replacing));
  assert.equal(sharedPart(replacing.state, replacing.sync.base).settings.general.title, "Phone");
});

test("an existing layout isn't put on the server without asking", () => {
  const data = start(layout("Desk"), NONE, SERVICES);
  assert.equal(data.sync, null);
  assert.deepEqual(data.found, NONE);
  assert.ok(unsaved(share(data)));
});

test("the same layout, imported earlier, joins without asking", () => {
  const mine = layout("Desk");
  const { doc } = shared(mine);
  const copy = clone(mine);
  copy.boards[0].id = "other";
  assert.equal(start(copy, doc, SERVICES).sync.id, "one");
});

test("an untouched dashboard is only saved once something changes", () => {
  const data = start(null, NONE, SERVICES);
  assert.equal(unsaved(data), false);
  assert.ok(unsaved(edit(data, (s) => (s.settings.general.title = "Hi"))));
  const { doc } = shared(layout("Kitchen"));
  assert.equal(receive(data, doc, SERVICES).state.settings.general.title, "Kitchen");
});

test("a layout chosen elsewhere in the meantime asks again", () => {
  const { doc } = shared(layout("Kitchen"));
  const newer = { ...clone(doc), rev: 2 };
  newer.state.settings.general.title = "Hall";
  const data = receive(share(start(layout("Phone"), doc, SERVICES)), newer, SERVICES);
  assert.equal(data.sync, null);
  assert.equal(data.found.rev, 2);
  assert.equal(data.state.settings.general.title, "Phone");
});

test("changes made while the server was away survive a reload and another device's save", () => {
  const { doc, device } = shared();
  const offline = edit(device(), (s) => (s.boards[0].tiles[0].config.text = "Written offline"));
  const stored = clone({ ...offline.state, sync: offline.sync });
  const newer = clone({ ...doc, rev: 5 });
  newer.state.settings.general.title = "Changed elsewhere";
  const data = start(stored, newer, SERVICES);
  assert.equal(data.state.boards[0].tiles[0].config.text, "Written offline");
  assert.equal(data.state.settings.general.title, "Changed elsewhere");
  assert.ok(unsaved(data));
});

test("an old copy of the page doesn't undo newer changes", () => {
  const { doc } = shared(layout("Old"), 3);
  const newer = join({ state: defaultState(SERVICES) }, { ...shared(layout("New")).doc, rev: 4 }, SERVICES);
  const data = start({ ...newer.state, sync: newer.sync }, doc, SERVICES);
  assert.equal(data.state.settings.general.title, "New");
  assert.equal(data.sync.rev, 4);
});

test("losing the server's file asks instead of guessing", () => {
  const { device } = shared();
  const data = receive(device(), NONE, SERVICES);
  assert.equal(data.sync, null);
  assert.deepEqual(data.found, NONE);
});

test("an unreadable server file changes nothing here", () => {
  const { device } = shared(layout("Kitchen"));
  const d = edit(device(), (s) => (s.settings.clock.hour12 = false));
  const data = start(clone({ ...d.state, sync: d.sync }), null, SERVICES);
  assert.equal(data.state.settings.general.title, "Kitchen");
  assert.ok(unsaved(data));
});

test("the open board, the player and the schedule switch stay on each device", () => {
  const two = layout();
  two.boards.push({ id: "second", name: "Second", tiles: [] });
  const { doc, device } = shared(two);
  const mine = edit(device(), (s) => {
    s.activeBoard = "second";
    s.settings.sounds.tracks = [{ id: "Rain.m4a", volume: 40 }];
    s.settings.sounds.schedulesHere = true;
  });
  assert.equal(unsaved(mine), false);
  const newer = clone({ ...doc, rev: 2 });
  newer.state.settings.general.title = "Changed";
  const { state } = receive(mine, newer, SERVICES);
  assert.equal(state.settings.general.title, "Changed");
  assert.equal(state.activeBoard, "second");
  assert.equal(state.settings.sounds.tracks[0].id, "Rain.m4a");
  assert.equal(state.settings.sounds.schedulesHere, true);

  newer.rev = 3;
  newer.state.boards.pop();
  assert.equal(receive(mine, newer, SERVICES).state.activeBoard, two.boards[0].id);
});

test("schedules start off on a joining device, unless it already played some", () => {
  const speakers = layout("Speakers");
  speakers.settings.sounds.tracks = [{ id: "Rain.m4a", volume: 40 }];
  speakers.settings.sounds.schedules = [{ id: "s", enabled: true, time: "07:00", days: [1], tracks: [] }];
  const { doc } = shared(speakers);
  assert.equal("schedulesHere" in doc.state.settings.sounds, false);

  const phone = start(null, doc, SERVICES);
  assert.equal(phone.state.settings.sounds.schedulesHere, false);
  assert.equal(phone.state.settings.sounds.schedules.length, 1);
  assert.equal(phone.state.settings.sounds.tracks[0].id, "Rain.m4a");

  const kiosk = layout("Kiosk");
  kiosk.settings.sounds.schedules = clone(speakers.settings.sounds.schedules);
  assert.equal(join({ state: kiosk }, doc, SERVICES).state.settings.sounds.schedulesHere, true);

  const waiting = start(null, NONE, SERVICES);
  assert.equal(receive(waiting, doc, SERVICES).state.settings.sounds.schedulesHere, false);
});

// A page that sent a save, never heard back, and left only its local copy behind.
function unanswered(data, doc, name = "page.1") {
  const { data: waiting, state, save } = sending(data, name);
  const taken = clone({ id: doc.id ?? "one", rev: doc.rev + 1, state, saves: [save] });
  return { taken, stored: clone({ ...waiting.state, sync: waiting.sync }) };
}

test("a save that worked but got no answer isn't repeated over newer changes", () => {
  const { doc, device } = shared();
  const b = edit(device(), (s) => {
    s.settings.appearance.theme = "light";
    s.boards[0].tiles[0].config.text = "milk";
    s.boards[0].tiles.push({ ...tile("clock", 4, 2), id: "x" });
  });
  const { taken, stored } = unanswered(b, doc);
  const a = edit(receive(device(), taken, SERVICES), (s) => {
    s.settings.appearance.theme = "auto";
    s.boards[0].tiles[0].config.text = "milk\neggs";
    s.boards[0].tiles.pop();
  });
  const newest = { ...saved(a, taken), saves: taken.saves };
  const back = start(stored, newest, SERVICES);
  assert.equal(unsaved(back), false);
  assert.equal(back.state.settings.appearance.theme, "auto");
  assert.equal(back.state.boards[0].tiles[0].config.text, "milk\neggs");
  assert.deepEqual(tileIds(back.state), ["a", "b", "c"]);

  // The same, with more typed after the save that got through.
  const more = clone(stored);
  more.boards[0].tiles[1].config.text = "later";
  const merged = start(more, newest, SERVICES);
  assert.ok(unsaved(merged));
  assert.equal(merged.state.settings.appearance.theme, "auto");
  assert.equal(merged.state.boards[0].tiles[1].config.text, "later");
});

test("sharing a layout works even if the answer never arrives", () => {
  const { taken, stored } = unanswered(share(start(layout("Desk"), NONE, SERVICES)), NONE);
  const back = start(stored, { ...taken, rev: 9 }, SERVICES);
  assert.equal(back.sync?.id, "one");
  assert.equal(back.state.settings.sounds.schedulesHere, true);
  assert.equal(unsaved(back), false);
});

test("retrying the same save reuses its name, and only a few are remembered", () => {
  const { device } = shared();
  let data = edit(device(), (s) => (s.settings.general.title = "0"));
  data = sending(data, "p.1").data;
  assert.equal(sending(data, "p.2").save, "p.1");
  for (let i = 2; i < 40; i++)
    data = sending(
      edit(data, (s) => (s.settings.general.title = `${i}`)),
      `p.${i}`,
    ).data;
  assert.equal(data.sync.sent.length, 5);
  assert.equal(data.sync.sent.at(-1).save, "p.39");
});

test("a page that wakes up later sees that a newer page already saved its change", () => {
  const { doc, device } = shared();
  const type = (text) => (s) => (s.boards[0].tiles[0].config.text = text);
  // The first page's save is refused, because another device had just saved.
  const asleep = sending(edit(device(), type("milk")), "first.1").data;
  const other = saved(
    edit(device(), (s) => (s.settings.clock.hour12 = false)),
    doc,
  );
  // A second page starts from the copy it left behind, saves it, and moves on.
  let page = start(clone({ ...asleep.state, sync: asleep.sync }), other, SERVICES);
  const { also, state } = sending(page, "second.1");
  assert.deepEqual(also, ["first.1"]);
  const first = clone({ id: "one", rev: other.rev + 1, state, saves: [...also, "second.1"] });
  page = edit(receive(page, first, SERVICES), type("milk, eggs"));
  const newest = { ...saved(page, first), saves: first.saves };
  const awake = receive(asleep, newest, SERVICES);
  assert.equal(awake.state.boards[0].tiles[0].config.text, "milk, eggs");
  assert.equal(unsaved(awake), false);
});

test("an open tab picks up what a closed one left behind", () => {
  const { device } = shared();
  const closed = edit(device(), (s) => {
    s.boards[0].tiles[0].config.text = "milk";
    s.settings.sounds.schedulesHere = true;
  });
  const open = edit(device(), (s) => (s.settings.general.title = "Open"));
  const data = adopt(open, closed, SERVICES);
  assert.equal(data.state.boards[0].tiles[0].config.text, "milk");
  assert.equal(data.state.settings.general.title, "Open");
  assert.equal(data.state.settings.sounds.schedulesHere, false);

  // If the server did take it, and it has changed since, it isn't applied again.
  const sent = sending(closed, "closed.1").data;
  const later = edit(device(), (s) => (s.boards[0].tiles[0].config.text = "milk, eggs"));
  const base = sharedPart(later.state, later.sync.base);
  const seen = { ...later, sync: { ...later.sync, base, saves: ["closed.1"] } };
  const same = adopt(seen, sent, SERVICES);
  assert.equal(same.state.boards[0].tiles[0].config.text, "milk, eggs");
  assert.equal(unsaved(same), false);
});

test("a device that was away doesn't bring back or shrink a new service's tile", () => {
  const { doc, device } = shared();
  const more = [...SERVICES, { id: "photos", name: "Photos", group: "private" }];
  const away = device();
  const stored = clone({ ...away.state, sync: away.sync });
  const added = { ...device(), state: hydrate(device().state, more) };
  const isPhotos = (t) => t.config.serviceId === "photos";
  const removed = edit(added, (s) => (s.boards[0].tiles = s.boards[0].tiles.filter((t) => !isPhotos(t))));
  assert.equal(start(stored, saved(removed, doc), more).state.boards[0].tiles.some(isPhotos), false);
  const wider = edit(added, (s) => (s.boards[0].tiles.find(isPhotos).w = 6));
  assert.equal(start(stored, saved(wider, doc), more).state.boards[0].tiles.find(isPhotos).w, 6);
  assert.ok(start(stored, doc, more).state.boards[0].tiles.some(isPhotos), "it's still added if nobody has yet");
});

test("an untouched dashboard stays untouched when a service is added", () => {
  const first = start(null, NONE, SERVICES);
  first.state.settings.sounds.tracks = [{ id: "Rain.m4a", volume: 40 }];
  const stored = clone({ ...first.state, sync: first.sync });
  const more = [...SERVICES, { id: "photos", name: "Photos", group: "private" }];
  const later = start(stored, NONE, more);
  assert.equal(unsaved(later), false);
  assert.equal(later.state.settings.sounds.tracks.length, 1);
  const { doc } = shared(layout("Desk"));
  assert.equal(start(stored, doc, more).state.boards.length, 1);
});

test("joining keeps the sounds already in the player", () => {
  const desk = layout("Desk");
  desk.settings.sounds.tracks = [{ id: "Rain.m4a", volume: 40 }];
  const { doc } = shared(desk);
  const bedroom = clone(desk);
  bedroom.settings.sounds.tracks = [{ id: "Waves.m4a", volume: 10 }];
  const data = start(bedroom, doc, SERVICES);
  assert.equal(data.sync.id, "one");
  assert.equal(data.state.settings.sounds.tracks[0].id, "Waves.m4a");
  bedroom.settings.general.title = "Bedroom";
  const asked = start(bedroom, doc, SERVICES);
  assert.equal(join(asked, asked.found, SERVICES).state.settings.sounds.tracks[0].id, "Waves.m4a");
});

// ---- The server's file -----------------------------------------------------

test("the server saves one version at a time and never overwrites a newer one", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "home-dash-"));
  process.env.DASHBOARD_DIR = dir;
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { readImage, readLayout, saveImage, saveLayout } = await import("./sharedLayout.js");
  const file = path.join(dir, "layout.json");
  const state = sharedPart(layout());
  let count = 0;
  const save = (doc, page = "p") => saveLayout({ state, save: `${page}.${++count}`, ...doc });

  assert.deepEqual(await readLayout(), NONE);
  const first = await Promise.all([1, 2, 3].map(() => save({ id: null, rev: 0 })));
  assert.equal(first.filter((r) => r.saved).length, 1);
  assert.equal(first.filter((r) => r.newer?.rev > 0).length, 2);

  const { id, rev } = await readLayout();
  const second = await Promise.all(["p", "q", "r"].map((page) => save({ id, rev }, page)));
  assert.equal(second.filter((r) => r.saved?.rev > rev).length, 1);
  let latest = await readLayout();
  assert.ok((await save({ id: "someone-else", rev: latest.rev })).newer);

  // Each page's last save is listed once.
  const before = fs.readFileSync(file);
  for (const page of ["q", "q", "s"]) latest = (await save({ id, rev: latest.rev }, page)).saved;
  assert.deepEqual((await readLayout()).saves, [`p.4`, `q.${count - 1}`, `s.${count}`]);

  latest = (await save({ id, rev: latest.rev, also: ["q.900", "z.1"] }, "s")).saved;
  assert.deepEqual((await readLayout()).saves, ["p.4", "q.900", "z.1", `s.${count}`]);

  // After an old file is restored, a number already used never comes back.
  const known = latest.rev;
  fs.writeFileSync(file, before);
  latest = (await save({ id, rev: (await readLayout()).rev })).saved;
  assert.ok(latest.rev > known);

  // Images: only JPEG, only by id, and unused ones go after a month.
  assert.equal(await saveImage(Buffer.from("<svg onload=alert(1)>")), null);
  const [used, unused, recent] = await Promise.all([1, 2, 3].map((n) => saveImage(Buffer.from([0xff, 0xd8, 0xff, n]))));
  assert.equal(await saveImage(Buffer.from([0xff, 0xd8, 0xff, 1])), used);
  const outside = path.join(path.dirname(dir), `${path.basename(dir)}-outside`);
  fs.writeFileSync(`${outside}.jpg`, "private");
  t.after(() => fs.rmSync(`${outside}.jpg`));
  assert.equal(await readImage(`../${path.basename(outside)}`), null);
  const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  const age = (image) => fs.utimesSync(path.join(dir, `${image}.jpg`), old, old);
  [used, unused].forEach(age);
  const withImage = clone(state);
  withImage.settings.appearance.background.image = used;
  latest = (await save({ id, rev: latest.rev, state: withImage })).saved;
  assert.ok(await readImage(used));
  assert.ok(await readImage(recent));
  assert.equal(await readImage(unused), null);
  age(used);
  await save({ id, rev: latest.rev });
  assert.ok(await readImage(used), "the month starts when it's no longer used");

  // A damaged file is set aside, not overwritten.
  fs.writeFileSync(file, "{ half a fi");
  await assert.rejects(readLayout());
  assert.deepEqual(await readLayout(), NONE);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith("layout.json.unreadable-")));
  fs.writeFileSync(file, '{"id":"x","rev":1,"state":{}}');
  await assert.rejects(save({ id: "x", rev: 1 }), /isn't a layout/);
  assert.equal(fs.readFileSync(file, "utf8"), '{"id":"x","rev":1,"state":{}}');
});
