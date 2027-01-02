import { Rocket } from "lucide-react";
import { cx } from "../ui";

// Smoke rolling out from the pad: [drift, rise, size, start (share of the loop), opacity].
const BILLOWS = [
  [-100, -14, 96, 0, 0.5],
  [78, -16, 92, 0.14, 0.5],
  [-54, -30, 106, 0.29, 0.55],
  [112, -12, 84, 0.43, 0.45],
  [-24, -12, 88, 0.57, 0.6],
  [46, -32, 102, 0.71, 0.55],
  [-130, -6, 80, 0.86, 0.4],
];

// Each drawing stands with its engines at y = 150 and its middle at x = 0, one unit
// to a pixel. A full-size rocket's nose is at y = 0.

// A round body with a pointed nose: wider at the top when the body is thinner than
// the nose, and shaded in three steps towards the right.
function Hull({ x = 0, top = 0, radius, nose, shoulder = top + nose, body = radius, end = 150 }) {
  const at = (dx, dy) => `${x + (dx * radius) / 6} ${top + (dy * nose) / 14}`;
  const side = `V${shoulder}L${x + body} ${shoulder + (radius - body) * 3}V${end}`;
  const shade = (start, c1, c2) => `M${at(...start)}C${at(...c1)} ${at(...c2)} ${at(6, 14)}${side}H${x + (start[0] * radius) / 6}Z`;
  return (
    <>
      <path
        className="ls-body"
        d={`M${at(0, 0)}C${at(3, 2)} ${at(6, 7.5)} ${at(6, 14)}${side}H${x - body}V${shoulder + (radius - body) * 3}L${x - radius} ${shoulder}V${top + nose}C${at(-6, 7.5)} ${at(-3, 2)} ${at(0, 0)}Z`}
      />
      <path className="ls-shade" d={shade([0.4, 0.3], [3.2, 2.3], [6, 8])} />
      <path className="ls-shade" d={shade([1.9, 1.6], [4.3, 4], [6, 8.5])} />
      <path className="ls-shade" d={shade([3.3, 3.7], [5, 6.7], [6, 10])} />
    </>
  );
}

const falcon9 = (
  <>
    <path
      className="ls-body"
      d="M0 0C3 2 6 7.5 6 14V25L4.5 29V119L5.8 147H4V150H-4V147H-5.8L-4.5 119V29L-6 25V14C-6 7.5-3 2 0 0Z"
    />
    <path
      className="ls-dark"
      d="M-4.5 50H4.5V62H-4.5ZM-4 147H4V150H-4ZM-4.5 98.6H4.5V99.3H-4.5ZM-6 24.7H6V25.4H-6Z"
    />
    <path className="ls-legs" d="M-4.5 118L-5.8 147H-2.4L-3 122ZM4.5 118L5.8 147H2.4L3 122ZM0 119L1.7 147H-1.7Z" />
    <path className="ls-shade" d="M.4 .3C3.2 2.3 6 8 6 14V25L4.5 29V119L5.8 147H.4Z" />
    <path className="ls-shade" d="M1.9 1.6C4.3 4 6 8.5 6 14V25L4.5 29V119L5.8 147H1.9Z" />
    <path className="ls-shade" d="M3.3 3.7C5 6.7 6 10 6 14V25L4.5 29V119L5.8 147H3.3Z" />
    <path className="ls-fins" d="M-6.6 51h2.1v6h-2.1zM4.5 51h2.1v6h-2.1z" />
  </>
);

// The service tower: its left side, its top, its arms as [height, reach], and the
// length of its mast. An arm stops short of everything that climbs past it.
function tower(x, top, arms, mast = 20) {
  let lattice = "";
  let bars = "";
  let right = false;
  let y = 170;
  for (; y - 12 > top; y -= 12) {
    lattice += right ? "l-8-12" : "l8-12";
    right = !right;
  }
  for (let bar = 158; bar > top; bar -= 24) bars += `M${x} ${bar}h8`;
  return (
    `M${x} 170V${top}M${x + 8} 170V${top}M${x} 170${lattice}${right ? "l-4-6" : "l4-6"}${bars}M${x + 4} ${top}v-${mast}` +
    arms.map(([height, reach]) => `M${x} ${height}H${reach}L${x} ${height + 5}`).join("")
  );
}

// What each kind from rocketShape() looks like. jets are where its engines are, and
// base is half the width of what stands on the pad. Dark parts are see-through, so
// each has a piece of body behind it.
const ROCKETS = {
  "falcon-9": { art: falcon9, jets: [0], base: 5.5, tower: tower(13, 22, [[41, 6.5], [77, 5]]) },
  "falcon-heavy": {
    art: (
      <>
        {[-10.2, 10.2].map((x) => (
          <Hull key={x} x={x} top={47} radius={4.5} nose={13} end={147} />
        ))}
        <path
          className="ls-body"
          d="M-14.2 147h8v3h-8zM6.2 147h8v3h-8zM-14.7 118L-16 147h1.3zM14.7 118L16 147h-1.3z"
        />
        <path
          className="ls-dark"
          d="M-14.2 147h8v3h-8zM6.2 147h8v3h-8zM-14.7 98.6h9v.7h-9zM5.7 98.6h9v.7h-9z"
        />
        <path
          className="ls-legs"
          d="M-14.7 118L-16 147H-12.6L-13.2 122ZM14.7 118L16 147H12.6L13.2 122ZM-10.2 119l1.7 28h-3.4zM10.2 119l1.7 28h-3.4z"
        />
        <path className="ls-fins" d="M-16.8 63h2.1v6h-2.1zM14.7 63h2.1v6h-2.1z" />
        {falcon9}
      </>
    ),
    jets: [-10.2, 0, 10.2],
    base: 15,
    tower: tower(22, 22, [[41, 15], [85, 15]], 12),
  },
  // A core with a booster on each side, like Ariane 6, H3, PSLV or the SLS.
  boosters: {
    art: (
      <>
        <Hull radius={5.6} nose={17} shoulder={34} body={4.8} end={147} />
        <path className="ls-body" d="M-3.2 147h6.4v3h-6.4zM-9.8 147h3.6v3h-3.6zM6.2 147h3.6v3h-3.6z" />
        <path className="ls-dark" d="M-3.2 147h6.4v3h-6.4zM-4.8 61h9.6v.8h-9.6zM-4.8 66h9.6v.8h-9.6zM-5.6 33.6h11.2v.8h-11.2z" />
        {[-8, 8].map((x) => (
          <Hull key={x} x={x} top={90} radius={2.8} nose={9} end={147} />
        ))}
        <path className="ls-dark" d="M-9.8 147h3.6v3h-3.6zM6.2 147h3.6v3h-3.6zM-10.8 107h5.6v.7h-5.6zM5.2 107h5.6v.7h-5.6z" />
      </>
    ),
    jets: [-8, 0, 8],
    base: 9.5,
    tower: tower(15, 22, [[41, 10], [77, 10]], 12),
  },
  // For rockets like Firefly's Alpha and Electron. Drawn larger than to scale, which
  // would be too small to make out.
  small: {
    art: (
      <>
        <Hull top={54} radius={4} nose={12} shoulder={74} body={3.3} end={147.5} />
        <path className="ls-body" d="M-2.6 147.5h5.2v2.5h-5.2z" />
        <path className="ls-dark" d="M-2.6 147.5h5.2v2.5h-5.2zM-3.3 91h6.6v4h-6.6zM-4 73.6h8v.7h-8zM-3.3 121h6.6v.6h-6.6z" />
      </>
    ),
    jets: [0],
    base: 4,
    tower: tower(11, 80, [[92, 5], [122, 4]]),
  },
  plain: {
    art: (
      <>
        <Hull radius={5.2} nose={20} end={147} />
        <path className="ls-body" d="M-3.8 147h7.6v3h-7.6z" />
        <path className="ls-dark" d="M-3.8 147h7.6v3h-7.6zM-5.2 30h10.4v.7h-10.4zM-5.2 64h10.4v.8h-10.4zM-5.2 106h10.4v.7h-10.4z" />
      </>
    ),
    jets: [0],
    base: 5.5,
    tower: tower(13, 22, [[41, 6.5], [77, 5.5]], 12),
  },
};

// A rocket on its pad, lifting off, then in flight. Decoration only: the text
// beside it says the same thing. It's all in shades of the text colour.
//
// stage comes from launchStage() and rocket from rocketShape(). place is where it
// stands: "above" the schedule, "beside" it, or nothing when the launch has the tile
// to itself. The same elements stay for every stage, so globals.css can move them from
// one to the next.
export function LaunchScene({ stage, place, rocket }) {
  const { art, jets, base, tower } = ROCKETS[rocket] ?? ROCKETS.plain;
  return (
    <div className="launch-scene" data-stage={stage} data-place={place} data-rocket={rocket} aria-hidden>
      <div className="ls-base">
        <i className="ls-puff ls-wisp" />
        <i className="ls-puff ls-wisp" />
        <div className="ls-horizon">
          <div className="ls-world">
            <svg className="ls-tower" viewBox="-12 0 40 170">
              <path d={tower} />
            </svg>
            <div className="ls-bank">
              {BILLOWS.map(([x, y, size, start, opacity]) => (
                <i
                  key={x}
                  className="ls-puff"
                  style={{ "--x": `${x}px`, "--y": `${y}px`, "--s": `${size}px`, "--t": start, "--a": opacity }}
                />
              ))}
            </div>
            <svg className="ls-mount" viewBox="-12 0 40 170">
              <path d={`M${-base - 3.5} 170L${-base} 156.5h-3.5M${base + 3.5} 170L${base} 156.5h3.5`} />
            </svg>
          </div>
        </div>
        <div className="ls-climb">
          <div className="ls-view">
            <div className="ls-shake">
              <div className="ls-trail">
                <i />
                <i />
              </div>
              <i className="ls-glow" />
              {/* Side by side, the haze of one flame would dim the next, so it all goes first. */}
              {jets.length > 1 &&
                jets.map((x) => (
                  <div key={x} className="ls-burn" style={{ left: x }}>
                    <i className="ls-flame ls-haze" />
                  </div>
                ))}
              {jets.map((x) => (
                <div key={x} className="ls-burn" style={{ left: x }}>
                  <i className={cx("ls-flame", jets.length > 1 && "ls-stream")} />
                  <i className="ls-core" />
                </div>
              ))}
              <svg className="ls-rocket" viewBox="-8 0 16 150">
                {art}
              </svg>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// The small version, for icons: it flies off one corner and back in at the other.
export function FlyingRocket({ className, ...props }) {
  return <Rocket {...props} className={cx("rocket-flying", className)} />;
}
