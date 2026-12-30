// Start animation of the desktop app: a line of light draws the radio, it switches on and its sticks turn once. The logo
// flies to its place in the sidebar, and the page builds up in blocks from there, like packages on the SD card.
import { at, clamp, DARK, drawGlow, drawName, drawTile, drawWave, easeInOut, easeOut, home, inGlyph, INTRO_MS, mix, random, UNIT, type Intro } from './introPlayer.ts';

type Point = [number, number];

const VIOLET = '160 140 255';
const easeBack = (p: number) => 1 + 2.4 * (p - 1) ** 3 + 1.4 * (p - 1) ** 2; // goes a little too far first

// The shapes of favicon.svg: the body in two halves from the middle of its bottom edge, and where the sticks stand in
// the logo, from the middle of their rings.
const BODY = new Path2D('M50 84 H28 A15 15 0 0 1 13 69 V53 A15 15 0 0 1 28 38 H50 M50 84 H72 A15 15 0 0 0 87 69 V53 A15 15 0 0 0 72 38 H50');
const HALF_BODY = 108; // a little more than its length
const REST: { left: Point; right: Point } = { left: [3, -4], right: [0, 0] };
const BLOCK = 80;

// body, antenna, rings: how much of them is drawn, 0 to 1; knobs: size of the dots; width: of the lines
interface Radio { body: number; antenna: number; rings: number; knobs: number; width: number; left: Point; right: Point; colour: string }
const LOGO: Radio = { body: 1, antenna: 1, rings: 1, knobs: 1, width: 9, ...REST, colour: '#fff' };

function drawRadio(g: CanvasRenderingContext2D, r: Radio): void {
  g.strokeStyle = g.fillStyle = r.colour;
  g.lineWidth = r.width;
  if (r.body > 0) {
    g.setLineDash([HALF_BODY, HALF_BODY]);
    g.lineDashOffset = HALF_BODY * (1 - r.body);
    g.stroke(BODY);
    g.setLineDash([]);
  }
  if (r.antenna > 0) {
    g.beginPath();
    g.moveTo(64, 38);
    g.lineTo(64 + 7 * r.antenna, 38 - 22 * r.antenna);
    g.stroke();
  }
  const sides: [number, Point][] = [[33, r.left], [67, r.right]];
  for (const [x, stick] of sides) {
    if (r.rings > 0) {
      g.beginPath();
      g.arc(x, 61, 11, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * r.rings);
      g.stroke();
    }
    if (r.knobs > 0) {
      g.beginPath();
      g.arc(x + stick[0], 61 + stick[1], 4.5 * r.knobs, 0, 7);
      g.fill();
    }
  }
}

// The sticks turn once against each other and end where they stand in the logo.
function sticks(p: number): { left: Point; right: Point } {
  const angle = Math.atan2(REST.left[1], REST.left[0]) + Math.PI * 2 * easeInOut(p);
  const out = clamp(p * 5);
  const back = clamp((1 - p) * 5);
  const left = out * mix(5, 6.2, back);
  const right = out * back * 6.2;
  return { left: [left * Math.cos(angle), left * Math.sin(angle)], right: [-right * Math.cos(angle), right * Math.sin(angle)] };
}

export const intro: Intro = (g, w, h) => {
  const cx = w / 2;
  const cy = h * 0.455;
  const scale = Math.min(w / 1600, h / 1100);
  const big = 230 * scale; // the logo with the name
  const drawn = 330 * scale; // the logo when the drawing turns into it
  const cell = Math.max(48, Math.round(BLOCK * scale));
  const rnd = random(5);
  const blocks: { x: number; y: number; wait: number }[] = [];
  for (let y = 0; y < h; y += cell) for (let x = 0; x < w; x += cell) blocks.push({ x: x + cell / 2, y: y + cell / 2, wait: rnd() * 110 });

  const drawing = (t: number, on: number) => {
    const thick = at(t, 1900, 2090);
    // a thin line of light first, wider once it is on, as in the logo when the sticks have turned
    const width = mix(mix(2.2, 5, easeBack(on)), 9, easeInOut(thick));
    const shape: Radio = {
      ...LOGO,
      body: easeInOut(at(t, 100, 860)),
      antenna: easeOut(at(t, 700, 980)),
      rings: easeInOut(at(t, 560, 1080)),
      knobs: 0,
      width,
    };
    for (const [more, alpha] of [[14, 0.07], [8, 0.11], [4, 0.2]] as const) drawRadio(g, { ...shape, width: width + more, colour: `rgb(${VIOLET} / ${alpha * (1 - 0.6 * on)})` });
    drawRadio(g, { ...shape, colour: `color-mix(in srgb, #fff ${on * 100}%, #C9BDFF)` });
    if (on === 0) return;
    const p = at(t, 1240, 2000);
    const knobs: Radio = { ...LOGO, body: 0, antenna: 0, rings: 0 };
    // a trail behind each stick
    if (p > 0 && p < 1) {
      for (let i = 14; i > 0; i--) drawRadio(g, { ...knobs, ...sticks(clamp(p - i * 0.016)), knobs: mix(0.75, 0.3, i / 14), colour: `rgb(${VIOLET} / ${0.35 * (1 - i / 15)})` });
    }
    drawRadio(g, { ...knobs, ...sticks(p), knobs: easeBack(on) * mix(0.8, 1, thick) });
  };

  // the page comes in blocks, the nearest to the logo first
  const uncover = (t: number, from: { x: number; y: number }) => {
    const far = Math.hypot(Math.max(from.x, w - from.x), Math.max(from.y, h - from.y));
    for (const b of blocks) {
      const start = 3200 + (Math.hypot(b.x - from.x, b.y - from.y) / far) * 370 + b.wait;
      const p = at(t, start, start + 220);
      if (p === 0) continue;
      const size = p === 1 ? cell : cell * (0.25 + 0.75 * easeOut(p));
      g.beginPath();
      g.roundRect(b.x - size / 2, b.y - size / 2, size, size, 16 * scale * (1 - p));
      g.globalCompositeOperation = 'destination-out';
      g.fillStyle = `rgb(0 0 0 / ${clamp(p * 2)})`;
      g.fill();
      g.globalCompositeOperation = 'source-over';
      // it glows for a moment after it has landed
      const heat = 1 - at(t, start + 60, start + 310);
      if (heat === 0) continue;
      g.fillStyle = `rgb(124 92 240 / ${0.75 * heat})`;
      g.fill();
    }
  };

  return (t) => {
    const to = home();
    const fly = easeInOut(at(t, 2820, 3270));
    const x = mix(cx, to.x, fly);
    const y = mix(cy, to.y, fly);
    const on = at(t, 1120, 1300);
    const solid = at(t, 2080, 2240);
    const size = mix(560 * scale, drawn, easeInOut(at(t, 1900, 2090)));

    g.fillStyle = DARK;
    g.fillRect(0, 0, w, h);
    const light = 0.08 * at(t, 100, 900) + 0.2 * on + 0.25 * on * (1 - at(t, 1180, 1600));
    drawGlow(g, x, y, mix(560 * scale, 60, fly), VIOLET, light * (1 - fly));
    // switched on, the antenna sends
    for (const start of [1180, 1480, 1780]) {
      const p = at(t, start, start + 950);
      if (p > 0) drawWave(g, cx + 21 * size * UNIT, cy - 35 * size * UNIT, 1050 * scale * easeOut(p), 150 * scale, VIOLET, 0.55 * (1 - p) ** 1.4);
    }
    if (solid < 1) {
      g.globalAlpha = 1 - solid;
      inGlyph(g, cx, cy, size, () => drawing(t, on));
      g.globalAlpha = 1;
    }
    if (t > 3200) uncover(t, to);
    if (solid > 0) {
      const send = 1 + 0.25 * Math.sin(Math.PI * at(t, 3200, 3400));
      const logo = mix(mix(drawn, big, easeInOut(at(t, 2240, 2520))), to.size, fly) * send;
      g.globalAlpha = solid * (1 - at(t, INTRO_MS - 100, INTRO_MS));
      drawTile(g, x, y, logo, '#A08CFF', '#5A3BD6');
      inGlyph(g, x, y, logo, () => drawRadio(g, LOGO));
      g.globalAlpha = 1;
    }
    drawName(g, 'Radio Manager', cx, cy, scale, easeOut(at(t, 2180, 2440)), at(t, 2800, 2940));
  };
};
