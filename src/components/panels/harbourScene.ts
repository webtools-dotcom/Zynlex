/**
 * Draws the harbour on the home page (what it shows: lib/harbour.ts).
 *
 * A canvas a few hundred pixels wide, scaled up in whole steps, which is what
 * gives it the look of a print and keeps it cheap. The sky, sea and light beam
 * are a fragment shader, because dithering every pixel on the CPU cost a quarter
 * of a core. Boats, lighthouse and the rest are plain 2D rectangles, drawn off
 * screen and handed to the shader: a second canvas on the page took more memory.
 *
 * It draws while the window has focus or an agent is out on the water, and
 * otherwise only when something changes: 15 fps while the pointer moves over it,
 * 6 when left alone.
 */
import { BERTHS, type SecretId, skyAt } from "@/lib/harbour";

const FRAME_MS = 66;
const CALM_FRAME_MS = 160;
/** How long after the pointer last moved it slows down. */
const CALM_AFTER_MS = 2000;
/** Share of the height that is sky. */
const HORIZON = 0.586;
/** How far the pointer may be from the hidden thing, in scene pixels. */
const FIND_RADIUS = 20;

/** How far out the agent rows, as a berth's y. */
const AGENT_Y = 0.38;

export interface Boat {
  berth: number;
  alive: boolean;
  trouble: boolean;
}

interface SceneState {
  boats: Boat[];
  secret: { id: SecretId; x: number; y: number };
  agent: () => boolean;
  onFound: () => void;
  /** The top left corner kept dark behind the text, in CSS pixels. */
  quiet: { width: number; height: number };
}

export interface HarbourScene {
  set(state: Partial<SceneState>): void;
  destroy(): void;
}

/** Scene pixels to CSS pixels: whole steps only, so the grid stays even. */
export function sceneScale(width: number, height: number): number {
  return Math.max(2, Math.floor(Math.min(height / 215, width / 300)));
}

/** A berth or hideout in CSS pixels, for the buttons laid over the boats. */
export function seaPoint(width: number, height: number, at: { x: number; y: number }) {
  return { left: at.x * width, top: (HORIZON + at.y * (1 - HORIZON)) * height };
}

const VERTEX = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";

const FRAGMENT = `
precision highp float;
uniform vec2 size;      // scene pixels
uniform float horizon, t, day, dusk, night, moon, beam;
uniform vec3 orb;       // sun or moon: x, y, radius
uniform vec2 lamp, aim; // the lighthouse's lamp, and the beam's direction
uniform vec2 quiet;     // the corner kept dark behind the text
uniform vec3 ink0, ink1, ink2, ink3;
uniform sampler2D things; // everything drawn in 2D, premultiplied

float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2. + a.y * a.y * .75); }
float bayer(vec2 a) { return bayer2(.5 * a) * .25 + bayer2(a) + .03; }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5); }

void main() {
  vec2 c = floor(vec2(gl_FragCoord.x, size.y - gl_FragCoord.y));
  vec2 g = c - orb.xy;
  float d = length(g), v;
  if (c.y < horizon) {
    float q = c.y / horizon;
    v = .015 + .09 * q * q * night + day * (.05 + .3 * q * q)
      + dusk * .62 * pow(q, 3.2) * (1. - .35 * abs(g.x) / size.x)
      + mix(.3, .22, moon) * exp(-d / mix(30., 22., moon));
    float cloud = sin(c.x / 38. + t * .05 + c.y / 7.) + sin(c.x / 17. - c.y / 4. + 3. + t * .03);
    if (c.y > horizon * .27) v += max(0., cloud - 1.05) * .17 * (.35 + day + dusk);
    // The moon is a crescent: a disc with another cut out of it.
    bool cut = moon > .5 && length(g + vec2(4., 2.)) < 7.5;
    if (d < orb.z && !cut) v = 1.2;
    float h = hash(c);
    if (h > .9968 && d > 17. && sin(t * (1. + fract(h * 9e3) * 2.) + h * 4e4) > -.6)
      v = max(v, night * (h > .9988 ? 1. : .62));
    v *= clamp(max((c.x - quiet.x) / 18., (c.y - quiet.y) / 12.), 0., 1.);
    float land = 3. + 4. * sin(c.x / 31.) + 2.5 * sin(c.x / 11. + 2.) - max(0., c.x - size.x * .35) / 14.;
    if (horizon - c.y < land) v = .05 + dusk * .02;
  } else {
    float dep = c.y - horizon + 1.;
    float wave = sin(c.x / (1.6 + dep * .16) + sin(dep * .8 + t * .7) * 2. + t * .6)
      * sin(dep * (2.2 - dep * .012) - t * 1.1 + c.x * .012);
    v = .03 + .05 * day + dusk * .2 * exp(-dep / 26.)
      + (wave > .62 ? .16 + .12 * day + .1 * dusk : 0.);
    float spread = 5. + dep * .24;
    if (wave > -.05) v += exp(-(g.x * g.x) / (spread * spread * 2.)) * mix(.75, .62, moon);
  }
  vec2 b = c - lamp;
  float along = dot(b, aim);
  if (along > 3.) {
    float off = abs(b.y * aim.x - b.x * aim.y) / (1.6 + along * .105);
    v += exp(-off * off * 1.6) * max(0., 1. - along / (size.x * 1.25)) * beam * .4;
  }
  float level = clamp(v, 0., .9999) * 3.;
  float step_ = floor(level) + (fract(level) > bayer(c) ? 1. : 0.);
  vec3 ink = step_ < .5 ? ink0 : step_ < 1.5 ? ink1 : step_ < 2.5 ? ink2 : ink3;
  vec4 thing = texture2D(things, (c + .5) / size);
  gl_FragColor = vec4(ink * (1. - thing.a) + thing.rgb, 1.);
}`;

type Gl = {
  gl: WebGLRenderingContext;
  at: (name: string) => WebGLUniformLocation | null;
};

/** null when there is no real GPU behind it: the scene then has a plain backdrop. */
function startGl(canvas: HTMLCanvasElement): Gl | null {
  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: "low-power",
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, "p");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error("[zynlex] harbour shader:", gl.getProgramInfoLog(program));
    return null;
  }
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [name, value] of [
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
    [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
  ] as const) {
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  }
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const cache = new Map<string, WebGLUniformLocation | null>();
  const at = (name: string) => {
    if (!cache.has(name)) cache.set(name, gl.getUniformLocation(program, name));
    return cache.get(name) ?? null;
  };
  return { gl, at };
}

/** The hidden things. `1`-`3` are inks, `L` the lantern colour; each floats on its last row. */
const SPRITES: Record<SecretId, string[]> = {
  whale: [
    "33.............33",
    "33333.......33333",
    ".333333...333333.",
    "...33333333333...",
    ".....3333333.....",
    ".......333.......",
    ".......333.......",
    "......33333......",
    "..2222.....2222..",
  ],
  duck: [
    "......3333...",
    ".....333133..",
    ".....333333LL",
    ".....33333L..",
    "3.....3333...",
    "33..3333333..",
    "33333333333..",
    ".3333323333..",
    "..33333333...",
    ".2.222222.22.",
  ],
  bottle: [
    "..........22.",
    ".........232.",
    "......22232..",
    "....223332...",
    "...2333L32...",
    "..2333L32....",
    "..233L32.....",
    "...2222......",
    "22.....2222..",
  ],
  serpent: [
    "...3333..................",
    "..331333.................",
    "33333333.....33333.......",
    "..L..333....3333333...3..",
    ".....333...333...333.33..",
    ".....333...33.....33333..",
    "....3333..333.....3333...",
    "222......2...22222.....22",
  ],
  buoy: [
    ".....L.....",
    ".....3.....",
    "....333....",
    "...3...3...",
    "...3.3.3...",
    "..3.....3..",
    "..3333333..",
    "..1111111..",
    ".333333333.",
    "..3333333..",
    "22..222..22",
  ],
  ghost: [
    "........2.........",
    "...2..2222...2....",
    "...22.2222...22...",
    "..222.2.222.2222..",
    "..222.22222.2.22..",
    "..2.2.22.22.2222..",
    "...2....2....2....",
    "2..2....2....2...2",
    "222222222222222222",
    ".2222.2222.222222.",
    "..22222222222222..",
    "1.1..1.1..1.1..1.1",
  ],
  shark: [
    ".......33....",
    ".....3333....",
    "....33333....",
    "...333333....",
    "..33333333...",
    ".333333333...",
    "22.22222.222.",
  ],
};

/** Puts its canvas behind what is in `host`. */
export function createHarbourScene(host: HTMLElement, initial: SceneState): HarbourScene {
  const front = document.createElement("canvas");
  const back = document.createElement("canvas");
  // Kept in normal memory: it is read back for the shader every frame.
  const ctx = front.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  const glx = startGl(back);
  const view = glx ? back : front;
  view.style.cssText = "position:absolute;left:0;top:0;image-rendering:pixelated";
  host.prepend(view);
  const state: SceneState = { ...initial };
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  const rock = document.createElement("canvas");

  let W = 0;
  let H = 0;
  let scale = 2;
  let ink: string[] = [];
  let lantern = "";
  let flare = "";
  let pointer: { x: number; y: number } | null = null;
  let angle = Math.PI * 0.93;
  let time = 0;
  let last = 0;
  let moved = Number.NEGATIVE_INFINITY;
  let timer = 0;
  let raf = 0;
  let dead = false;

  const lampX = () => Math.round(W * 0.81);
  const lampY = () => Math.round(H * 0.29);
  const seaY = (y: number) => Math.round((HORIZON + y * (1 - HORIZON)) * H);

  function rect(x: number, y: number, w: number, h: number, colour: string, c = ctx) {
    c.fillStyle = colour;
    c.fillRect(
      Math.round(x),
      Math.round(y),
      Math.max(1, Math.round(w)),
      Math.max(1, Math.round(h)),
    );
  }

  /** Lighthouse, rock and hut never change, so they are drawn once per size and theme. */
  function drawRock() {
    rock.width = W;
    rock.height = H;
    const c = rock.getContext("2d") as CanvasRenderingContext2D;
    const lx = lampX();
    const ly = lampY();
    const top = Math.round(H * HORIZON) - 18;
    const noise = (x: number, y: number) => {
      const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5;
      return s - Math.floor(s);
    };
    for (let x = lx - 40; x < W; x++) {
      const i = x - lx;
      const crest =
        top + Math.min(26, Math.abs(i) * 0.42) + 4 * Math.sin(i / 5) + 2.5 * Math.sin(i / 2.3);
      const foot = top + 44 + 5 * Math.sin(i / 9) - Math.max(0, -26 - i) * 1.6;
      for (let y = Math.max(top - 8, Math.floor(crest)); y < foot; y++) {
        const speck = noise(x >> 1, y) > 0.86 - (i < -6 ? 0.12 : 0);
        rect(x, y, 1, 1, ink[y - crest < 1.5 ? 2 : speck ? 1 : 0], c);
      }
    }
    for (let y = ly + 7; y < top + 2; y++) {
      const half = 5 + ((y - ly) / (top - ly)) * 4.5;
      const dark = Math.floor((y - ly - 7) / 9) % 2 === 1;
      for (let x = -Math.floor(half); x < half; x++) {
        const f = (x + half) / (2 * half); // lit from the left
        const shade = dark ? (f < 0.35 ? 2 : f > 0.75 ? 0 : 1) : f < 0.55 ? 3 : f < 0.8 ? 2 : 1;
        rect(lx + x, y, 1, 1, ink[shade], c);
      }
    }
    rect(lx - 8, ly + 5, 17, 2, ink[3], c);
    rect(lx - 7, ly + 2, 1, 3, ink[2], c);
    rect(lx + 7, ly + 2, 1, 3, ink[2], c);
    rect(lx - 5, ly - 4, 11, 9, ink[0], c);
    rect(lx - 3, ly - 3, 7, 8, lantern, c);
    rect(lx - 6, ly - 6, 13, 2, ink[2], c);
    rect(lx - 3, ly - 8, 7, 2, ink[2], c);
    rect(lx, ly - 12, 1, 4, ink[2], c);
    rect(lx + 13, top - 5, 17, 11, ink[0], c);
    rect(lx + 13, top - 5, 17, 1, ink[2], c);
    for (let i = 0; i < 6; i++)
      rect(lx + 12 + i, top - 6 - i, 19 - i * 2, 1, ink[i % 2 ? 1 : 2], c);
    rect(lx + 17, top - 1, 3, 3, lantern, c);
    rect(lx + 24, top - 1, 3, 3, ink[1], c);
  }

  function drawBoat({ berth, alive, trouble }: Boat) {
    const { x: bx, y: by, size: s } = BERTHS[berth];
    const x = Math.round(bx * W);
    const y = seaY(by) + Math.round(Math.sin(time * 1.3 + x) * 0.9);
    const w = 22 * s;
    const h = 20 * s;
    for (let i = 0; i < 4 * s; i++) {
      rect(
        x - w / 2 + i * 1.1,
        y - 4 * s + i,
        w - i * 2.2,
        1,
        ink[i < 1 && alive ? 3 : i < 2 ? 2 : 1],
      );
    }
    rect(x, y - h - 2 * s, 1, h - 2 * s, ink[2]);
    if (!alive) return; // in port with its sails down and its lantern out
    const sail = h - 6 * s;
    for (let i = 0; i < sail; i++) {
      const q = i / sail;
      rect(x + 2, y - h + i, q * 9 * s, 1, ink[3]);
      if (q > 0.25) rect(x - 1 - (q - 0.25) * 8 * s, y - h + i, (q - 0.25) * 8 * s, 1, ink[2]);
    }
    const lx = x - w / 2 + 3 * s;
    rect(lx, y - 6 * s, 2, 2, trouble ? flare : lantern);
    ctx.globalAlpha = 0.5;
    for (let i = 0; i < 5 * s; i++) {
      if ((i + Math.floor(time * 3)) % 2) {
        rect(lx + Math.sin(i + time * 2), y + 2 + i * 1.6, 2 + s, 1, trouble ? flare : lantern);
      }
    }
    if (trouble) {
      const f = (time * 0.5 + 0.6) % 1; // starts high, so a still picture shows it
      const at = (g: number) => x + Math.sin(g * 5) * 3;
      for (let i = 1; i < 7; i++) rect(at(f - i * 0.03), y - h - 6 - f * 26 + i * 2.4, 1, 1, flare);
      ctx.globalAlpha = 1;
      rect(at(f), y - h - 6 - f * 26, 2, 2, flare);
    }
    ctx.globalAlpha = 1;
  }

  function drawAgent() {
    const x = W * (0.7 - 0.44 * ((Math.sin(time * 0.28) + 1) / 2));
    const y = seaY(AGENT_Y) + Math.sin(x / 17) * 7;
    const oar = Math.sin(time * 3) * 3;
    rect(x - 7, y, 15, 1, ink[3]);
    rect(x - 6, y + 1, 13, 2, ink[1]);
    rect(x - 1, y - 7, 3, 3, ink[3]);
    rect(x - 1, y - 4, 3, 4, ink[2]);
    rect(x - 5 + oar, y - 1, 3, 1, ink[2]);
    rect(x - 7 + oar, y + 2, 2, 1, ink[2]);
    rect(x + 6, y - 6, 1, 6, ink[2]);
    rect(x + 5, y - 8, 3, 3, lantern);
    ctx.globalAlpha = 0.5;
    for (let i = 0; i < 4; i++) rect(x + 5 + Math.sin(i + time * 3), y + 4 + i * 2, 3, 1, lantern);
    ctx.globalAlpha = 1;
  }

  /** Only the beam brings it out of the dark. */
  function drawSecret() {
    const { id, x, y } = state.secret;
    const sx = Math.round(x * W);
    const sy = seaY(y);
    if (!pointer || Math.hypot(pointer.x - sx, pointer.y - (sy - 4)) > FIND_RADIUS) return;
    const rows = SPRITES[id];
    const bob = Math.round(Math.sin(time * 1.4) * 1.2);
    rows.forEach((row, r) => {
      const water = r === rows.length - 1;
      for (let i = 0; i < row.length; i++) {
        if (row[i] === ".") continue;
        const colour = row[i] === "L" ? lantern : ink[Number(row[i])];
        rect(sx - row.length / 2 + i, sy - rows.length + r + (water ? 0 : bob), 1, 1, colour);
      }
    });
    state.onFound();
  }

  function drawBack() {
    if (!glx) return;
    const { gl, at } = glx;
    const now = new Date();
    const sky = skyAt(now.getHours() + now.getMinutes() / 60);
    const horizon = Math.round(H * HORIZON);
    // Kept right of the text and left of the lighthouse.
    const x = W * (0.51 + sky.across * 0.18);
    const y = sky.moon ? H * 0.15 : horizon - 6 - sky.up * horizon * 0.72;
    gl.uniform2f(at("size"), W, H);
    gl.uniform1f(at("horizon"), horizon);
    gl.uniform1f(at("t"), time);
    gl.uniform1f(at("day"), sky.day);
    gl.uniform1f(at("dusk"), sky.dusk);
    gl.uniform1f(at("night"), sky.night);
    gl.uniform1f(at("moon"), sky.moon ? 1 : 0);
    gl.uniform1f(at("beam"), 0.3 + 0.7 * sky.night);
    gl.uniform3f(at("orb"), x, y, sky.moon ? 9 : 11);
    gl.uniform2f(at("lamp"), lampX(), lampY());
    gl.uniform2f(at("aim"), Math.cos(angle), Math.sin(angle));
    gl.uniform2f(at("quiet"), state.quiet.width / scale, state.quiet.height / scale);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, front);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function draw(now: number) {
    if (dead || !W) return;
    const still = calm.matches;
    // A pause is not caught up on: the sea goes on from where it stopped.
    if (!still) time += Math.min(CALM_FRAME_MS * 1.5, now - last) / 1000;
    last = now;
    const to = pointer
      ? Math.atan2(pointer.y - lampY(), pointer.x - lampX())
      : Math.PI * (0.93 + 0.1 * Math.sin(time * 0.35));
    const turn = Math.atan2(Math.sin(to - angle), Math.cos(to - angle));
    angle += turn * (still ? 1 : 0.18);
    ctx.clearRect(0, 0, W, H);
    drawSecret();
    // Far to near, so a nearer boat covers one behind it, the agent's included.
    const things = state.boats.map((b) => ({
      y: BERTHS[b.berth].y as number,
      draw: () => drawBoat(b),
    }));
    if (state.agent()) things.push({ y: AGENT_Y, draw: drawAgent });
    for (const thing of things.sort((a, b) => a.y - b.y)) thing.draw();
    ctx.drawImage(rock, 0, 0);
    drawBack();
  }

  const isCalm = () => performance.now() - moved > CALM_AFTER_MS;
  // A minimized window still says it is visible and has focus; it is only a few pixels high.
  const running = () =>
    !calm.matches &&
    !document.hidden &&
    window.innerHeight > 100 &&
    (document.hasFocus() || state.agent());

  /** Draw once, and keep going for as long as there is a reason to. */
  function wake() {
    if (dead || raf || timer) return;
    raf = requestAnimationFrame((now) => {
      raf = 0;
      draw(now);
      // A timer between frames, not a frame callback that mostly does nothing:
      // asking for every frame keeps the compositor busy at 60 Hz.
      if (running()) {
        timer = window.setTimeout(
          () => {
            timer = 0;
            wake();
          },
          (isCalm() ? CALM_FRAME_MS : FRAME_MS) - 16,
        );
      }
    });
  }

  function readColours() {
    const css = getComputedStyle(document.documentElement);
    const get = (name: string) => css.getPropertyValue(name).trim();
    ink = ["base", "scene-1", "scene-2", "scene-3"].map((n) => get(`--color-${n}`));
    lantern = get("--color-scene-lamp");
    flare = get("--color-console-error");
    if (glx) {
      ink.forEach((hex, i) => {
        const n = Number.parseInt(hex.slice(1), 16);
        glx.gl.uniform3f(
          glx.at(`ink${i}`),
          (n >> 16) / 255,
          ((n >> 8) & 255) / 255,
          (n & 255) / 255,
        );
      });
    }
  }

  function resize() {
    const { width, height } = host.getBoundingClientRect();
    if (!width || !height) return;
    scale = sceneScale(width, height);
    W = Math.ceil(width / scale);
    H = Math.ceil(height / scale);
    for (const c of [back, front]) {
      c.width = W;
      c.height = H;
    }
    view.style.width = `${W * scale}px`;
    view.style.height = `${H * scale}px`;
    glx?.gl.viewport(0, 0, W, H);
    drawRock();
    // At once: setting the size cleared the canvases.
    draw(performance.now());
    wake();
  }

  const onMove = (e: PointerEvent) => {
    const r = host.getBoundingClientRect();
    pointer = { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
    // The next slow frame is too far off to follow the pointer.
    if (isCalm()) {
      clearTimeout(timer);
      timer = 0;
    }
    moved = performance.now();
    wake();
  };
  const onLeave = () => {
    pointer = null;
    wake();
  };

  readColours();
  const sizes = new ResizeObserver(resize);
  sizes.observe(host);
  const theme = new MutationObserver(() => {
    readColours();
    drawRock();
    wake();
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  host.addEventListener("pointermove", onMove);
  host.addEventListener("pointerleave", onLeave);
  window.addEventListener("focus", wake);
  document.addEventListener("visibilitychange", wake);
  calm.addEventListener("change", wake);

  return {
    set(patch) {
      Object.assign(state, patch);
      wake();
    },
    destroy() {
      dead = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      sizes.disconnect();
      theme.disconnect();
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
      calm.removeEventListener("change", wake);
      // Hands the GPU memory back now rather than at some later collection.
      glx?.gl.getExtension("WEBGL_lose_context")?.loseContext();
      view.remove();
    },
  };
}
