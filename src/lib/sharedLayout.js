import fs from "fs";
import path from "path";
import { createHash, randomUUID } from "crypto";
import { readJsonFile, writeJsonFile } from "./jsonFile.js";

// The layout every device shares, and the background images it uses.
// DASHBOARD_DIR overrides where they live; mount it as a volume in Docker.
const dir = () => path.resolve(process.env.DASHBOARD_DIR || path.join(process.cwd(), "data", "dashboard"));
const layoutFile = () => path.join(dir(), "layout.json");

const NONE = { id: null, rev: 0, state: null };

// Pages remembered by their last save; one that's been away longer than this
// many others have saved is treated like any device that's behind.
const KEEP_SAVES = 300;
const pageOf = (save) => save.split(".")[0];

// Images nobody has used for this long are deleted. A device may be showing
// one it hasn't shared yet, so they aren't deleted right away.
const KEEP_UNUSED_MS = 30 * 24 * 60 * 60 * 1000;

export const isLayout = (state) =>
  Boolean(state?.settings) &&
  typeof state.settings === "object" &&
  Array.isArray(state.boards) &&
  state.boards.length > 0 &&
  state.boards.every((b) => b && Array.isArray(b.tiles));

// { id, rev, state, saves }. `rev` goes up with every save; `id` changes only if
// the file is lost and a new layout is shared. `saves` names the last save taken
// from each page, as "page.number".
export async function readLayout() {
  const doc = await readJsonFile(layoutFile());
  if (!doc) return NONE;
  if (!doc.id || !Number.isInteger(doc.rev) || !isLayout(doc.state)) throw new Error("layout.json isn't a layout");
  return { id: doc.id, rev: doc.rev, state: doc.state, saves: doc.saves ?? [] };
}

// Saves only if `id` and `rev` still name the current version. Otherwise
// another device saved first, and its layout comes back as `newer`.
async function store({ id, rev, state, save, also = [] }) {
  const current = await readLayout();
  if (current.id !== id || current.rev !== rev) return { newer: current };
  // Based on the clock, so restoring an old file can't bring back a number that
  // some device already knows as something else.
  const saved = { id: id ?? randomUUID(), rev: Math.max(rev + 1, Date.now()) };
  const saves = new Map((current.saves ?? []).map((s) => [pageOf(s), s]));
  for (const s of [...also, save]) {
    saves.delete(pageOf(s));
    saves.set(pageOf(s), s);
  }
  await writeJsonFile(layoutFile(), {
    ...saved,
    savedAt: new Date().toISOString(),
    saves: [...saves.values()].slice(-KEEP_SAVES),
    state,
  });
  await tidyImages(imageOf(current.state), imageOf(state)).catch(() => {});
  return { saved };
}

// One save at a time. The queue is global because the server loads this module
// more than once.
export function saveLayout(doc) {
  const result = (globalThis.__homeDashLayoutQueue ?? Promise.resolve()).then(() => store(doc));
  globalThis.__homeDashLayoutQueue = result.catch(() => {});
  return result;
}

const IMAGE = /^[\da-f]{32}$/;
const imageFile = (id) => path.join(dir(), `${id}.jpg`);
const imageOf = (state) => state?.settings.appearance?.background?.image;

// The browser always sends JPEG. The name comes from the contents, so the same
// image is stored once and a changed one never shows an old cached copy.
export async function saveImage(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  const id = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  await fs.promises.mkdir(dir(), { recursive: true });
  const tmp = path.join(dir(), `.${randomUUID()}.tmp`);
  try {
    await fs.promises.writeFile(tmp, bytes, { flag: "wx", mode: 0o600 });
    await fs.promises.rename(tmp, imageFile(id));
  } catch (e) {
    await fs.promises.rm(tmp, { force: true });
    throw e;
  }
  return id;
}

export async function readImage(id) {
  if (!IMAGE.test(id)) return null;
  try {
    return await fs.promises.readFile(imageFile(id));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

// A file's date is when it was uploaded or last in use.
async function tidyImages(before, used) {
  if (before !== used && IMAGE.test(before)) {
    const now = new Date();
    await fs.promises.utimes(imageFile(before), now, now).catch(() => {});
  }
  for (const name of await fs.promises.readdir(dir())) {
    const id = path.basename(name, ".jpg");
    if (!name.endsWith(".jpg") || !IMAGE.test(id) || id === used) continue;
    const { mtimeMs } = await fs.promises.stat(imageFile(id));
    if (Date.now() - mtimeMs > KEEP_UNUSED_MS) await fs.promises.rm(imageFile(id), { force: true });
  }
}
