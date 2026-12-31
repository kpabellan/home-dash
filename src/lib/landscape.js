// The low ground around a road, and how water collects in it. Pure functions:
// elevation in, a table of depth against volume out, then rain through that.
//
// A road at the bottom of a hill floods for longer than it rains, so adding up
// recent rain isn't enough. This follows the water instead: rain runs in, and
// the pond then drops as it soaks away, slowest at the end.

const FEET = 3.28084;
const ACRE_M2 = 4046.86;
const STEPS = 48;

// Shallower than this and the ground is as good as level.
const MIN_DEPTH_FT = 0.25;
// Beyond this the road is long gone, and the depth only stretches the scale.
const MAX_DEPTH_FT = 2;
// The first rain of a storm wets the ground instead of running off, and the
// ground dries out again between storms.
const SOAK_IN = 0.05;
const DRYING_IN_PER_HOUR = 0.1 / 24;
// Less than this in an hour isn't rain, and the water starts to drop.
const RAINING_IN = 0.01;
// The last shallow water is the slowest to go. Getting rid of this much takes
// half the time to clear, so any real flood lasts at least that long.
const SHALLOW_FT = 0.05;
export const LINGER = 0.5;
// A road close to the bottom has almost nothing below it to compare with, which
// would make a big flood look shallow. So a full hollow never counts for more
// than this many times the water it takes to reach the road.
const MAX_VOLUME = 8;
// "Clear" puts the water this far below the road.
const CLEAR_FT = 0.1;

// Used until the elevation is known, or where the road isn't in a low spot.
// Levels are feet from the road; volume is 1 where the water reaches it.
export const TYPICAL_HOLLOW = {
  typical: true,
  levels: Array.from({ length: STEPS + 1 }, (_, i) => -1 + (2 * i) / STEPS),
  volumes: Array.from({ length: STEPS + 1 }, (_, i) => ((2 * i) / STEPS) ** 2.6),
};

// A smallest-first queue of cells, ordered by level.
function cellQueue(size, level) {
  const heap = new Int32Array(size);
  let n = 0;
  return {
    get size() {
      return n;
    },
    push(cell) {
      let i = n++;
      while (i) {
        const parent = (i - 1) >> 1;
        if (level[heap[parent]] <= level[cell]) break;
        heap[i] = heap[parent];
        i = parent;
      }
      heap[i] = cell;
    },
    pop() {
      const top = heap[0];
      const cell = heap[--n];
      let i = 0;
      for (let child = 1; child < n; child = 2 * i + 1) {
        if (child + 1 < n && level[heap[child + 1]] < level[heap[child]]) child++;
        if (level[cell] <= level[heap[child]]) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = cell;
      return top;
    },
  };
}

// For every cell, how high water would have to rise before it could run off the
// edge of the map (the "priority flood" method: work inwards from the edge).
function spillLevels(ground, width, height) {
  const spill = new Float32Array(ground.length);
  const seen = new Uint8Array(ground.length);
  const queue = cellQueue(ground.length, spill);
  const visit = (cell, level) => {
    seen[cell] = 1;
    spill[cell] = level;
    queue.push(cell);
  };
  for (let i = 0; i < ground.length; i++) {
    const x = i % width;
    const edge = x === 0 || x === width - 1 || i < width || i >= ground.length - width;
    if (edge || Number.isNaN(ground[i])) visit(i, Number.isNaN(ground[i]) ? -Infinity : ground[i]);
  }
  while (queue.size) {
    const cell = queue.pop();
    const x = cell % width;
    for (let dy = -width; dy <= width; dy += width) {
      for (let dx = -1; dx <= 1; dx++) {
        const next = cell + dy + dx;
        if (next < 0 || next >= ground.length || x + dx < 0 || x + dx >= width || seen[next]) continue;
        visit(next, Math.max(ground[next], spill[cell]));
      }
    }
  }
  return spill;
}

/**
 * ground: metres, row by row from the north-west; column/row: the road's cell.
 * Returns the hollow the road sits in, or null if it isn't in one.
 */
export function findHollow({ ground, width, height, cellWidth, cellHeight, column, row }) {
  // The middle of a few cells, so one parked car or kerb doesn't set the road.
  const near = [];
  for (let y = row - 1; y <= row + 1; y++)
    for (let x = column - 1; x <= column + 1; x++) near.push(ground[y * width + x]);
  const road = near.sort((a, b) => a - b)[4];
  if (!Number.isFinite(road)) throw new Error("No elevation at the road");
  // Real ground is never this even, so it's a blank picture, not a flat place.
  if (ground.every((g) => g === ground[0])) throw new Error("Blank elevation map");

  const spill = spillLevels(ground, width, height);
  // The road may be a little raised, so take the pond right beside it.
  let start = row * width + column;
  for (let y = row - 1; y <= row + 1; y++) {
    for (let x = column - 1; x <= column + 1; x++) if (ground[y * width + x] < ground[start]) start = y * width + x;
  }
  const full = spill[start];
  if ((full - road) * FEET < MIN_DEPTH_FT) return null;

  // Every cell that would be under the same pond.
  const pond = [];
  const seen = new Set([start]);
  for (const stack = [start]; stack.length;) {
    const cell = stack.pop();
    pond.push(ground[cell]);
    const x = cell % width;
    for (let dy = -width; dy <= width; dy += width) {
      for (let dx = -1; dx <= 1; dx++) {
        const next = cell + dy + dx;
        if (x + dx < 0 || x + dx >= width || seen.has(next)) continue;
        if (spill[next] !== full || !(ground[next] < full)) continue;
        seen.add(next);
        stack.push(next);
      }
    }
  }

  const cellArea = cellWidth * cellHeight;
  const volumeAt = (level) => pond.reduce((total, g) => total + Math.max(0, level - g), 0) * cellArea;
  const atRoad = volumeAt(road);
  // Nothing below the road to fill first, so it isn't the bottom of anything.
  if (!(atRoad > 0)) return null;
  const top = Math.min(full, road + MAX_DEPTH_FT / FEET);
  // Start where there's a puddle worth the name, not at the deepest pothole.
  let bottom = pond.reduce((a, b) => Math.min(a, b), road);
  for (let hi = road, i = 0; i < 30; i++) {
    const mid = (bottom + hi) / 2;
    if (volumeAt(mid) < atRoad * 0.02) bottom = mid;
    else hi = mid;
  }
  // Half the steps on either side of the road, so the road is exactly one of them.
  const half = STEPS / 2;
  const levels = Array.from({ length: STEPS + 1 }, (_, i) =>
    i <= half ? bottom + ((road - bottom) * i) / half : road + ((top - road) * (i - half)) / half,
  );
  const most = volumeAt(top) / atRoad;
  const squeeze = Math.min(1, (MAX_VOLUME - 1) / (most - 1));
  const volume = (level) => {
    const v = volumeAt(level) / atRoad;
    return v > 1 ? 1 + (v - 1) * squeeze : v;
  };
  const round = (v) => Math.round(v * 10000) / 10000;
  return {
    typical: false,
    levels: levels.map((l) => round((l - road) * FEET)),
    volumes: levels.map((l, i) => (i ? round(volume(l)) : 0)),
    acres: round((pond.length * cellArea) / ACRE_M2),
    // How full the hollow is when the water reaches the road.
    roadShare: round(atRoad / volumeAt(full)),
  };
}

const between = (xs, ys, x) => {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) {
    if (x <= xs[i]) return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1] || 1);
  }
  return ys.at(-1);
};

/**
 * Follows the water through a hollow. `rain`: inches that bring an empty one up
 * to the road; `clearDays`: how long the deepest flood takes to drain off it.
 * `linger`: the share of that time the last shallow water takes.
 * A state is { volume, wet }; `level` is in feet from the road, minus is below.
 */
export function waterModel(hollow, { rain, clearDays }, linger = LINGER) {
  const { levels, volumes } = hollow;
  const top = levels.at(-1);
  const full = volumes.at(-1);
  const perInch = 1 / Math.max(rain - SOAK_IN, rain / 2);
  const hours = clearDays * 24;
  const shallow = Math.min(SHALLOW_FT, top / 2);
  const volumeAt = (level) => between(levels, volumes, level);
  const levelAt = (volume) => between(volumes, levels, volume);
  const dropped = (level) => {
    let left = 1; // of this hour
    // Three stretches: well over the road, the last shallow water, and below it.
    for (const [floor, depth, share] of [
      [shallow, top - shallow, 1 - linger],
      [0, shallow, linger],
      [-Infinity, top, 1],
    ]) {
      if (level <= floor || !left) continue;
      const rate = depth / (hours * share);
      const drop = Math.min(left * rate, level - floor);
      level -= drop;
      left -= drop / rate;
    }
    return level;
  };

  return {
    top,
    bottom: levels[0],
    empty: { volume: 0, wet: 0 },
    full: { volume: full, wet: SOAK_IN },
    level: (state) => levelAt(state.volume),
    over: (state) => state.volume >= 1 - 1e-6,
    pour(state, inches) {
      const soaked = Math.min(inches, Math.max(0, SOAK_IN - state.wet));
      return {
        volume: Math.min(full, state.volume + (inches - soaked) * perInch),
        wet: state.wet + soaked,
      };
    },
    // An hour with this much rain in it. The water only drops when it's dry.
    drain(state, inches = 0) {
      if (inches >= RAINING_IN) return state;
      const level = dropped(levelAt(state.volume));
      return {
        volume: level <= levels[0] ? 0 : Math.min(state.volume, volumeAt(level)),
        wet: Math.max(0, state.wet - DRYING_IN_PER_HOUR),
      };
    },
    // What someone saw on the road beats the estimate. How deep isn't known, so
    // "water" means at least `share` of the way up from the road.
    see(state, kind, share = 0.5) {
      const volume =
        kind === "water"
          ? Math.max(state.volume, volumeAt(top * share))
          : Math.min(state.volume, volumeAt(Math.max(levels[0], -CLEAR_FT)));
      return { ...state, volume };
    },
  };
}
