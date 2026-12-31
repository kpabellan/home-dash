// Combines changes made on two devices at once. Pure functions: `base` is the
// version both started from, `mine` and `theirs` are what each has now.

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isList = (v) => Array.isArray(v) && v.every((x) => isObject(x) && x.id != null);

// Deep equality for JSON values. A missing key and an undefined one are equal.
export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  return Object.keys({ ...a, ...b }).every((k) => same(a[k], b[k]));
}

// Changes to different things are both kept. If both devices changed the same
// thing, `mine` wins, except in notes, where neither side's text is dropped.
export function merge(base, mine, theirs, key) {
  if (same(theirs, base) || same(mine, theirs)) return mine;
  if (same(mine, base)) return theirs;
  if (key === "text" && typeof mine === "string" && typeof theirs === "string") return mergeText(base, mine, theirs);
  if (key === "knownServices") return [...new Set([...theirs, ...mine])];
  if (isList(mine) && isList(theirs)) return mergeLists(isList(base) ? base : [], mine, theirs);
  if (!isObject(mine) || !isObject(theirs)) return mine;
  const out = {};
  for (const k of Object.keys({ ...theirs, ...mine })) {
    const value = merge(base?.[k], mine[k], theirs[k], k);
    if (value !== undefined) out[k] = value;
  }
  return out;
}

const byId = (list) => new Map(list.map((x) => [x.id, x]));

function mergeLists(base, mine, theirs) {
  const [b, m, t] = [base, mine, theirs].map(byId);
  const kept = new Map();
  for (const id of new Set([...m.keys(), ...t.keys()])) {
    const item = m.get(id) ?? t.get(id);
    if (m.has(id) && t.has(id)) kept.set(id, merge(b.get(id), m.get(id), t.get(id)));
    // On one side only: either it's new, or the other side removed it. Changing
    // something beats removing it, so nobody's edit disappears.
    else if (!same(item, b.get(id))) kept.set(id, item);
  }

  // Follow the order of whichever side moved things, and slot the other side's
  // additions in after the item they came after there.
  const moved = !same(
    mine.map((x) => x.id).filter((id) => b.has(id)),
    base.map((x) => x.id).filter((id) => m.has(id)),
  );
  const [lead, other] = moved ? [mine, theirs] : [theirs, mine];
  const order = lead.map((x) => x.id).filter((id) => kept.has(id));
  let after = -1;
  for (const { id } of other) {
    if (!kept.has(id)) continue;
    const at = order.indexOf(id);
    if (at < 0) order.splice(++after, 0, id);
    else after = at;
  }
  return order.map((id) => kept.get(id));
}

// The one stretch of lines that differs: base[from, to) became `lines`.
function change(base, next) {
  const shortest = Math.min(base.length, next.length);
  let from = 0;
  while (from < shortest && base[from] === next[from]) from++;
  let end = 0;
  while (end < shortest - from && base[base.length - 1 - end] === next[next.length - 1 - end]) end++;
  return { from, to: base.length - end, lines: next.slice(from, next.length - end) };
}

// Where the cursor belongs after the text around it changed from `before` to
// `after`, so typing carries on in the same place.
export function moveCaret(before, after, at) {
  let start = 0;
  while (start < at && before[start] === after[start]) start++;
  if (start === at) return at;
  const { length } = before;
  let end = 0;
  while (end < length - start && before[length - 1 - end] === after[after.length - 1 - end]) end++;
  return Math.max(start, after.length - Math.min(end, length - at));
}

// Merges two edits of the same note line by line. Where both changed the same
// lines, both versions stay, one under the other.
export function mergeText(base, mine, theirs) {
  if (mine === theirs || theirs === base) return mine;
  if (mine === base) return theirs;
  const lines = (base ?? "").split("\n");
  const m = change(lines, mine.split("\n"));
  const t = change(lines, theirs.split("\n"));
  if (m.from >= t.to || t.from >= m.to) {
    const [first, second] = m.from >= t.to ? [t, m] : [m, t];
    return [
      ...lines.slice(0, first.from),
      ...first.lines,
      ...lines.slice(first.to, second.from),
      ...second.lines,
      ...lines.slice(second.to),
    ].join("\n");
  }
  const from = Math.min(m.from, t.from);
  const to = Math.max(m.to, t.to);
  const version = (c) => [...lines.slice(from, c.from), ...c.lines, ...lines.slice(c.to, to)];
  return [...lines.slice(0, from), ...version(t), ...version(m), ...lines.slice(to)].join("\n");
}
