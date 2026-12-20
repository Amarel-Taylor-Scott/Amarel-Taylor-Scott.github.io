/**
 * PHAROS OPTICS 3D: Volumetric Fresnel Lighthouse & Storm Harbor Sim (lighthouse_optics_harbor_3d)
 * Pure 60fps WebGL2 (GLSL 300 es) 3D maritime optics & storm rescue simulator:
 * - Coastal basalt headland, breakwater pier, harbor sanctuary berth, and striped masonry lighthouse
 * - Rotating brass-and-crystal Fresnel catadioptric lens + aimable/focusable 3D volumetric light cone
 * - Real-time 3D Gerstner storm ocean waves with whitecap foam & Fresnel beam spotlight projection
 * - Razor reef hazards, solar-acoustic channel buoys, convoy vessels, 3D storm rain streaks, and
 *   articulated bioluminescent sky-leviathans gliding through upper clouds ("The Answering Light")
 * - WebAudio ocean surf swell, brass foghorn & glass-harmonica optics chords + deterministic AI Keeper
 */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function deepMerge(base, overlay) {
  if (!overlay || typeof overlay !== "object") return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const key of Object.keys(overlay)) {
    const val = overlay[key];
    if (val && typeof val === "object" && !Array.isArray(val) && base && typeof base[key] === "object") {
      out[key] = deepMerge(base[key], val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

function resolveGridCell(cartDoc, requestedCellId) {
  const targetId = requestedCellId || cartDoc.activeCell;
  const raw = cartDoc.cells[targetId];
  if (!raw) throw new Error(`Unknown grid cell: ${targetId}`);
  const merged = raw.inherits ? deepMerge(resolveGridCell(cartDoc, raw.inherits), raw) : deepMerge({}, raw);
  const bounds = cartDoc.parameterBounds || {};
  const clampTree = (obj) => {
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val && typeof val === "object" && !Array.isArray(val)) {
        clampTree(val);
      } else if (typeof val === "number" && bounds[key]) {
        obj[key] = clamp(val, bounds[key].min, bounds[key].max);
      }
    }
  };
  clampTree(merged);
  return merged;
}

class SeededRng {
  constructor(seed) {
    this.state = (seed >>> 0) || 1;
  }
  reset(seed) {
    this.state = (seed >>> 0) || 1;
  }
  next() {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(lo, hi) {
    return lo + (hi - lo) * this.next();
  }
}

function mat4Perspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0
  ]);
}

function mat4LookAt(eye, target, up) {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  let zlen = Math.hypot(zx, zy, zz) || 1;
  zx /= zlen; zy /= zlen; zz /= zlen;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  let xlen = Math.hypot(xx, xy, xz) || 1;
  xx /= xlen; xy /= xlen; xz /= xlen;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1
  ]);
}

function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

// 4-Wave Gerstner Storm Ocean Surface Evaluator (shared between CPU buoyancy & WebGL2 ocean mesh)
const GERSTNER_WAVES = [
  { dx: 0.86, dz: 0.51, amp: 0.44, k: 0.42, speed: 1.85, steep: 0.55 },
  { dx: 0.96, dz: -0.28, amp: 0.28, k: 0.68, speed: 2.35, steep: 0.48 },
  { dx: 0.45, dz: 0.89, amp: 0.19, k: 1.05, speed: 2.95, steep: 0.42 },
  { dx: -0.62, dz: 0.78, amp: 0.12, k: 1.65, speed: 3.60, steep: 0.35 }
];

function evalGerstnerOcean(x, z, t, swellScale = 1.0) {
  let ox = x, oy = 0, oz = z;
  let dHx = 0, dHz = 0, foamCrest = 0;
  for (let i = 0; i < GERSTNER_WAVES.length; i++) {
    const w = GERSTNER_WAVES[i];
    const a = w.amp * swellScale;
    const phase = w.k * (w.dx * x + w.dz * z) - w.speed * t;
    const s = Math.sin(phase);
    const c = Math.cos(phase);
    ox -= w.dx * a * w.steep * c;
    oz -= w.dz * a * w.steep * c;
    oy += a * s;
    dHx += w.dx * w.k * a * c;
    dHz += w.dz * w.k * a * c;
    if (s > 0.35) foamCrest += (s - 0.35) * (a / 0.44);
  }
  let nx = -dHx, ny = 1.0, nz = -dHz;
  const nl = Math.hypot(nx, ny, nz) || 1;
  return {
    x: ox,
    y: oy,
    z: oz,
    nx: nx / nl,
    ny: ny / nl,
    nz: nz / nl,
    foam: clamp(foamCrest * 0.78, 0, 1)
  };
}

class MaritimeOpticsAudio {
  constructor(cfg) {
    this.cfg = cfg;
    this.events = [];
    this.lastByType = new Map();
    this.ctx = null;
    this.noiseBuffer = null;
    this.surfGain = null;
    this.surfFilter = null;
    this.muted = false;
  }
  reset() {
    this.events.length = 0;
    this.lastByType.clear();
  }
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      this.ctx = new AudioCtx();
      const sr = this.ctx.sampleRate;
      const len = Math.floor(sr * 2.0);
      this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
      const ch = this.noiseBuffer.getChannelData(0);
      let s = 12289;
      let brown = 0;
      for (let i = 0; i < len; i++) {
        s = (s * 16807) % 2147483647;
        const white = (s / 1073741823.5) - 1;
        brown = (brown + 0.035 * white) / 1.035;
        ch[i] = clamp(brown * 2.6, -1, 1);
      }

      // Continuous storm ocean surf noise bed
      const surfSrc = this.ctx.createBufferSource();
      surfSrc.buffer = this.noiseBuffer;
      surfSrc.loop = true;
      this.surfFilter = this.ctx.createBiquadFilter();
      this.surfFilter.type = "lowpass";
      this.surfFilter.frequency.value = this.cfg.surfCutoffHz;
      this.surfGain = this.ctx.createGain();
      this.surfGain.gain.value = 0.0;
      surfSrc.connect(this.surfFilter);
      this.surfFilter.connect(this.surfGain);
      this.surfGain.connect(this.ctx.destination);
      surfSrc.start();
    } catch {
      this.ctx = null;
    }
  }
  updateSurfSwell(t, focus) {
    if (!this.ctx || !this.surfGain || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const swell = 0.5 + 0.5 * Math.sin(t * 0.75);
    const g = this.muted ? 0.0 : (0.025 + 0.028 * swell);
    this.surfGain.gain.setTargetAtTime(g, now, 0.12);
    this.surfFilter.frequency.setTargetAtTime(280 + 220 * swell + focus * 140, now, 0.12);
  }
  emit(type, intensity, elapsedSec) {
    const t = Number((elapsedSec || 0).toFixed(4));
    const norm = clamp(intensity !== undefined ? intensity : 0.85, 0.05, 1.0);
    const prev = this.lastByType.get(type);
    if (prev !== undefined && t - prev < this.cfg.minEventIntervalSec) return;
    this.lastByType.set(type, t);
    if (this.events.length >= this.cfg.eventCapacity) this.events.shift();
    this.events.push({ t, type, intensity: Number(norm.toFixed(3)) });
    this._playPatch(type, norm);
  }
  _playPatch(type, intensity) {
    if (this.muted || !this.ctx || this.ctx.state !== "running") return;
    const patch = this.cfg.patches && this.cfg.patches[type];
    if (!patch) return;
    const now = this.ctx.currentTime;
    const dur = patch.duration;
    const gainVal = this.cfg.masterGain * patch.gain * intensity;
    try {
      if (type === "shockwave") {
        // Deep brass maritime foghorn fifth dyad (Bb2 + F2)
        for (const mult of [1.0, 0.667]) {
          const osc = this.ctx.createOscillator();
          const flt = this.ctx.createBiquadFilter();
          const g = this.ctx.createGain();
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(patch.freqStart * mult, now);
          osc.frequency.exponentialRampToValueAtTime(patch.freqEnd * mult, now + dur);
          flt.type = "lowpass";
          flt.frequency.value = 460;
          g.gain.setValueAtTime(0.0001, now);
          g.gain.linearRampToValueAtTime(gainVal * 0.7, now + 0.08);
          g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
          osc.connect(flt);
          flt.connect(g);
          g.connect(this.ctx.destination);
          osc.start(now);
          osc.stop(now + dur + 0.03);
        }
        return;
      }

      // Glass-harmonica crystalline optical triad chord for buoy charge, ship berth & sky-leviathan harmony
      const intervals = (type === "wave_clear" || type === "gate") ? [1.0, 1.25, 1.5] : [1.0, 1.5];
      for (let k = 0; k < intervals.length; k++) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = patch.wave || "sine";
        osc.frequency.setValueAtTime(Math.max(30, patch.freqStart * intervals[k]), now);
        osc.frequency.exponentialRampToValueAtTime(Math.max(30, patch.freqEnd * intervals[k]), now + dur);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime((gainVal / intervals.length) * 1.15, now + 0.035);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur * (1.0 + k * 0.14));
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + dur * (1.05 + k * 0.14));
      }
    } catch {
      // Safe headless fallback
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

// Material IDs in PHAROS WebGL2 shader:
// 0.0 = 3D Gerstner Storm Ocean Surface (deep teal-indigo + whitecap foam + live Fresnel beam projection)
// 1.0 = Basalt Headland, Breakwater Mole & Razor Reef Rocks (wet dark basalt + surf splash rim)
// 2.0 = Lighthouse Tower Masonry (red-and-white horizontal daymark bands + stone shading)
// 3.0 = Brass & Crystal Fresnel Lens / Lantern / Harbor Sanctuary Gold
// 4.0 = Convoy Vessel Hull & Illuminated Cabin Superstructure
// 5.0 = Solar-Acoustic Channel Buoy (aux = charge 0..1: amber -> radiant emerald-cyan)
// 6.0 = Bioluminescent Sky-Leviathan (aux = answering harmony glow 0..1: indigo-teal -> luminous cyan-gold!)

const PHAROS_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in float a_aux;
layout(location = 3) in float a_matId;

uniform mat4 u_viewProj;
out vec3 v_worldPos;
out vec3 v_normal;
out float v_aux;
out float v_matId;

void main() {
  v_worldPos = a_pos;
  v_normal = a_normal;
  v_aux = a_aux;
  v_matId = a_matId;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
}
`;

const PHAROS_FS = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_normal;
in float v_aux;
in float v_matId;

uniform vec3 u_camPos;
uniform vec3 u_beamOrigin;
uniform vec3 u_beamDir;
uniform float u_beamCosOuter;
uniform float u_beamCosInner;
uniform float u_beamPower;
uniform float u_time;

out vec4 fragColor;

float computeFresnelSpot(vec3 worldPos, out float distOut) {
  vec3 toP = worldPos - u_beamOrigin;
  float d = length(toP);
  distOut = d;
  if (d < 0.2) return 1.0;
  vec3 dir = toP / d;
  float c = dot(dir, u_beamDir);
  float cone = smoothstep(u_beamCosOuter, u_beamCosInner, c);
  float atten = 1.0 / (1.0 + 0.0022 * d * d);
  return cone * atten * u_beamPower;
}

void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);
  // Moonlit storm key light + sky ambient + harbor warm fill
  vec3 moonDir = normalize(vec3(0.45, 0.72, -0.52));
  float ndl = max(dot(N, moonDir), 0.0);
  vec3 H = normalize(moonDir + V);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);

  float beamDist = 1.0;
  float spot = computeFresnelSpot(v_worldPos, beamDist);
  vec3 beamTint = mix(vec3(1.0, 0.90, 0.56), vec3(0.46, 0.95, 1.0), 0.35);

  vec3 col = vec3(0.1);

  if (v_matId < 0.5) {
    // 0: 3D Gerstner Storm Ocean Waves
    float foam = clamp(v_aux, 0.0, 1.0);
    vec3 deepSea = vec3(0.03, 0.11, 0.22);
    vec3 shallowTeal = vec3(0.06, 0.34, 0.46);
    vec3 baseSea = mix(deepSea, shallowTeal, clamp(v_worldPos.y * 0.55 + 0.45, 0.0, 1.0));
    float moonSpec = pow(max(dot(N, H), 0.0), 46.0) * 0.75;
    col = baseSea * (0.48 + 0.65 * ndl) + vec3(0.55, 0.80, 1.0) * moonSpec;
    col += vec3(0.18, 0.56, 0.78) * fresnel * 0.48;
    // Whitecap storm crest foam
    col = mix(col, vec3(0.84, 0.95, 1.0), foam * 0.68);
    // Volumetric Fresnel lighthouse beam illuminating ocean waves & caustic sparkles!
    vec3 Lbeam = normalize(u_beamOrigin - v_worldPos);
    vec3 Hbeam = normalize(Lbeam + V);
    float beamSpec = pow(max(dot(N, Hbeam), 0.0), 28.0);
    col += beamTint * spot * (0.58 + 0.95 * beamSpec + foam * 0.45);
  } else if (v_matId < 1.5) {
    // 1: Basalt Headland, Breakwater Pier & Razor Reefs (v_aux = charted glow on reefs)
    vec3 rock = mix(vec3(0.12, 0.15, 0.20), vec3(0.22, 0.27, 0.33), clamp(N.y, 0.0, 1.0));
    // Wet surf foam skirt near waterline (y < 0.55)
    float surfRim = 1.0 - smoothstep(0.05, 0.65, abs(v_worldPos.y));
    rock = mix(rock, vec3(0.76, 0.90, 0.98), surfRim * 0.38);
    float wetSpec = pow(max(dot(N, H), 0.0), 24.0) * 0.35;
    col = rock * (0.46 + 0.62 * ndl) + vec3(0.65, 0.82, 1.0) * wetSpec;
    // Charted reef hazard beacon outline when swept by Fresnel beam
    col += vec3(1.0, 0.42, 0.22) * clamp(v_aux, 0.0, 1.0) * (0.42 + 0.18 * sin(u_time * 7.0));
    col += beamTint * spot * 0.72;
  } else if (v_matId < 2.5) {
    // 2: Striped Stone Lighthouse Tower (red & crisp warm-white daymark bands)
    float stripe = mod(floor((v_worldPos.y - 2.2) * 0.82), 2.0);
    vec3 masonry = mix(vec3(0.92, 0.93, 0.95), vec3(0.84, 0.22, 0.18), stripe);
    col = masonry * (0.48 + 0.62 * ndl) + vec3(1.0, 0.86, 0.58) * fresnel * 0.24;
    // Warm spill downward from lantern cupola
    float lanternSpill = smoothstep(5.5, 9.0, v_worldPos.y);
    col += vec3(1.0, 0.85, 0.45) * lanternSpill * 0.35;
  } else if (v_matId < 3.5) {
    // 3: Rotating Brass-and-Crystal Fresnel Bullseye Lens & Harbor Sanctuary Beacons
    vec3 crystal = mix(vec3(1.0, 0.78, 0.24), vec3(0.75, 0.98, 1.0), clamp(v_aux, 0.0, 1.0));
    float spec = pow(max(dot(N, H), 0.0), 48.0);
    col = crystal * (0.85 + 0.35 * ndl) + vec3(1.0, 0.99, 0.92) * (0.45 + spec * 0.8);
  } else if (v_matId < 4.5) {
    // 4: Convoy Rescue Vessel Hull & Illuminated Bridge
    vec3 hull = mix(vec3(0.18, 0.34, 0.52), vec3(0.94, 0.62, 0.18), step(0.5, v_aux));
    float spec = pow(max(dot(N, H), 0.0), 32.0) * 0.45;
    col = hull * (0.50 + 0.58 * ndl) + vec3(0.85, 0.95, 1.0) * spec;
    col += beamTint * spot * 0.75;
    col += vec3(1.0, 0.86, 0.52) * step(0.8, v_aux) * 0.55; // Lit wheelhouse cabin windows
  } else if (v_matId < 5.5) {
    // 5: Solar-Acoustic Channel Buoy (v_aux = charge 0..1)
    float charge = clamp(v_aux, 0.0, 1.0);
    vec3 uncharged = vec3(0.88, 0.48, 0.14);
    vec3 charged = vec3(0.16, 0.98, 0.76);
    vec3 buoyCol = mix(uncharged, charged, charge);
    col = buoyCol * (0.55 + 0.50 * ndl) + charged * charge * (0.52 + 0.16 * sin(u_time * 8.0));
    col += beamTint * spot * 0.65;
  } else {
    // 6: Bioluminescent Sky-Leviathan ("The Answering Light")
    float harmony = clamp(v_aux, 0.0, 1.0);
    vec3 bodyCol = mix(vec3(0.12, 0.28, 0.52), vec3(0.18, 0.86, 0.98), 0.45 + 0.45 * harmony);
    float bioWave = 0.5 + 0.5 * sin(v_worldPos.x * 1.1 + v_worldPos.z * 0.8 - u_time * 4.2);
    vec3 answerGlow = mix(vec3(0.22, 0.92, 1.0), vec3(1.0, 0.86, 0.38), harmony) * bioWave;
    col = bodyCol * (0.52 + 0.55 * ndl) + answerGlow * (0.38 + 0.72 * harmony);
    col += vec3(0.58, 0.96, 1.0) * fresnel * (0.55 + 0.45 * harmony);
    col += beamTint * spot * 0.65;
  }

  // Atmospheric maritime storm distance perspective haze (subtle moonlit slate-blue)
  float camDist = length(u_camPos - v_worldPos);
  float fog = clamp((camDist - 24.0) / 58.0, 0.0, 0.52);
  vec3 horizonFog = vec3(0.055, 0.115, 0.215);
  col = mix(col, horizonFog, fog);

  fragColor = vec4(col, 1.0);
}
`;

const VOL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec4 a_color;

uniform mat4 u_viewProj;
uniform float u_pointSize;
out vec4 v_color;

void main() {
  v_color = a_color;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
  gl_PointSize = u_pointSize / max(1.1, gl_Position.w * 0.13);
}
`;

const VOL_FS = `#version 300 es
precision highp float;
in vec4 v_color;
uniform int u_isPoint;
out vec4 fragColor;

void main() {
  if (u_isPoint == 1) {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(uv, uv);
    if (r2 > 1.0) discard;
    float glow = exp(-r2 * 2.4);
    fragColor = vec4(v_color.rgb * (0.85 + 0.6 * glow), v_color.a * glow);
  } else {
    fragColor = v_color;
  }
}
`;

function compileProgram(gl, vsSrc, fsSrc) {
  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`Shader compile error: ${log}`);
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`Program link error: ${log}`);
  }
  return prog;
}

class SolidMeshCursor {
  constructor(capacityFloats) {
    this.buf = new Float32Array(capacityFloats);
    this.idx = 0;
  }
  reset() {
    this.idx = 0;
  }
  vertCount() {
    return (this.idx / 8) | 0;
  }
  pushVert(x, y, z, nx, ny, nz, aux, matId) {
    const b = this.buf;
    const i = this.idx;
    if (i + 8 > b.length) return;
    b[i] = x; b[i + 1] = y; b[i + 2] = z;
    b[i + 3] = nx; b[i + 4] = ny; b[i + 5] = nz;
    b[i + 6] = aux; b[i + 7] = matId;
    this.idx = i + 8;
  }
  pushTriFlat(p0, p1, p2, aux, matId) {
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    this.pushVert(p0[0], p0[1], p0[2], nx, ny, nz, aux, matId);
    this.pushVert(p1[0], p1[1], p1[2], nx, ny, nz, aux, matId);
    this.pushVert(p2[0], p2[1], p2[2], nx, ny, nz, aux, matId);
  }
  pushQuadFlat(p0, p1, p2, p3, aux, matId) {
    this.pushTriFlat(p0, p1, p2, aux, matId);
    this.pushTriFlat(p0, p2, p3, aux, matId);
  }
  pushCylinder(cx, y0, cz, r0, r1, h, sides, aux, matId, capTop = true) {
    const y1 = y0 + h;
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2;
      const a1 = ((i + 1) / sides) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const p00 = [cx + c0 * r0, y0, cz + s0 * r0];
      const p10 = [cx + c1 * r0, y0, cz + s1 * r0];
      const p11 = [cx + c1 * r1, y1, cz + s1 * r1];
      const p01 = [cx + c0 * r1, y1, cz + s0 * r1];
      this.pushQuadFlat(p00, p01, p11, p10, aux, matId);
      if (capTop && r1 > 0.01) {
        this.pushTriFlat([cx, y1, cz], p01, p11, aux, matId);
      }
    }
  }
  pushBoxOriented(cx, cy, cz, yaw, hx, hy, hz, aux, matId) {
    const ca = Math.cos(yaw), sa = Math.sin(yaw);
    const xf = (lx, ly, lz) => [
      cx + lx * ca - lz * sa,
      cy + ly,
      cz + lx * sa + lz * ca
    ];
    const p000 = xf(-hx, -hy, -hz), p100 = xf(hx, -hy, -hz);
    const p101 = xf(hx, -hy, hz), p001 = xf(-hx, -hy, hz);
    const p010 = xf(-hx, hy, -hz), p110 = xf(hx, hy, -hz);
    const p111 = xf(hx, hy, hz), p011 = xf(-hx, hy, hz);
    this.pushQuadFlat(p001, p101, p111, p011, aux, matId);
    this.pushQuadFlat(p100, p000, p010, p110, aux, matId);
    this.pushQuadFlat(p101, p100, p110, p111, aux, matId);
    this.pushQuadFlat(p000, p001, p011, p010, aux, matId);
    this.pushQuadFlat(p011, p111, p110, p010, aux, matId);
  }
}

class ColorPrimCursor {
  constructor(capacityFloats) {
    this.buf = new Float32Array(capacityFloats);
    this.idx = 0;
  }
  reset() {
    this.idx = 0;
  }
  vertCount() {
    return (this.idx / 7) | 0;
  }
  pushVert(x, y, z, r, g, b, a) {
    const arr = this.buf;
    const i = this.idx;
    if (i + 7 > arr.length) return;
    arr[i] = x; arr[i + 1] = y; arr[i + 2] = z;
    arr[i + 3] = r; arr[i + 4] = g; arr[i + 5] = b; arr[i + 6] = a;
    this.idx = i + 7;
  }
  pushPoint(x, y, z, r, g, b, a) {
    this.pushVert(x, y, z, r, g, b, a);
  }
  pushLine(x0, y0, z0, x1, y1, z1, r, g, b, a) {
    this.pushVert(x0, y0, z0, r, g, b, a);
    this.pushVert(x1, y1, z1, r, g, b, a);
  }
  pushTriColor(p0, c0, p1, c1, p2, c2) {
    this.pushVert(p0[0], p0[1], p0[2], c0[0], c0[1], c0[2], c0[3]);
    this.pushVert(p1[0], p1[1], p1[2], c1[0], c1[1], c1[2], c1[3]);
    this.pushVert(p2[0], p2[1], p2[2], c2[0], c2[1], c2[2], c2[3]);
  }
}

class PharosOpticsRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: true,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance"
    });
    if (!gl) throw new Error("WebGL2 not available");
    this.gl = gl;
    this.webglErrorCount = 0;
    this.lastDrawCalls = 0;

    this.solidProg = compileProgram(gl, PHAROS_VS, PHAROS_FS);
    this.volProg = compileProgram(gl, VOL_VS, VOL_FS);

    this.uSolid = {
      viewProj: gl.getUniformLocation(this.solidProg, "u_viewProj"),
      camPos: gl.getUniformLocation(this.solidProg, "u_camPos"),
      beamOrigin: gl.getUniformLocation(this.solidProg, "u_beamOrigin"),
      beamDir: gl.getUniformLocation(this.solidProg, "u_beamDir"),
      beamCosOuter: gl.getUniformLocation(this.solidProg, "u_beamCosOuter"),
      beamCosInner: gl.getUniformLocation(this.solidProg, "u_beamCosInner"),
      beamPower: gl.getUniformLocation(this.solidProg, "u_beamPower"),
      time: gl.getUniformLocation(this.solidProg, "u_time")
    };
    this.uVol = {
      viewProj: gl.getUniformLocation(this.volProg, "u_viewProj"),
      pointSize: gl.getUniformLocation(this.volProg, "u_pointSize"),
      isPoint: gl.getUniformLocation(this.volProg, "u_isPoint")
    };

    this.solidVao = gl.createVertexArray();
    this.solidBuf = gl.createBuffer();
    gl.bindVertexArray(this.solidVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.solidBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 32, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 32, 28);

    this.volVao = gl.createVertexArray();
    this.volBuf = gl.createBuffer();
    gl.bindVertexArray(this.volVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.volBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
  }

  render(state, checkErr) {
    const gl = this.gl;
    let dc = 0;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.032, 0.072, 0.148, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    // 1. Opaque 3D Scene: Gerstner Ocean, Headland, Lighthouse, Fresnel Lens, Reefs, Buoys, Convoy Ships, Sky-Leviathans
    if (state.solidCursor.vertCount() > 0) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.useProgram(this.solidProg);
      gl.uniformMatrix4fv(this.uSolid.viewProj, false, state.viewProj);
      gl.uniform3fv(this.uSolid.camPos, state.camPos);
      gl.uniform3fv(this.uSolid.beamOrigin, state.beamOrigin);
      gl.uniform3fv(this.uSolid.beamDir, state.beamDir);
      gl.uniform1f(this.uSolid.beamCosOuter, state.beamCosOuter);
      gl.uniform1f(this.uSolid.beamCosInner, state.beamCosInner);
      gl.uniform1f(this.uSolid.beamPower, state.beamPower);
      gl.uniform1f(this.uSolid.time, state.time);

      gl.bindVertexArray(this.solidVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.solidBuf);
      gl.bufferData(gl.ARRAY_BUFFER, state.solidCursor.buf.subarray(0, state.solidCursor.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, state.solidCursor.vertCount());
      dc++;
    }

    // 2. Additive Volumetric Fresnel Light Beam Cone Shells
    if (state.coneCursor.vertCount() > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
      gl.useProgram(this.volProg);
      gl.uniformMatrix4fv(this.uVol.viewProj, false, state.viewProj);
      gl.uniform1f(this.uVol.pointSize, 1.0);
      gl.uniform1i(this.uVol.isPoint, 0);

      gl.bindVertexArray(this.volVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.volBuf);
      gl.bufferData(gl.ARRAY_BUFFER, state.coneCursor.buf.subarray(0, state.coneCursor.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, state.coneCursor.vertCount());
      dc++;
    }

    // 3. 3D Falling Storm Rain Streaks, Reef Surf Rings, Ship Wake Lines & Foghorn Acoustic Rings
    if (state.lineCursor.vertCount() > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
      gl.useProgram(this.volProg);
      gl.uniformMatrix4fv(this.uVol.viewProj, false, state.viewProj);
      gl.uniform1f(this.uVol.pointSize, 1.0);
      gl.uniform1i(this.uVol.isPoint, 0);

      gl.bindVertexArray(this.volVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.volBuf);
      gl.bufferData(gl.ARRAY_BUFFER, state.lineCursor.buf.subarray(0, state.lineCursor.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINES, 0, state.lineCursor.vertCount());
      dc++;
    }

    // 4. Additive Bioluminescent Spores, Lantern Halo, Harbor Lights & Starry Cloud Breaks
    if (state.pointCursor.vertCount() > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
      gl.useProgram(this.volProg);
      gl.uniformMatrix4fv(this.uVol.viewProj, false, state.viewProj);
      gl.uniform1f(this.uVol.pointSize, 22.0);
      gl.uniform1i(this.uVol.isPoint, 1);

      gl.bindVertexArray(this.volVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.volBuf);
      gl.bufferData(gl.ARRAY_BUFFER, state.pointCursor.buf.subarray(0, state.pointCursor.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.POINTS, 0, state.pointCursor.vertCount());
      dc++;
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    this.lastDrawCalls = dc;

    if (checkErr) {
      const err = gl.getError();
      if (err !== gl.NO_ERROR) this.webglErrorCount++;
    }
  }
}

async function bootPharosOptics() {
  const resp = await fetch("./cartridge.json");
  const cartDoc = await resp.json();
  const params = new URLSearchParams(window.location.search);
  const cell = resolveGridCell(cartDoc, params.get("cell"));

  const glCanvas = document.getElementById("gl-canvas");
  const stageCanvas = document.getElementById("stage-canvas");
  glCanvas.width = cell.display.canvasWidth;
  glCanvas.height = cell.display.canvasHeight;
  stageCanvas.width = cell.display.canvasWidth;
  stageCanvas.height = cell.display.canvasHeight;
  const stageCtx = stageCanvas.getContext("2d");

  const renderer = new PharosOpticsRenderer(glCanvas);
  const audio = new MaritimeOpticsAudio(cell.audio);

  const initialSeed = Number(params.get("seed")) || cell.timing.defaultSeed;
  const autoParam = params.get("autopilot");
  const startAutopilot = autoParam === "1" || autoParam === "true";

  const solidCursor = new SolidMeshCursor(340000);
  const coneCursor = new ColorPrimCursor(48000);
  const lineCursor = new ColorPrimCursor(84000);
  const pointCursor = new ColorPrimCursor(32000);

  const lh = cell.lighthouse;
  const lanternCenter = [
    lh.posX,
    lh.headlandTopY + lh.towerHeight + lh.lanternHeight * 0.52,
    lh.posZ
  ];

  // Precompute storm rain streaks & upper cloud-break stars
  const rngBg = new SeededRng(initialSeed);
  const rainDrops = [];
  for (let i = 0; i < cell.ocean.rainStreakCount; i++) {
    rainDrops.push({
      x: rngBg.range(cell.ocean.minX, cell.ocean.maxX),
      y: rngBg.range(0.5, 16.5),
      z: rngBg.range(cell.ocean.minZ, cell.ocean.maxZ),
      speed: rngBg.range(11.5, 17.5)
    });
  }
  const skyStars = [];
  for (let i = 0; i < cell.ocean.cloudStarCount; i++) {
    const az = rngBg.range(-1.9, 1.9);
    const dist = rngBg.range(42, 68);
    skyStars.push({
      x: Math.sin(az) * dist,
      y: rngBg.range(13.5, 29.0),
      z: Math.cos(az) * dist - 6.0,
      a: rngBg.range(0.25, 0.78),
      warm: rngBg.next() > 0.7
    });
  }

  //Scratch ocean vertex grid
  const oCols = cell.ocean.oceanCols;
  const oRows = cell.ocean.oceanRows;
  const oceanGrid = new Array((oCols + 1) * (oRows + 1));

  const sim = {
    seed: initialSeed,
    rng: new SeededRng(initialSeed),
    autopilot: startAutopilot,
    elapsedSec: 0,
    frame: 0,
    fps: cell.timing.fixedStepHz,
    score: 0,

    // Fresnel Lens & Volumetric Beam Aim
    beamAzDeg: 18.0, // 0 deg points seaward along +X / +Z diagonal channel
    beamElDeg: -11.5,
    beamFocus: cell.optics.defaultFocus, // 0 = Wide Fog Sweep, 1 = Focused Catadioptric Beacon Lock
    lensAngleRad: 0,
    foghornTimer: 0,
    foghornRingPhase: -1,
    calmSeaBonusSec: 0,

    // Harbor Entities
    reefs: [],
    buoys: [],
    ships: [],
    leviathans: [],
    shipsBerthed: 0,
    reefsChartedCount: 0,
    buoysChargedCount: 0,
    leviathanHarmonies: 0,
    status: "SWEEPING_FAIRWAY",

    // Camera
    camAzimuth: cell.camera.autoAzimuthBaseRad,
    camElev: 0.34
  };

  // UI Elements
  const slAz = document.getElementById("sl-az");
  const slEl = document.getElementById("sl-el");
  const slFocus = document.getElementById("sl-focus");
  const btnFocus = document.getElementById("btn-focus");
  const btnHorn = document.getElementById("btn-horn");
  const btnSky = document.getElementById("btn-sky");
  const btnAuto = document.getElementById("btn-auto");
  const btnAudio = document.getElementById("btn-audio");

  function syncUiControls() {
    if (slAz) slAz.value = sim.beamAzDeg.toFixed(0);
    if (slEl) slEl.value = sim.beamElDeg.toFixed(1);
    if (slFocus) slFocus.value = sim.beamFocus.toFixed(2);
    if (btnFocus) {
      const locked = sim.beamFocus >= 0.6;
      btnFocus.classList.toggle("active", locked);
      btnFocus.textContent = locked ? "BEACON LOCK [F]" : "WIDE SWEEP [F]";
    }
    if (btnAuto) btnAuto.classList.toggle("active", sim.autopilot);
    if (btnAudio) {
      btnAudio.classList.toggle("active", !audio.muted);
      btnAudio.textContent = audio.muted ? "MUTED [M]" : "AUDIO [M]";
    }
  }

  function spawnShip(slotIdx, rng, staggered = false) {
    const startX = staggered ? lerp(8.5, 22.0, slotIdx / Math.max(1, cell.convoy.shipCount - 1)) : rng.range(19.5, 23.5);
    const startZ = rng.range(3.5, 14.5) - slotIdx * 2.4;
    return {
      id: slotIdx,
      x: startX,
      z: startZ,
      yaw: Math.PI + 0.35,
      speed: cell.convoy.shipBaseSpeed * rng.range(0.92, 1.12),
      illuminated: 0,
      guidedTimer: 0,
      wake: []
    };
  }

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || cell.timing.defaultSeed;
    sim.rng.reset(sim.seed);
    sim.elapsedSec = 0;
    sim.frame = 0;
    sim.score = 0;
    sim.beamAzDeg = 16.0;
    sim.beamElDeg = -11.5;
    sim.beamFocus = cell.optics.defaultFocus;
    sim.lensAngleRad = 0;
    sim.foghornTimer = 0;
    sim.foghornRingPhase = -1;
    sim.calmSeaBonusSec = 0;
    sim.shipsBerthed = 0;
    sim.reefsChartedCount = 0;
    sim.buoysChargedCount = 0;
    sim.leviathanHarmonies = 0;
    sim.status = "SWEEPING_FAIRWAY";

    // 4 Jagged Razor-Reef Hazards flanking the storm channel
    sim.reefs = [
      { x: 3.4, z: 3.2, radius: 1.35, height: 1.45, charted: 0, rewarded: false },
      { x: 8.8, z: -2.4, radius: 1.45, height: 1.60, charted: 0, rewarded: false },
      { x: 13.6, z: 7.4, radius: 1.50, height: 1.55, charted: 0, rewarded: false },
      { x: 1.2, z: 8.4, radius: 1.30, height: 1.35, charted: 0, rewarded: false }
    ];

    // 4 Solar-Acoustic Channel Buoys defining the safe fairway curve into the harbor berth
    sim.buoys = [
      { x: 15.2, z: 3.4, charge: 0.25, fullRewarded: false },
      { x: 9.6, z: 1.8, charge: 0.20, fullRewarded: false },
      { x: 4.2, z: -1.6, charge: 0.30, fullRewarded: false },
      { x: -0.4, z: -4.8, charge: 0.35, fullRewarded: false }
    ];

    sim.ships = [];
    for (let i = 0; i < cell.convoy.shipCount; i++) {
      sim.ships.push(spawnShip(i, sim.rng, true));
    }

    // 2 Graceful Bioluminescent Sky-Leviathans gliding through the upper storm clouds
    sim.leviathans = [];
    for (let i = 0; i < cell.leviathans.count; i++) {
      sim.leviathans.push({
        phase: i * Math.PI + 0.4,
        altY: cell.leviathans.altitudeBaseY + i * 2.1,
        harmony: 0.25,
        cooldown: 0,
        x: 0,
        y: cell.leviathans.altitudeBaseY,
        z: 0,
        yaw: 0
      });
    }

    audio.reset();
    syncUiControls();
  }

  function getBeamVector() {
    // Azimuth 0 points toward harbor fairway (+X = cos, +Z = sin relative to seaward axis +0.32 rad)
    const baseSeawardRad = 0.28;
    const az = baseSeawardRad + (sim.beamAzDeg * Math.PI) / 180;
    const el = (sim.beamElDeg * Math.PI) / 180;
    const ce = Math.cos(el);
    return [
      Math.cos(az) * ce,
      Math.sin(el),
      Math.sin(az) * ce
    ];
  }

  function aimBeamTowardWorldPoint(tx, ty, tz, dt, rate = 4.2) {
    const dx = tx - lanternCenter[0];
    const dy = ty - lanternCenter[1];
    const dz = tz - lanternCenter[2];
    const horiz = Math.hypot(dx, dz) || 1;
    const targetAzRad = Math.atan2(dz, dx) - 0.28;
    const targetAzDeg = clamp((targetAzRad * 180) / Math.PI, -65, 75);
    const targetElDeg = clamp((Math.atan2(dy, horiz) * 180) / Math.PI, -28, 28);
    sim.beamAzDeg = lerp(sim.beamAzDeg, targetAzDeg, clamp(dt * rate, 0, 1));
    sim.beamElDeg = lerp(sim.beamElDeg, targetElDeg, clamp(dt * rate, 0, 1));
  }

  function triggerFoghornChord() {
    if (sim.foghornTimer > 0) return;
    sim.foghornTimer = cell.optics.foghornCooldownSec;
    sim.foghornRingPhase = 0.01;
    audio.emit("shockwave", 0.95, sim.elapsedSec);
    // Acoustic boost gently tops up nearby buoys & alerts convoy vessels
    for (const b of sim.buoys) {
      b.charge = clamp(b.charge + 0.18, 0, 1);
    }
    for (const lv of sim.leviathans) {
      lv.harmony = clamp(lv.harmony + 0.35, 0, 1);
    }
  }

  function updateAutopilot(dt) {
    // Intelligent Keeper AI Pilot:
    // Cycles smoothly across: (1) Charting dark reefs with wide sweep, (2) Focusing beacon lock onto uncharged buoys,
    // (3) Guiding incoming convoy ships near reefs, and (4) Answering passing Sky-Leviathans overhead!
    const cyclePhase = sim.elapsedSec % 11.0;

    // Periodic maritime foghorn chord
    if (sim.foghornTimer <= 0 && (Math.floor(sim.elapsedSec) % 7 === 2)) {
      triggerFoghornChord();
    }

    if (cyclePhase > 8.6 && sim.leviathans.length > 0) {
      // Elevate Fresnel beam to harmonize with the nearest Sky-Leviathan ("The Answering Light"!)
      const lv = sim.leviathans[0];
      aimBeamTowardWorldPoint(lv.x, lv.y, lv.z, dt, 3.8);
      sim.beamFocus = lerp(sim.beamFocus, 0.78, clamp(dt * 3.0, 0, 1));
      sim.status = "ANSWERING_SKY_LEVIATHAN";
    } else {
      // Priority 1: Uncharted reefs
      const darkReef = sim.reefs.find((r) => r.charted < 0.85);
      // Priority 2: Low-charge fairway buoy
      let lowBuoy = null;
      let minCharge = 0.82;
      for (const b of sim.buoys) {
        if (b.charge < minCharge) {
          minCharge = b.charge;
          lowBuoy = b;
        }
      }

      if (darkReef && cyclePhase < 3.4) {
        aimBeamTowardWorldPoint(darkReef.x, 0.4, darkReef.z, dt, 4.4);
        sim.beamFocus = lerp(sim.beamFocus, 0.22, clamp(dt * 3.5, 0, 1)); // Wide fog-piercing sweep
        sim.status = "CHARTING_REEF_HAZARDS";
      } else if (lowBuoy) {
        aimBeamTowardWorldPoint(lowBuoy.x, 0.5, lowBuoy.z, dt, 4.6);
        sim.beamFocus = lerp(sim.beamFocus, 0.88, clamp(dt * 3.8, 0, 1)); // Focused catadioptric charge lock!
        sim.status = "CHARGING_SOLAR_BUOY";
      } else if (sim.ships.length > 0) {
        // Track closest incoming vessel to guide it into the harbor berth
        let leadShip = sim.ships[0];
        let bestDist = 999;
        for (const sh of sim.ships) {
          const d = Math.hypot(sh.x - lh.berthX, sh.z - lh.berthZ);
          if (d < bestDist) {
            bestDist = d;
            leadShip = sh;
          }
        }
        aimBeamTowardWorldPoint(leadShip.x, 0.6, leadShip.z, dt, 4.0);
        sim.beamFocus = lerp(sim.beamFocus, 0.65, clamp(dt * 3.0, 0, 1));
        sim.status = "GUIDING_CONVOY_TO_BERTH";
      }
    }
    syncUiControls();
  }

  function beamHitFactor(wx, wy, wz, halfAngleRad) {
    const bDir = getBeamVector();
    const dx = wx - lanternCenter[0];
    const dy = wy - lanternCenter[1];
    const dz = wz - lanternCenter[2];
    const dist = Math.hypot(dx, dy, dz) || 1;
    if (dist > cell.optics.beamLength * 1.15) return 0;
    const dot = (dx * bDir[0] + dy * bDir[1] + dz * bDir[2]) / dist;
    const cosOuter = Math.cos(halfAngleRad * 1.18);
    const cosInner = Math.cos(halfAngleRad * 0.45);
    return smoothstep(cosOuter, cosInner, dot);
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    sim.lensAngleRad = (sim.lensAngleRad + dt * cell.optics.lensSpinRadPerSec) % (Math.PI * 2);
    if (sim.foghornTimer > 0) sim.foghornTimer = Math.max(0, sim.foghornTimer - dt);
    if (sim.calmSeaBonusSec > 0) sim.calmSeaBonusSec = Math.max(0, sim.calmSeaBonusSec - dt);
    if (sim.foghornRingPhase >= 0) {
      sim.foghornRingPhase += dt * 0.85;
      if (sim.foghornRingPhase > 1.0) sim.foghornRingPhase = -1;
    }

    if (sim.autopilot) {
      updateAutopilot(dt);
    }

    const halfAngleDeg = lerp(cell.optics.wideHalfAngleDeg, cell.optics.focusedHalfAngleDeg, sim.beamFocus);
    const halfAngleRad = (halfAngleDeg * Math.PI) / 180;
    const focusBoost = lerp(1.0, 2.25, sim.beamFocus);

    // 1. Update Sky-Leviathans gliding gracefully through the upper clouds
    for (let i = 0; i < sim.leviathans.length; i++) {
      const lv = sim.leviathans[i];
      lv.phase += dt * cell.leviathans.glideSpeed * (i === 0 ? 1.0 : -0.86);
      const rx = cell.leviathans.orbitRadiusX;
      const rz = cell.leviathans.orbitRadiusZ;
      const nx = 4.0 + Math.cos(lv.phase) * rx;
      const nz = 2.0 + Math.sin(lv.phase * 1.25) * rz;
      const ny = lv.altY + Math.sin(sim.elapsedSec * 0.7 + i * 2.0) * 0.85;
      lv.yaw = Math.atan2(nz - lv.z, nx - lv.x);
      lv.x = nx; lv.y = ny; lv.z = nz;
      if (lv.cooldown > 0) lv.cooldown = Math.max(0, lv.cooldown - dt);

      const hit = beamHitFactor(lv.x, lv.y, lv.z, halfAngleRad * 1.35);
      if (hit > 0.15) {
        lv.harmony = clamp(lv.harmony + dt * 0.95 * hit * focusBoost, 0, 1);
        if (lv.harmony >= 0.96 && lv.cooldown <= 0) {
          lv.cooldown = 5.5;
          sim.leviathanHarmonies++;
          sim.calmSeaBonusSec = 5.0;
          sim.score += cell.leviathans.harmonyBonusScore;
          audio.emit("wave_clear", 1.0, sim.elapsedSec);
        }
      } else {
        lv.harmony = clamp(lv.harmony - dt * 0.08, 0.22, 1);
      }
    }

    // 2. Update Razor Reefs charting
    let chartedN = 0;
    for (const rf of sim.reefs) {
      const hit = beamHitFactor(rf.x, 0.4, rf.z, halfAngleRad);
      if (hit > 0.12) {
        rf.charted = clamp(rf.charted + dt * cell.optics.reefChartRate * hit, 0, 1);
        if (rf.charted >= 0.92 && !rf.rewarded) {
          rf.rewarded = true;
          sim.score += cell.convoy.reefChartBonusScore;
          audio.emit("boost", 0.85, sim.elapsedSec);
        }
      } else {
        rf.charted = clamp(rf.charted - dt * 0.018, 0, 1);
      }
      if (rf.charted >= 0.6) chartedN++;
    }
    sim.reefsChartedCount = chartedN;

    // 3. Update Solar-Acoustic Channel Buoys
    let chargedN = 0;
    for (const b of sim.buoys) {
      const hit = beamHitFactor(b.x, 0.5, b.z, halfAngleRad);
      if (hit > 0.12) {
        b.charge = clamp(b.charge + dt * cell.optics.buoyChargeRate * hit * focusBoost, 0, 1);
        if (b.charge >= 0.98 && !b.fullRewarded) {
          b.fullRewarded = true;
          sim.score += cell.convoy.buoyFullBonusScore;
          audio.emit("pickup", 0.92, sim.elapsedSec);
        }
      } else {
        b.charge = clamp(b.charge - dt * cell.optics.buoyDecayRate, 0.08, 1);
        if (b.charge < 0.55) b.fullRewarded = false;
      }
      if (b.charge >= 0.6) chargedN++;
    }
    sim.buoysChargedCount = chargedN;

    // 4. Update Convoy Vessels navigating toward Harbor Sanctuary Berth
    const driftScale = sim.calmSeaBonusSec > 0 ? 0.25 : 1.0;
    for (let i = 0; i < sim.ships.length; i++) {
      const sh = sim.ships[i];
      const hit = beamHitFactor(sh.x, 0.6, sh.z, halfAngleRad);
      sh.illuminated = clamp(lerp(sh.illuminated, hit > 0.15 ? 1.0 : 0.0, dt * 4.0), 0, 1);

      // Determine steering waypoint: nearest charged buoy closer to berth, or berth directly
      let targetX = lh.berthX;
      let targetZ = lh.berthZ;
      const distToBerth = Math.hypot(sh.x - lh.berthX, sh.z - lh.berthZ);
      let bestBuoyDist = 999;
      for (const b of sim.buoys) {
        const bToBerth = Math.hypot(b.x - lh.berthX, b.z - lh.berthZ);
        const sToB = Math.hypot(sh.x - b.x, sh.z - b.z);
        if (b.charge >= 0.4 && bToBerth < distToBerth - 1.2 && sToB < bestBuoyDist) {
          bestBuoyDist = sToB;
          targetX = b.x;
          targetZ = b.z;
        }
      }

      let desDx = targetX - sh.x;
      let desDz = targetZ - sh.z;
      const desLen = Math.hypot(desDx, desDz) || 1;
      desDx /= desLen;
      desDz /= desLen;

      // Avoid charted reefs (or directly illuminated reefs!)
      for (const rf of sim.reefs) {
        const awareness = Math.max(rf.charted, sh.illuminated);
        if (awareness < 0.25) continue;
        const rx = sh.x - rf.x;
        const rz = sh.z - rf.z;
        const rd = Math.hypot(rx, rz) || 0.1;
        const safeR = rf.radius + 2.6;
        if (rd < safeR) {
          const push = ((safeR - rd) / safeR) * 1.9 * awareness;
          desDx += (rx / rd) * push;
          desDz += (rz / rd) * push;
        }
      }

      const desiredYaw = Math.atan2(desDz, desDx);
      let diff = desiredYaw - sh.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      sh.yaw += clamp(diff, -1.65 * dt, 1.65 * dt);

      const guideSpeedMult = 1.0 + 0.28 * sh.illuminated + 0.08 * chargedN;
      const vx = Math.cos(sh.yaw) * sh.speed * guideSpeedMult;
      const vz = Math.sin(sh.yaw) * sh.speed * guideSpeedMult + Math.sin(sim.elapsedSec * 0.9 + i) * cell.convoy.stormCrossDrift * driftScale;
      sh.x += vx * dt;
      sh.z += vz * dt;

      // Reef collision check if reef was left uncharted
      for (const rf of sim.reefs) {
        const rd = Math.hypot(sh.x - rf.x, sh.z - rf.z);
        if (rd < rf.radius + 0.55) {
          // Deflect & warn
          const nx = (sh.x - rf.x) / Math.max(0.1, rd);
          const nz = (sh.z - rf.z) / Math.max(0.1, rd);
          sh.x = rf.x + nx * (rf.radius + 0.75);
          sh.z = rf.z + nz * (rf.radius + 0.75);
          rf.charted = 1.0;
          audio.emit("hit", 0.72, sim.elapsedSec);
        }
      }

      if ((sim.frame % 6) === 0) {
        sh.wake.push({ x: sh.x, z: sh.z, age: 0 });
        if (sh.wake.length > 14) sh.wake.shift();
      }
      for (const wk of sh.wake) wk.age += dt;

      // Harbor Sanctuary Berth Arrival!
      if (Math.hypot(sh.x - lh.berthX, sh.z - lh.berthZ) <= lh.berthRadius) {
        sim.shipsBerthed++;
        sim.score += cell.convoy.berthBonusScore;
        audio.emit("gate", 1.0, sim.elapsedSec);
        sim.ships[i] = spawnShip(i, sim.rng, false);
      } else if (sh.x < cell.ocean.minX - 2 || sh.z < cell.ocean.minZ - 3 || sh.z > cell.ocean.maxZ + 3) {
        sim.ships[i] = spawnShip(i, sim.rng, false);
      }
    }

    // 5. Update 3D Storm Rain Drops
    for (const rd of rainDrops) {
      rd.y -= rd.speed * dt;
      rd.x -= 2.6 * dt;
      if (rd.y < 0.0) {
        rd.y = 16.5;
        rd.x = sim.rng.range(cell.ocean.minX, cell.ocean.maxX);
        rd.z = sim.rng.range(cell.ocean.minZ, cell.ocean.maxZ);
      }
    }

    audio.updateSurfSwell(sim.elapsedSec, sim.beamFocus);
    sim.score += dt * cell.convoy.continuousScoreRate * (0.65 + 0.2 * chargedN + 0.15 * chartedN);

    // Gentle cinematic harbor camera sway
    sim.camAzimuth =
      cell.camera.autoAzimuthBaseRad +
      Math.sin(sim.elapsedSec * cell.camera.autoAzimuthFreq) * cell.camera.autoAzimuthAmpRad;
    sim.camElev = 0.34 + Math.sin(sim.elapsedSec * cell.camera.autoElevFreq) * cell.camera.autoElevAmpRad;
  }

  function buildRenderBuffers() {
    solidCursor.reset();
    coneCursor.reset();
    lineCursor.reset();
    pointCursor.reset();

    const t = sim.elapsedSec;
    const swellScale = sim.calmSeaBonusSec > 0 ? 0.76 : 1.0;

    // 1. 3D Gerstner Storm Ocean Mesh (44 x 34 grid)
    const minX = cell.ocean.minX, maxX = cell.ocean.maxX;
    const minZ = cell.ocean.minZ, maxZ = cell.ocean.maxZ;
    for (let rz = 0; rz <= oRows; rz++) {
      const fz = rz / oRows;
      const gz = lerp(minZ, maxZ, fz);
      for (let cx = 0; cx <= oCols; cx++) {
        const fx = cx / oCols;
        const gx = lerp(minX, maxX, fx);
        oceanGrid[rz * (oCols + 1) + cx] = evalGerstnerOcean(gx, gz, t, swellScale);
      }
    }
    for (let rz = 0; rz < oRows; rz++) {
      for (let cx = 0; cx < oCols; cx++) {
        const v00 = oceanGrid[rz * (oCols + 1) + cx];
        const v10 = oceanGrid[rz * (oCols + 1) + cx + 1];
        const v11 = oceanGrid[(rz + 1) * (oCols + 1) + cx + 1];
        const v01 = oceanGrid[(rz + 1) * (oCols + 1) + cx];

        solidCursor.pushVert(v00.x, v00.y, v00.z, v00.nx, v00.ny, v00.nz, v00.foam, 0.0);
        solidCursor.pushVert(v01.x, v01.y, v01.z, v01.nx, v01.ny, v01.nz, v01.foam, 0.0);
        solidCursor.pushVert(v11.x, v11.y, v11.z, v11.nx, v11.ny, v11.nz, v11.foam, 0.0);

        solidCursor.pushVert(v00.x, v00.y, v00.z, v00.nx, v00.ny, v00.nz, v00.foam, 0.0);
        solidCursor.pushVert(v11.x, v11.y, v11.z, v11.nx, v11.ny, v11.nz, v11.foam, 0.0);
        solidCursor.pushVert(v10.x, v10.y, v10.z, v10.nx, v10.ny, v10.nz, v10.foam, 0.0);
      }
    }

    // 2. Coastal Basalt Headland, Stone Breakwater Pier & Harbor Sanctuary Berth
    solidCursor.pushCylinder(lh.posX, -1.2, lh.posZ, 4.4, 2.35, lh.headlandTopY + 1.2, 9, 0.0, 1.0);
    solidCursor.pushCylinder(lh.posX - 2.2, -1.2, lh.posZ - 1.8, 3.6, 1.9, 2.9, 7, 0.0, 1.0);
    // Stone breakwater mole extending from headland to Harbor Berth Gate
    const pierSegs = 6;
    for (let s = 0; s < pierSegs; s++) {
      const f = (s + 0.5) / pierSegs;
      const px = lerp(lh.posX + 1.2, lh.berthX - 0.6, f);
      const pz = lerp(lh.posZ - 1.2, lh.berthZ, f);
      solidCursor.pushBoxOriented(px, 0.55, pz, -0.58, 0.95, 0.72, 0.62, 0.0, 1.0);
    }
    // Harbor Sanctuary Berth Lighthouse Bollard & Emerald-Gold Gate Lanterns
    solidCursor.pushCylinder(lh.berthX - 0.9, 0.8, lh.berthZ, 0.34, 0.24, 1.45, 8, 0.6, 3.0);
    solidCursor.pushCylinder(lh.berthX + 1.4, 0.2, lh.berthZ - 1.1, 0.34, 0.24, 1.35, 8, 0.8, 5.0);
    pointCursor.pushPoint(lh.berthX - 0.9, 2.45, lh.berthZ, 0.25, 1.0, 0.68, 0.92);
    pointCursor.pushPoint(lh.berthX + 1.4, 1.75, lh.berthZ - 1.1, 1.0, 0.82, 0.34, 0.92);

    // Harbor sanctuary berth ring on water
    for (let s = 0; s < 24; s++) {
      const a0 = (s / 24) * Math.PI * 2;
      const a1 = ((s + 1) / 24) * Math.PI * 2;
      lineCursor.pushLine(
        lh.berthX + Math.cos(a0) * lh.berthRadius, 0.45, lh.berthZ + Math.sin(a0) * lh.berthRadius,
        lh.berthX + Math.cos(a1) * lh.berthRadius, 0.45, lh.berthZ + Math.sin(a1) * lh.berthRadius,
        0.22, 0.98, 0.72, 0.68
      );
    }

    // 3. Stone Lighthouse Tower + Brass Gallery + Rotating Crystal Fresnel Bullseye Lens
    solidCursor.pushCylinder(lh.posX, lh.headlandTopY, lh.posZ, lh.baseRadius, lh.topRadius, lh.towerHeight, 12, 0.0, 2.0);
    // Brass gallery cornice deck
    const galY = lh.headlandTopY + lh.towerHeight;
    solidCursor.pushCylinder(lh.posX, galY - 0.12, lh.posZ, lh.topRadius * 1.24, lh.topRadius * 1.24, 0.20, 12, 0.2, 3.0);
    // Lantern room cupola mullions & copper dome roof
    const cupTopY = galY + lh.lanternHeight;
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const mx = lh.posX + Math.cos(ang) * (lh.topRadius * 0.92);
      const mz = lh.posZ + Math.sin(ang) * (lh.topRadius * 0.92);
      solidCursor.pushBoxOriented(mx, galY + lh.lanternHeight * 0.5, mz, ang, 0.045, lh.lanternHeight * 0.5, 0.045, 0.1, 3.0);
    }
    solidCursor.pushCylinder(lh.posX, cupTopY, lh.posZ, lh.topRadius * 1.08, 0.06, 0.85, 12, 0.15, 2.0);

    // Rotating Concentric Brass-and-Crystal Fresnel Lens Assembly inside Lantern Room!
    for (let ring = 0; ring < 3; ring++) {
      const rScale = 0.54 - ring * 0.13;
      const yaw = sim.lensAngleRad + ring * 0.52;
      solidCursor.pushBoxOriented(
        lanternCenter[0], lanternCenter[1], lanternCenter[2],
        yaw, rScale, 0.42 - ring * 0.08, rScale,
        0.4 + ring * 0.25, 3.0
      );
    }
    pointCursor.pushPoint(lanternCenter[0], lanternCenter[1], lanternCenter[2], 1.0, 0.94, 0.68, 0.98);

    // 4. Razor Reef Clusters & Breaking Surf Rings
    for (const rf of sim.reefs) {
      solidCursor.pushCylinder(rf.x, -0.8, rf.z, rf.radius, 0.22, rf.height + 0.8, 6, rf.charted, 1.0);
      solidCursor.pushCylinder(rf.x + 0.55, -0.8, rf.z - 0.35, rf.radius * 0.72, 0.15, rf.height * 0.75 + 0.8, 5, rf.charted, 1.0);
      const surfR = rf.radius * (1.15 + 0.18 * Math.sin(t * 3.2 + rf.x));
      for (let s = 0; s < 16; s++) {
        const a0 = (s / 16) * Math.PI * 2;
        const a1 = ((s + 1) / 16) * Math.PI * 2;
        const cr = rf.charted > 0.5 ? 1.0 : 0.72;
        const cg = rf.charted > 0.5 ? 0.46 : 0.88;
        const cb = rf.charted > 0.5 ? 0.24 : 0.98;
        lineCursor.pushLine(
          rf.x + Math.cos(a0) * surfR, 0.32, rf.z + Math.sin(a0) * surfR,
          rf.x + Math.cos(a1) * surfR, 0.32, rf.z + Math.sin(a1) * surfR,
          cr, cg, cb, 0.45 + 0.4 * rf.charted
        );
      }
    }

    // 5. Solar-Acoustic Channel Buoys bobbing on Gerstner waves
    for (const b of sim.buoys) {
      const wv = evalGerstnerOcean(b.x, b.z, t, swellScale);
      solidCursor.pushCylinder(b.x, wv.y - 0.25, b.z, 0.46, 0.36, 0.55, 8, b.charge, 5.0);
      solidCursor.pushCylinder(b.x, wv.y + 0.30, b.z, 0.18, 0.08, 0.82, 6, b.charge, 5.0);
      pointCursor.pushPoint(
        b.x, wv.y + 1.18, b.z,
        lerp(1.0, 0.20, b.charge),
        lerp(0.58, 1.0, b.charge),
        lerp(0.18, 0.82, b.charge),
        0.55 + 0.45 * b.charge
      );
    }

    // 6. Convoy Rescue Vessels pitching on Gerstner waves + Glowing Foam Wakes
    for (const sh of sim.ships) {
      const wv = evalGerstnerOcean(sh.x, sh.z, t, swellScale);
      const hullY = wv.y + 0.22;
      // Lower steel hull, upper safety deck & illuminated bridge cabin
      solidCursor.pushBoxOriented(sh.x, hullY, sh.z, -sh.yaw, 1.25, 0.26, 0.46, 0.2, 4.0);
      solidCursor.pushBoxOriented(sh.x, hullY + 0.32, sh.z, -sh.yaw, 0.92, 0.14, 0.36, 0.6, 4.0);
      solidCursor.pushBoxOriented(
        sh.x - Math.cos(sh.yaw) * 0.25, hullY + 0.58, sh.z - Math.sin(sh.yaw) * 0.25,
        -sh.yaw, 0.36, 0.22, 0.28, 0.95, 4.0
      );
      // Masthead white + port/starboard beacon point
      pointCursor.pushPoint(sh.x, hullY + 0.96, sh.z, 1.0, 0.90, 0.58, 0.86);

      for (let k = 1; k < sh.wake.length; k++) {
        const w0 = sh.wake[k - 1], w1 = sh.wake[k];
        const fade = clamp(1.0 - w1.age * 0.32, 0, 0.65);
        lineCursor.pushLine(w0.x, 0.28, w0.z, w1.x, 0.28, w1.z, 0.72, 0.95, 1.0, fade);
      }
    }

    // 7. Articulated Bioluminescent Sky-Leviathans ("The Answering Light") gliding in upper storm clouds!
    const segN = cell.leviathans.segments;
    for (let li = 0; li < sim.leviathans.length; li++) {
      const lv = sim.leviathans[li];
      const backX = -Math.cos(lv.yaw);
      const backZ = -Math.sin(lv.yaw);
      const rightX = -backZ;
      const rightZ = backX;

      for (let s = 0; s < segN; s++) {
        const u = s / (segN - 1);
        const undulateY = Math.sin(t * 2.8 - s * 0.62 + li) * (0.22 + 0.34 * u);
        const undulateSide = Math.cos(t * 2.1 - s * 0.5 + li) * 0.18 * u;
        const sx = lv.x + backX * (s * 0.72) + rightX * undulateSide;
        const sy = lv.y + undulateY;
        const sz = lv.z + backZ * (s * 0.72) + rightZ * undulateSide;

        // Tapered whale torso profile
        const bodyScale = Math.sin(Math.max(0.12, (1.0 - u * 0.88)) * Math.PI * 0.72);
        const hx = 0.44 * bodyScale + 0.12;
        const hy = 0.32 * bodyScale + 0.06;
        const hz = 0.38 * bodyScale + 0.08;
        solidCursor.pushBoxOriented(sx, sy, sz, -lv.yaw, hx, hy, hz, lv.harmony, 6.0);

        // Sweeping manta/humpback pectoral wings at segment 2
        if (s === 2) {
          const flap = Math.sin(t * 2.4 + li) * 0.38;
          for (const side of [-1, 1]) {
            const wx = sx + rightX * side * 1.65 + backX * 0.45;
            const wy = sy + flap - 0.12;
            const wz = sz + rightZ * side * 1.65 + backZ * 0.45;
            solidCursor.pushBoxOriented(wx, wy, wz, -lv.yaw + side * 0.28, 0.52, 0.07, 1.15, lv.harmony, 6.0);
            pointCursor.pushPoint(wx, wy, wz, 0.35, 0.96, 1.0, 0.55 + 0.4 * lv.harmony);
          }
        }
        // Broad horizontal tail flukes at final segment
        if (s === segN - 1) {
          solidCursor.pushBoxOriented(sx, sy, sz, -lv.yaw, 0.36, 0.05, 1.05, lv.harmony, 6.0);
        }
        if ((s % 2) === 0) {
          pointCursor.pushPoint(sx, sy + hy + 0.08, sz, 0.38, 0.95, 1.0, 0.35 + 0.55 * lv.harmony);
        }
      }
    }

    // 8. 3D Volumetric Fresnel Light Beam Cone (3 nested additive volumetric shells!)
    const bDir = getBeamVector();
    const halfAngleDeg = lerp(cell.optics.wideHalfAngleDeg, cell.optics.focusedHalfAngleDeg, sim.beamFocus);
    const halfAngleRad = (halfAngleDeg * Math.PI) / 180;
    const L = cell.optics.beamLength;

    // Build orthonormal basis (uRight, uUp) perpendicular to bDir
    let refY = [0, 1, 0];
    if (Math.abs(bDir[1]) > 0.92) refY = [1, 0, 0];
    let ux = bDir[1] * refY[2] - bDir[2] * refY[1];
    let uy = bDir[2] * refY[0] - bDir[0] * refY[2];
    let uz = bDir[0] * refY[1] - bDir[1] * refY[0];
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = uy * bDir[2] - uz * bDir[1];
    const vy = uz * bDir[0] - ux * bDir[2];
    const vz = ux * bDir[1] - uy * bDir[0];

    const shells = cell.optics.volumetricConeShells;
    const cSegs = cell.optics.coneSegments;
    for (let shIdx = 0; shIdx < shells; shIdx++) {
      const shellFrac = (shIdx + 1) / shells;
      const rNear = 0.36 * shellFrac;
      const rFar = Math.tan(halfAngleRad * shellFrac) * L;
      const alphaNear = lerp(0.16, 0.28, sim.beamFocus) * (1.15 - 0.55 * shellFrac);
      const cNear = [1.0, 0.93, 0.65, alphaNear];
      const cFar = [0.36, 0.92, 1.0, 0.0];

      for (let i = 0; i < cSegs; i++) {
        const a0 = (i / cSegs) * Math.PI * 2 + sim.lensAngleRad * 0.25;
        const a1 = ((i + 1) / cSegs) * Math.PI * 2 + sim.lensAngleRad * 0.25;
        const ca0 = Math.cos(a0), sa0 = Math.sin(a0);
        const ca1 = Math.cos(a1), sa1 = Math.sin(a1);

        const n0 = [
          lanternCenter[0] + (ux * ca0 + vx * sa0) * rNear,
          lanternCenter[1] + (uy * ca0 + vy * sa0) * rNear,
          lanternCenter[2] + (uz * ca0 + vz * sa0) * rNear
        ];
        const n1 = [
          lanternCenter[0] + (ux * ca1 + vx * sa1) * rNear,
          lanternCenter[1] + (uy * ca1 + vy * sa1) * rNear,
          lanternCenter[2] + (uz * ca1 + vz * sa1) * rNear
        ];
        const f0 = [
          lanternCenter[0] + bDir[0] * L + (ux * ca0 + vx * sa0) * rFar,
          lanternCenter[1] + bDir[1] * L + (uy * ca0 + vy * sa0) * rFar,
          lanternCenter[2] + bDir[2] * L + (uz * ca0 + vz * sa0) * rFar
        ];
        const f1 = [
          lanternCenter[0] + bDir[0] * L + (ux * ca1 + vx * sa1) * rFar,
          lanternCenter[1] + bDir[1] * L + (uy * ca1 + vy * sa1) * rFar,
          lanternCenter[2] + bDir[2] * L + (uz * ca1 + vz * sa1) * rFar
        ];
        coneCursor.pushTriColor(n0, cNear, f0, cFar, f1, cFar);
        coneCursor.pushTriColor(n0, cNear, f1, cFar, n1, cNear);
      }
    }

    // 9. 3D Falling Storm Rain Streaks (bright golden-cyan Tyndall scatter inside the Fresnel beam!)
    for (const rd of rainDrops) {
      const inBeam = beamHitFactor(rd.x, rd.y, rd.z, halfAngleRad);
      const rr = lerp(0.45, 1.0, inBeam);
      const rg = lerp(0.68, 0.94, inBeam);
      const rb = lerp(0.92, 0.62, inBeam);
      const ra = lerp(0.18, 0.72, inBeam);
      lineCursor.pushLine(rd.x, rd.y, rd.z, rd.x - 0.16, rd.y - 0.75, rd.z, rr, rg, rb, ra);
    }

    // Foghorn acoustic ring expanding from lantern cupola
    if (sim.foghornRingPhase >= 0) {
      const rad = 1.5 + sim.foghornRingPhase * 22.0;
      const alpha = (1.0 - sim.foghornRingPhase) * 0.75;
      for (let s = 0; s < 28; s++) {
        const a0 = (s / 28) * Math.PI * 2;
        const a1 = ((s + 1) / 28) * Math.PI * 2;
        lineCursor.pushLine(
          lanternCenter[0] + Math.cos(a0) * rad, lanternCenter[1] - 2.0, lanternCenter[2] + Math.sin(a0) * rad,
          lanternCenter[0] + Math.cos(a1) * rad, lanternCenter[1] - 2.0, lanternCenter[2] + Math.sin(a1) * rad,
          1.0, 0.84, 0.42, alpha
        );
      }
    }

    // Cloud-break stars & distant moonlit mist particles
    for (const st of skyStars) {
      pointCursor.pushPoint(
        st.x, st.y, st.z,
        st.warm ? 1.0 : 0.62,
        st.warm ? 0.88 : 0.86,
        1.0,
        st.a
      );
    }

    // Camera Matrix
    const cam = cell.camera;
    const cosE = Math.cos(sim.camElev);
    const eye = [
      cam.targetX + Math.sin(sim.camAzimuth) * cam.orbitRadius * cosE,
      cam.targetY + Math.sin(sim.camElev) * cam.orbitRadius + 2.2,
      cam.targetZ - Math.cos(sim.camAzimuth) * cam.orbitRadius * cosE
    ];
    const proj = mat4Perspective(
      (cell.display.fovDeg * Math.PI) / 180,
      cell.display.canvasWidth / cell.display.canvasHeight,
      cell.display.nearClip,
      cell.display.farClip
    );
    const view = mat4LookAt(eye, [cam.targetX, cam.targetY, cam.targetZ], [0, 1, 0]);
    const viewProj = mat4Mul(proj, view);

    return {
      viewProj,
      camPos: new Float32Array(eye),
      beamOrigin: new Float32Array(lanternCenter),
      beamDir: new Float32Array(bDir),
      beamCosOuter: Math.cos(halfAngleRad * 1.15),
      beamCosInner: Math.cos(halfAngleRad * 0.35),
      beamPower: lerp(1.15, 2.35, sim.beamFocus),
      time: t,
      solidCursor,
      coneCursor,
      lineCursor,
      pointCursor
    };
  }

  function drawPharosHud(ctx) {
    const W = stageCanvas.width;
    const H = stageCanvas.height;
    const halfAngleDeg = lerp(cell.optics.wideHalfAngleDeg, cell.optics.focusedHalfAngleDeg, sim.beamFocus);
    const candelaMcd = lerp(cell.optics.baseCandelaMcd, cell.optics.focusedCandelaMcd, sim.beamFocus);

    ctx.save();

    const topGrad = ctx.createLinearGradient(0, 0, 0, 74);
    topGrad.addColorStop(0, "rgba(3, 9, 20, 0.84)");
    topGrad.addColorStop(1, "rgba(3, 9, 20, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 74);

    ctx.fillStyle = "#38e8ff";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION PHAROS OPTICS 3D // CATADIOPTRIC FRESNEL LENS & MARITIME STORM RESCUE", 18, 20);
    ctx.fillStyle = "#eef6ff";
    ctx.font = "700 18px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("PHAROS OPTICS 3D: Volumetric Fresnel Lighthouse & Sky-Leviathans", 18, 42);
    ctx.fillStyle = "#ffd27a";
    ctx.font = "600 11.5px Consolas, 'Courier New', monospace";
    const lensMode = sim.beamFocus >= 0.6 ? "FOCUSED CATADIOPTRIC BEACON LOCK" : "WIDE FOG-PIERCING FAIRWAY SWEEP";
    ctx.fillText(`LENS: ${lensMode}  |  KEEPER: ${sim.autopilot ? "AI AUTOPILOT" : "MANUAL HELM"}`, 18, 59);

    // Top-right scoreboard pill
    ctx.fillStyle = "rgba(6, 16, 34, 0.84)";
    ctx.strokeStyle = "rgba(56, 232, 255, 0.42)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(W - 392, 12, 374, 46, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#2ef29c";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 378, 31);
    ctx.fillStyle = "#ffd27a";
    ctx.fillText(`SHIPS BERTHED ${sim.shipsBerthed}`, W - 306, 31);
    ctx.fillStyle = "#38e8ff";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 160, 31);

    ctx.fillStyle = "#a5e8ff";
    ctx.fillText(
      `REEFS ${sim.reefsChartedCount}/${sim.reefs.length}  |  BUOYS ${sim.buoysChargedCount}/${sim.buoys.length}  |  SKY HARMONY ${sim.leviathanHarmonies}`,
      W - 378, 49
    );

    // LEFT PANEL: Fresnel Catadioptric Optics & Harbor Channel Telemetry
    const lpX = 16, lpY = 78, lpW = 272, lpH = 198;
    ctx.fillStyle = "rgba(6, 15, 30, 0.78)";
    ctx.strokeStyle = "rgba(56, 232, 255, 0.30)";
    ctx.beginPath();
    ctx.roundRect(lpX, lpY, lpW, lpH, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#38e8ff";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText("FRESNEL LENS & STORM TELEMETRY", lpX + 12, lpY + 20);

    const swellM = (cell.ocean.swellHeightMeters * (sim.calmSeaBonusSec > 0 ? 0.76 : 1.0)).toFixed(1);
    const rows = [
      ["BEAM AZIMUTH / EL", `${sim.beamAzDeg.toFixed(0)} deg / ${sim.beamElDeg.toFixed(1)} deg`, "#eef6ff"],
      ["CONE HALF-ANGLE", `${halfAngleDeg.toFixed(1)} deg`, "#ffd27a"],
      ["LUMINOUS INTENSITY", `${candelaMcd.toFixed(2)} Mcd`, "#7ceeff"],
      ["GERSTNER SWELL Hs", `${swellM} m ${sim.calmSeaBonusSec > 0 ? "(CALMED)" : "(STORM)"}`, sim.calmSeaBonusSec > 0 ? "#2ef29c" : "#ffd27a"],
      ["BUOY RESONATORS", `${sim.buoysChargedCount}/${sim.buoys.length} CHARGED`, "#2ef29c"],
      ["OPTICAL ACTION", sim.status, "#8ce8ff"]
    ];
    let ry = lpY + 42;
    ctx.font = "600 10.5px Consolas, 'Courier New', monospace";
    for (const [k, v, c] of rows) {
      ctx.fillStyle = "#8fb0cf";
      ctx.fillText(k, lpX + 12, ry);
      ctx.fillStyle = c;
      ctx.textAlign = "right";
      ctx.fillText(v, lpX + lpW - 12, ry);
      ctx.textAlign = "left";
      ry += 24;
    }

    // RIGHT PANEL: Circular Maritime Harbor & Sky-Leviathan Radar Scope
    const rpW = 216, rpH = 228, rpX = W - rpW - 16, rpY = 78;
    ctx.fillStyle = "rgba(6, 15, 30, 0.80)";
    ctx.strokeStyle = "rgba(56, 232, 255, 0.34)";
    ctx.beginPath();
    ctx.roundRect(rpX, rpY, rpW, rpH, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#ffd27a";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText("HARBOR & SKY RADAR SCOPE", rpX + 14, rpY + 19);

    const cx = rpX + rpW * 0.5;
    const cy = rpY + 122;
    const rad = 84;
    ctx.fillStyle = "rgba(3, 10, 20, 0.90)";
    ctx.strokeStyle = "rgba(56, 232, 255, 0.36)";
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Range rings
    ctx.strokeStyle = "rgba(56, 232, 255, 0.14)";
    for (const frac of [0.35, 0.68]) {
      ctx.beginPath();
      ctx.arc(cx, cy, rad * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    const mapScale = rad / 24.0;
    const toRadar = (wx, wz) => [
      cx + (wx - 3.5) * mapScale,
      cy + (wz - 2.0) * mapScale
    ];

    // Fresnel Beam Cone Wedge on Radar
    const [lxR, lzR] = toRadar(lh.posX, lh.posZ);
    const bVec = getBeamVector();
    const centerAng = Math.atan2(bVec[2], bVec[0]);
    const spreadRad = (halfAngleDeg * Math.PI) / 180;
    ctx.fillStyle = "rgba(255, 214, 112, 0.22)";
    ctx.beginPath();
    ctx.moveTo(lxR, lzR);
    ctx.arc(lxR, lzR, rad * 1.15, centerAng - spreadRad, centerAng + spreadRad);
    ctx.closePath();
    ctx.fill();

    // Harbor Berth Sanctuary circle
    const [bxR, bzR] = toRadar(lh.berthX, lh.berthZ);
    ctx.strokeStyle = "#2ef29c";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(bxR, bzR, 6.5, 0, Math.PI * 2);
    ctx.stroke();

    // Reefs (crimson triangles)
    for (const rf of sim.reefs) {
      const [rx, rz] = toRadar(rf.x, rf.z);
      ctx.fillStyle = rf.charted >= 0.6 ? "#ff5238" : "rgba(255, 120, 90, 0.42)";
      ctx.fillRect(rx - 3, rz - 3, 6, 6);
    }

    // Channel Buoys
    for (const b of sim.buoys) {
      const [px, pz] = toRadar(b.x, b.z);
      ctx.fillStyle = b.charge >= 0.6 ? "#2ef29c" : "#ffbe4f";
      ctx.beginPath();
      ctx.arc(px, pz, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Convoy Vessels
    for (const sh of sim.ships) {
      const [sx, sz] = toRadar(sh.x, sh.z);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(sx, sz, 4.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Bioluminescent Sky-Leviathans
    for (const lv of sim.leviathans) {
      const [wx, wz] = toRadar(lv.x, lv.z);
      ctx.strokeStyle = "#38e8ff";
      ctx.beginPath();
      ctx.arc(wx, wz, 5.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Lighthouse Star Dot
    ctx.fillStyle = "#ffd27a";
    ctx.beginPath();
    ctx.arc(lxR, lzR, 4.6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#8fb0cf";
    ctx.font = "600 9px Consolas, 'Courier New', monospace";
    ctx.fillText("GOLD:PHAROS  MINT:BERTH  WHITE:SHIP", rpX + 12, rpY + rpH - 8);

    ctx.restore();
  }

  // Interactive Controls
  if (slAz) {
    slAz.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.beamAzDeg = clamp(Number(slAz.value), -65, 75);
      syncUiControls();
    });
  }
  if (slEl) {
    slEl.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.beamElDeg = clamp(Number(slEl.value), -28, 28);
      syncUiControls();
    });
  }
  if (slFocus) {
    slFocus.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.beamFocus = clamp(Number(slFocus.value), 0, 1);
      syncUiControls();
    });
  }
  if (btnFocus) {
    btnFocus.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.beamFocus = sim.beamFocus >= 0.6 ? 0.2 : 0.88;
      syncUiControls();
    });
  }
  if (btnHorn) {
    btnHorn.addEventListener("click", () => {
      audio.unlock();
      triggerFoghornChord();
    });
  }
  if (btnSky) {
    btnSky.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      if (sim.leviathans.length > 0) {
        const lv = sim.leviathans[0];
        aimBeamTowardWorldPoint(lv.x, lv.y, lv.z, 1.0, 1.0);
        sim.beamFocus = 0.85;
        syncUiControls();
      }
    });
  }
  if (btnAuto) {
    btnAuto.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = !sim.autopilot;
      syncUiControls();
    });
  }
  if (btnAudio) {
    btnAudio.addEventListener("click", () => {
      audio.unlock();
      audio.muted = !audio.muted;
      syncUiControls();
    });
  }

  // Aim Fresnel beam directly by dragging across stage canvas
  let pointerAiming = false;
  const updatePointerAim = (e) => {
    const rect = stageCanvas.getBoundingClientRect();
    const nx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const ny = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    sim.autopilot = false;
    sim.beamAzDeg = lerp(-55, 68, nx);
    sim.beamElDeg = lerp(24, -24, ny);
    syncUiControls();
  };
  stageCanvas.addEventListener("pointerdown", (e) => {
    audio.unlock();
    pointerAiming = true;
    updatePointerAim(e);
  });
  window.addEventListener("pointermove", (e) => {
    if (pointerAiming) updatePointerAim(e);
  });
  window.addEventListener("pointerup", () => {
    pointerAiming = false;
  });

  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === "KeyF") {
      sim.autopilot = false;
      sim.beamFocus = sim.beamFocus >= 0.6 ? 0.2 : 0.88;
      syncUiControls();
    } else if (e.code === "Space") {
      triggerFoghornChord();
    } else if (e.code === "KeyE") {
      sim.autopilot = false;
      if (sim.leviathans.length > 0) {
        aimBeamTowardWorldPoint(sim.leviathans[0].x, sim.leviathans[0].y, sim.leviathans[0].z, 1.0, 1.0);
        sim.beamFocus = 0.85;
        syncUiControls();
      }
    } else if (e.code === "KeyP") {
      sim.autopilot = !sim.autopilot;
      syncUiControls();
    } else if (e.code === "KeyM") {
      audio.muted = !audio.muted;
      syncUiControls();
    } else if (e.code === "KeyR") {
      resetSimulation(sim.seed);
    } else if (e.code === "ArrowLeft" || e.code === "KeyA") {
      sim.autopilot = false;
      sim.beamAzDeg = clamp(sim.beamAzDeg - 3.5, -65, 75);
      syncUiControls();
    } else if (e.code === "ArrowRight" || e.code === "KeyD") {
      sim.autopilot = false;
      sim.beamAzDeg = clamp(sim.beamAzDeg + 3.5, -65, 75);
      syncUiControls();
    } else if (e.code === "ArrowUp" || e.code === "KeyW") {
      sim.autopilot = false;
      sim.beamElDeg = clamp(sim.beamElDeg + 2.5, -28, 28);
      syncUiControls();
    } else if (e.code === "ArrowDown" || e.code === "KeyS") {
      sim.autopilot = false;
      sim.beamElDeg = clamp(sim.beamElDeg - 2.5, -28, 28);
      syncUiControls();
    }
  });

  function renderCompositeFrame(checkGlErr = false) {
    const state = buildRenderBuffers();
    renderer.render(state, checkGlErr);
    stageCtx.drawImage(glCanvas, 0, 0, stageCanvas.width, stageCanvas.height);
    drawPharosHud(stageCtx);
  }

  function buildTeleionState() {
    const halfAngleDeg = lerp(cell.optics.wideHalfAngleDeg, cell.optics.focusedHalfAngleDeg, sim.beamFocus);
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      beam_azimuth_deg: Number(sim.beamAzDeg.toFixed(1)),
      beam_elevation_deg: Number(sim.beamElDeg.toFixed(1)),
      beam_focus_ratio: Number(sim.beamFocus.toFixed(2)),
      cone_half_angle_deg: Number(halfAngleDeg.toFixed(1)),
      ships_berthed: sim.shipsBerthed,
      reefs_charted: sim.reefsChartedCount,
      buoys_charged: sim.buoysChargedCount,
      leviathan_harmonies: sim.leviathanHarmonies,
      status: sim.status,
      frame: sim.frame,
      elapsed_sec: Number(sim.elapsedSec.toFixed(3))
    };
  }

  function getTelemetry() {
    const st = buildTeleionState();
    return {
      gameId: cartDoc.gameId,
      title: cartDoc.title,
      engine: cartDoc.engine,
      autopilot: sim.autopilot,
      frame: sim.frame,
      elapsedSec: st.elapsed_sec,
      fps: st.fps,
      score: st.score,
      ships_berthed: st.ships_berthed,
      reefs_charted: st.reefs_charted,
      buoys_charged: st.buoys_charged,
      leviathan_harmonies: st.leviathan_harmonies,
      entities: sim.ships.length + sim.buoys.length + sim.reefs.length + sim.leviathans.length + rainDrops.length,
      drawCalls: renderer.lastDrawCalls,
      webglErrors: renderer.webglErrorCount,
      status: st.status,
      seed: sim.seed
    };
  }

  const fixedDt = 1.0 / cell.timing.fixedStepHz;
  window.__teleionStep = (dtSec = fixedDt) => {
    const stepDt = clamp(Number(dtSec) || fixedDt, 0.001, 0.1);
    stepPhysics(stepDt);
    renderCompositeFrame(false);
    sim.frame++;
    window.__teleionState = buildTeleionState();
    return window.__teleionState;
  };

  window.__FORGE_GAME__ = {
    setAutopilot: (enabled) => {
      sim.autopilot = Boolean(enabled);
      syncUiControls();
    },
    reset: (newSeed) => {
      resetSimulation(newSeed);
      renderCompositeFrame(false);
      window.__teleionState = buildTeleionState();
    },
    getCaptureCanvas: () => stageCanvas,
    getTelemetry: () => getTelemetry(),
    getAudioEvents: () => audio.getEvents()
  };

  resetSimulation(sim.seed);
  renderCompositeFrame(true);
  window.__teleionState = buildTeleionState();

  let accumulator = 0;
  let lastTimeMs = performance.now();

  function tick(nowMs) {
    const rawDt = Math.max(0.0001, (nowMs - lastTimeMs) * 0.001);
    lastTimeMs = nowMs;
    const instFps = clamp(1.0 / rawDt, 1, 240);
    sim.fps = lerp(sim.fps, instFps, cell.timing.fpsSmoothingAlpha);

    const clampedDt = Math.min(rawDt, cell.timing.maxFrameDeltaSec);
    accumulator += clampedDt;
    let subSteps = 0;
    while (accumulator >= fixedDt && subSteps < cell.timing.maxSubSteps) {
      stepPhysics(fixedDt);
      accumulator -= fixedDt;
      subSteps++;
    }

    renderCompositeFrame((sim.frame % 30) === 0);
    sim.frame++;
    window.__teleionState = buildTeleionState();
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
}

bootPharosOptics().catch((err) => {
  console.error("[PHAROS OPTICS 3D] Boot failed:", err);
});
