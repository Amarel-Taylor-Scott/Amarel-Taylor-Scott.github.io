/**
 * TITAN FOUNDRY 3D: Zero-G Hard-Surface Mech & Asteroid Fracture (orbital_mech_foundry_3d)
 * Pure 60fps WebGL2 (GLSL 300 es) 3D orbital asteroid mining & defense arena:
 * - Articulated PBR hard-surface bipedal mech (cockpit visor, chamfered pauldrons, articulated arms/legs, twin ion plumes)
 * - Thermal plasma beam cutter heating & fracturing rotating 3D mineral asteroids into glowing collectible ore shards
 * - Autonomous orbiting point-defense drones intercepting rogue kinetic raiders
 * - Rotating 3D hexagonal Orbital Smelter Beacon with molten induction core + WebAudio synthesis & deterministic hooks
 */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function deepMerge(base, overlay) {
  if (!overlay || typeof overlay !== "object") return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(overlay)) {
    const v = overlay[k];
    if (v && typeof v === "object" && !Array.isArray(v) && base && typeof base[k] === "object") {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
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

class OrbitalFoundryAudio {
  constructor(cfg) {
    this.cfg = cfg;
    this.events = [];
    this.lastByType = new Map();
    this.ctx = null;
    this.thrusterGain = null;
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
      const buf = this.ctx.createBuffer(1, Math.floor(sr * 1.5), sr);
      const ch = buf.getChannelData(0);
      let s = 19391, brown = 0;
      for (let i = 0; i < ch.length; i++) {
        s = (s * 16807) % 2147483647;
        const w = (s / 1073741823.5) - 1;
        brown = (brown + 0.04 * w) / 1.04;
        ch[i] = clamp(brown * 2.5, -1, 1);
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const flt = this.ctx.createBiquadFilter();
      flt.type = "lowpass";
      flt.frequency.value = this.cfg.thrusterCutoffHz;
      this.thrusterGain = this.ctx.createGain();
      this.thrusterGain.gain.value = 0.0;
      src.connect(flt);
      flt.connect(this.thrusterGain);
      this.thrusterGain.connect(this.ctx.destination);
      src.start();
    } catch {
      this.ctx = null;
    }
  }
  updateThruster(speedRatio, firingPlasma) {
    if (!this.ctx || !this.thrusterGain || this.ctx.state !== "running") return;
    const g = this.muted ? 0 : (0.018 + speedRatio * 0.045 + (firingPlasma ? 0.03 : 0));
    this.thrusterGain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.1);
  }
  emit(type, intensity, elapsedSec) {
    const t = Number((elapsedSec || 0).toFixed(4));
    const norm = clamp(intensity !== undefined ? intensity : 0.88, 0.08, 1.25);
    const prev = this.lastByType.get(type);
    if (prev !== undefined && t - prev < this.cfg.minEventIntervalSec) return;
    this.lastByType.set(type, t);
    if (this.events.length >= this.cfg.eventCapacity) this.events.shift();
    this.events.push({ t, type, intensity: Number(norm.toFixed(3)) });
    this._play(type, norm);
  }
  _play(type, intensity) {
    if (this.muted || !this.ctx || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const gainVal = this.cfg.masterGain * intensity;
    try {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      if (type === "explosion") {
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(145, now);
        osc.frequency.exponentialRampToValueAtTime(38, now + 0.44);
        g.gain.setValueAtTime(gainVal, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.46);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.48);
      } else if (type === "pickup" || type === "wave_clear") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(type === "wave_clear" ? 587 : 740, now);
        osc.frequency.exponentialRampToValueAtTime(type === "wave_clear" ? 1174 : 1320, now + 0.28);
        g.gain.setValueAtTime(gainVal * 0.72, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.32);
      } else {
        osc.type = type === "fire" ? "sawtooth" : "triangle";
        osc.frequency.setValueAtTime(type === "fire" ? 420 : 310, now);
        osc.frequency.exponentialRampToValueAtTime(type === "fire" ? 860 : 520, now + 0.18);
        g.gain.setValueAtTime(gainVal * 0.55, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.20);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.22);
      }
    } catch {
      // Headless safe
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

const SOLID_VS = `#version 300 es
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

const SOLID_FS = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_normal;
in float v_aux;
in float v_matId;

uniform vec3 u_camPos;
uniform vec3 u_plasmaHitPos;
uniform float u_plasmaActive;
uniform float u_time;

out vec4 fragColor;

void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);
  vec3 sunDir = normalize(vec3(0.58, 0.74, 0.34));
  vec3 smelterGlowDir = normalize(vec3(0.0, 0.3, -4.5) - v_worldPos);

  float ndl = max(dot(N, sunDir), 0.0);
  vec3 H = normalize(sunDir + V);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);
  float smelterDist = length(vec3(0.0, 0.0, -4.5) - v_worldPos);
  float smelterSpill = max(dot(N, smelterGlowDir), 0.0) / (1.0 + 0.018 * smelterDist * smelterDist);

  vec3 col = vec3(0.15);

  if (v_matId < 0.5) {
    // 0: Titan Mech Gunmetal Titanium Hard-Surface Armor + Ceramic Trim
    vec3 armor = mix(vec3(0.16, 0.23, 0.34), vec3(0.84, 0.89, 0.96), step(0.5, v_aux));
    float spec = pow(max(dot(N, H), 0.0), 42.0) * 0.85;
    col = armor * (0.36 + 0.72 * ndl) + vec3(0.65, 0.88, 1.0) * spec;
    col += vec3(0.22, 0.82, 1.0) * fresnel * 0.42;
  } else if (v_matId < 1.5) {
    // 1: Titan Mech Cockpit Optic Visor & Plasma Emitter Coils (emissive cyan / gold)
    vec3 glow = mix(vec3(0.14, 0.92, 1.0), vec3(1.0, 0.72, 0.18), clamp(v_aux, 0.0, 1.0));
    col = glow * (1.05 + 0.22 * sin(u_time * 9.0)) + vec3(1.0) * fresnel * 0.45;
  } else if (v_matId < 2.5) {
    // 2: 3D Mineral Asteroid Basalt + Iridium Veins + Thermal Plasma Fracture Seam Glow!
    float heat = clamp(v_aux, 0.0, 1.0);
    float vein = smoothstep(0.52, 0.82, sin(v_worldPos.x * 2.7 + v_worldPos.y * 3.1) * cos(v_worldPos.z * 2.5));
    vec3 rock = mix(vec3(0.21, 0.23, 0.28), vec3(0.18, 0.78, 0.92), vein * 0.65);
    float spec = pow(max(dot(N, H), 0.0), 18.0) * 0.35;
    col = rock * (0.38 + 0.68 * ndl) + vec3(0.7, 0.85, 1.0) * spec;
    // Thermal plasma cutter fracture incandescence!
    vec3 magma = mix(vec3(1.0, 0.36, 0.06), vec3(1.0, 0.94, 0.56), heat);
    col = mix(col, magma * 1.35, heat * (0.55 + 0.45 * vein));
    if (u_plasmaActive > 0.5) {
      float pd = length(v_worldPos - u_plasmaHitPos);
      col += vec3(1.0, 0.68, 0.22) * exp(-pd * 0.85) * 1.15;
    }
  } else if (v_matId < 3.5) {
    // 3: Glowing Collectible Ore Shards (radiant golden-amber & emerald crystal)
    vec3 crystal = mix(vec3(1.0, 0.76, 0.16), vec3(0.22, 1.0, 0.72), clamp(v_aux, 0.0, 1.0));
    float spec = pow(max(dot(N, H), 0.0), 54.0);
    col = crystal * (0.88 + 0.32 * ndl) + vec3(1.0, 0.98, 0.86) * (0.32 + spec);
  } else if (v_matId < 4.5) {
    // 4: Orbital Smelter Beacon Ring & Molten Crucible Core
    float isCore = step(0.5, v_aux);
    vec3 frame = vec3(0.24, 0.29, 0.38) * (0.42 + 0.65 * ndl) + vec3(1.0, 0.62, 0.18) * fresnel * 0.35;
    vec3 crucible = mix(vec3(1.0, 0.46, 0.08), vec3(1.0, 0.90, 0.42), 0.5 + 0.5 * sin(u_time * 4.5));
    col = mix(frame, crucible * 1.25, isCore);
  } else if (v_matId < 5.5) {
    // 5: Point-Defense Escort Drones (crisp white-mint alloy)
    col = vec3(0.22, 0.95, 0.74) * (0.62 + 0.45 * ndl) + vec3(0.85, 1.0, 0.96) * fresnel * 0.55;
  } else {
    // 6: Rogue Kinetic Raider / Micro-Meteor Hazard (crimson-orange)
    col = vec3(0.95, 0.24, 0.22) * (0.55 + 0.5 * ndl) + vec3(1.0, 0.65, 0.35) * fresnel * 0.65;
  }

  col += vec3(1.0, 0.54, 0.16) * smelterSpill * 0.55;
  fragColor = vec4(col, 1.0);
}
`;

const FX_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec4 a_color;

uniform mat4 u_viewProj;
uniform float u_pointSize;
out vec4 v_color;

void main() {
  v_color = a_color;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
  gl_PointSize = u_pointSize / max(1.0, gl_Position.w * 0.11);
}
`;

const FX_FS = `#version 300 es
precision highp float;
in vec4 v_color;
uniform int u_isPoint;
out vec4 fragColor;

void main() {
  if (u_isPoint == 1) {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(uv, uv);
    if (r2 > 1.0) discard;
    float g = exp(-r2 * 2.2);
    fragColor = vec4(v_color.rgb * (0.85 + 0.65 * g), v_color.a * g);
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

class SolidBuilder {
  constructor(maxFloats) {
    this.buf = new Float32Array(maxFloats);
    this.idx = 0;
  }
  reset() {
    this.idx = 0;
  }
  vertCount() {
    return (this.idx / 8) | 0;
  }
  pushVert(x, y, z, nx, ny, nz, aux, matId) {
    const i = this.idx;
    if (i + 8 > this.buf.length) return;
    const b = this.buf;
    b[i] = x; b[i + 1] = y; b[i + 2] = z;
    b[i + 3] = nx; b[i + 4] = ny; b[i + 5] = nz;
    b[i + 6] = aux; b[i + 7] = matId;
    this.idx = i + 8;
  }
  pushTri(p0, p1, p2, aux, matId) {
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
  pushQuad(p0, p1, p2, p3, aux, matId) {
    this.pushTri(p0, p1, p2, aux, matId);
    this.pushTri(p0, p2, p3, aux, matId);
  }
  pushBox(cx, cy, cz, yaw, pitch, hx, hy, hz, aux, matId) {
    const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const xf = (lx, ly, lz) => {
      const py = ly * cp - lz * sp;
      const pz = ly * sp + lz * cp;
      return [
        cx + lx * cyaw + pz * syaw,
        cy + py,
        cz - lx * syaw + pz * cyaw
      ];
    };
    const p000 = xf(-hx, -hy, -hz), p100 = xf(hx, -hy, -hz);
    const p101 = xf(hx, -hy, hz), p001 = xf(-hx, -hy, hz);
    const p010 = xf(-hx, hy, -hz), p110 = xf(hx, hy, -hz);
    const p111 = xf(hx, hy, hz), p011 = xf(-hx, hy, hz);
    this.pushQuad(p001, p101, p111, p011, aux, matId);
    this.pushQuad(p100, p000, p010, p110, aux, matId);
    this.pushQuad(p101, p100, p110, p111, aux, matId);
    this.pushQuad(p000, p001, p011, p010, aux, matId);
    this.pushQuad(p011, p111, p110, p010, aux, matId);
    this.pushQuad(p000, p100, p101, p001, aux, matId);
  }
  pushOctaAsteroid(cx, cy, cz, rx, ry, rz, rotA, rotB, aux, matId) {
    const ca = Math.cos(rotA), sa = Math.sin(rotA);
    const cb = Math.cos(rotB), sb = Math.sin(rotB);
    const xf = (x, y, z) => {
      const sx = x * rx, sy = y * ry, sz = z * rz;
      const x1 = sx * ca - sz * sa;
      const z1 = sx * sa + sz * ca;
      const y2 = sy * cb - z1 * sb;
      const z2 = sy * sb + z1 * cb;
      return [cx + x1, cy + y2, cz + z2];
    };
    // Subdivided faceted boulder (12 vertices: 2 poles + 2 staggered 5-rings)
    const top = xf(0, 1.05, 0);
    const bot = xf(0, -1.05, 0);
    const rUpper = [];
    const rLower = [];
    for (let i = 0; i < 5; i++) {
      const a0 = (i / 5) * Math.PI * 2;
      const a1 = ((i + 0.5) / 5) * Math.PI * 2;
      const jag0 = 0.88 + 0.18 * ((i * 3) % 2);
      const jag1 = 0.86 + 0.20 * ((i + 1) % 2);
      rUpper.push(xf(Math.cos(a0) * 0.92 * jag0, 0.42, Math.sin(a0) * 0.92 * jag0));
      rLower.push(xf(Math.cos(a1) * 0.94 * jag1, -0.42, Math.sin(a1) * 0.94 * jag1));
    }
    for (let i = 0; i < 5; i++) {
      const j = (i + 1) % 5;
      this.pushTri(top, rUpper[j], rUpper[i], aux, matId);
      this.pushTri(rUpper[i], rUpper[j], rLower[i], aux, matId);
      this.pushTri(rUpper[j], rLower[j], rLower[i], aux, matId);
      this.pushTri(bot, rLower[i], rLower[j], aux, matId);
    }
  }
}

class FxBuilder {
  constructor(maxFloats) {
    this.buf = new Float32Array(maxFloats);
    this.idx = 0;
  }
  reset() {
    this.idx = 0;
  }
  vertCount() {
    return (this.idx / 7) | 0;
  }
  pushVert(x, y, z, r, g, b, a) {
    const i = this.idx;
    if (i + 7 > this.buf.length) return;
    const d = this.buf;
    d[i] = x; d[i + 1] = y; d[i + 2] = z;
    d[i + 3] = r; d[i + 4] = g; d[i + 5] = b; d[i + 6] = a;
    this.idx = i + 7;
  }
  pushBeamQuad(p0, p1, camPos, halfW, r, g, b, a) {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const vx = camPos[0] - p0[0], vy = camPos[1] - p0[1], vz = camPos[2] - p0[2];
    let sx = dy * vz - dz * vy;
    let sy = dz * vx - dx * vz;
    let sz = dx * vy - dy * vx;
    const sl = Math.hypot(sx, sy, sz) || 1;
    sx = (sx / sl) * halfW;
    sy = (sy / sl) * halfW;
    sz = (sz / sl) * halfW;
    const a0 = [p0[0] - sx, p0[1] - sy, p0[2] - sz];
    const a1 = [p0[0] + sx, p0[1] + sy, p0[2] + sz];
    const b1 = [p1[0] + sx, p1[1] + sy, p1[2] + sz];
    const b0 = [p1[0] - sx, p1[1] - sy, p1[2] - sz];
    for (const v of [a0, a1, b1, a0, b1, b0]) {
      this.pushVert(v[0], v[1], v[2], r, g, b, a);
    }
  }
}

async function bootTitanFoundry3D() {
  const glCanvas = document.getElementById("gl-canvas");
  const stageCanvas = document.getElementById("stage-canvas");
  const stageCtx = stageCanvas.getContext("2d");

  const resp = await fetch("./cartridge.json");
  const cartDoc = await resp.json();
  const cell = resolveGridCell(cartDoc);

  glCanvas.width = cell.display.canvasWidth;
  glCanvas.height = cell.display.canvasHeight;
  stageCanvas.width = cell.display.canvasWidth;
  stageCanvas.height = cell.display.canvasHeight;

  const gl = glCanvas.getContext("webgl2", {
    antialias: true,
    alpha: false,
    depth: true,
    preserveDrawingBuffer: true
  });
  if (!gl) throw new Error("WebGL2 required for TITAN FOUNDRY 3D");

  const solidProg = compileProgram(gl, SOLID_VS, SOLID_FS);
  const fxProg = compileProgram(gl, FX_VS, FX_FS);

  const solidVao = gl.createVertexArray();
  const solidVbo = gl.createBuffer();
  gl.bindVertexArray(solidVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, solidVbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 32, 24);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 32, 28);

  const fxVao = gl.createVertexArray();
  const fxVbo = gl.createBuffer();
  gl.bindVertexArray(fxVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
  gl.bindVertexArray(null);

  const uSolid = {
    viewProj: gl.getUniformLocation(solidProg, "u_viewProj"),
    camPos: gl.getUniformLocation(solidProg, "u_camPos"),
    plasmaHitPos: gl.getUniformLocation(solidProg, "u_plasmaHitPos"),
    plasmaActive: gl.getUniformLocation(solidProg, "u_plasmaActive"),
    time: gl.getUniformLocation(solidProg, "u_time")
  };
  const uFx = {
    viewProj: gl.getUniformLocation(fxProg, "u_viewProj"),
    pointSize: gl.getUniformLocation(fxProg, "u_pointSize"),
    isPoint: gl.getUniformLocation(fxProg, "u_isPoint")
  };

  const solidMesh = new SolidBuilder(260000);
  const beamMesh = new FxBuilder(48000);
  const lineMesh = new FxBuilder(48000);
  const pointMesh = new FxBuilder(48000);

  const params = new URLSearchParams(window.location.search);
  const initialAutopilot = params.get("autopilot") === "1" || params.get("ai") === "1";
  const initialSeed = Number(params.get("seed")) || cell.timing.defaultSeed;

  const rng = new SeededRng(initialSeed);
  const audio = new OrbitalFoundryAudio(cell.audio);
  const keys = new Set();

  const btnPlasma = document.getElementById("btn-plasma");
  const btnBoost = document.getElementById("btn-boost");
  const btnSalvo = document.getElementById("btn-salvo");
  const btnAuto = document.getElementById("btn-auto");
  const btnAudio = document.getElementById("btn-audio");

  const sim = {
    seed: initialSeed,
    autopilot: initialAutopilot,
    frame: 0,
    elapsedSec: 0,
    fps: 60,
    score: 0,
    webglErrors: 0,
    drawCalls: 0,
    asteroidsFractured: 0,
    oreCollected: 0,
    ingotsSmelted: 0,
    raidersIntercepted: 0,
    status: "ORBITAL FOUNDRY ONLINE",
    mech: {
      x: 0,
      y: 0.2,
      z: 6.5,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: Math.PI,
      hull: cell.mech.maxHull,
      cargoOre: 0,
      boostCooldown: 0,
      boostTimer: 0,
      plasmaFiring: false,
      plasmaTarget: null,
      plasmaHitPos: [0, 0, 0],
      stridePhase: 0
    },
    camTarget: [0, 0.5, 1.5],
    asteroids: [],
    chunks: [],
    shards: [],
    drones: [],
    hostiles: [],
    lasers: [],
    sparks: [],
    stars: [],
    hostileTimer: 2.0
  };

  function spawnAsteroid(indexHint = 0) {
    const ang = rng.range(0, Math.PI * 2);
    const rad = rng.range(8.5, cell.mech.arenaRadius - 2.0);
    const scale = rng.range(1.35, 2.35);
    const hp = cell.foundry.asteroidBaseHp * (0.75 + scale * 0.45);
    return {
      x: Math.cos(ang) * rad,
      y: rng.range(-1.4, 1.8),
      z: Math.sin(ang) * rad + 1.5,
      vx: rng.range(-0.65, 0.65),
      vz: rng.range(-0.65, 0.65),
      rx: scale * rng.range(0.88, 1.16),
      ry: scale * rng.range(0.82, 1.12),
      rz: scale * rng.range(0.88, 1.16),
      rotA: rng.range(0, Math.PI * 2),
      rotB: rng.range(0, Math.PI * 2),
      spinA: rng.range(-0.9, 0.9),
      spinB: rng.range(-0.7, 0.7),
      hp,
      maxHp: hp,
      heat: 0,
      grade: indexHint % 2
    };
  }

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || sim.seed || cell.timing.defaultSeed;
    rng.reset(sim.seed);
    audio.reset();
    sim.frame = 0;
    sim.elapsedSec = 0;
    sim.score = 0;
    sim.asteroidsFractured = 0;
    sim.oreCollected = 0;
    sim.ingotsSmelted = 0;
    sim.raidersIntercepted = 0;
    sim.status = "ORBITAL FOUNDRY ONLINE";

    sim.mech.x = 0;
    sim.mech.y = 0.2;
    sim.mech.z = 6.5;
    sim.mech.vx = 0;
    sim.mech.vy = 0;
    sim.mech.vz = 0;
    sim.mech.yaw = Math.PI;
    sim.mech.hull = cell.mech.maxHull;
    sim.mech.cargoOre = 0;
    sim.mech.boostCooldown = 0;
    sim.mech.boostTimer = 0;
    sim.mech.plasmaFiring = false;
    sim.mech.plasmaTarget = null;

    sim.asteroids = [];
    for (let i = 0; i < cell.foundry.maxAsteroids; i++) {
      sim.asteroids.push(spawnAsteroid(i));
    }
    sim.chunks = [];
    sim.shards = [];
    sim.hostiles = [];
    sim.lasers = [];
    sim.sparks = [];
    sim.hostileTimer = 1.6;

    sim.drones = [];
    for (let i = 0; i < cell.drones.count; i++) {
      sim.drones.push({
        angle: (i / cell.drones.count) * Math.PI * 2,
        x: 0,
        y: 1.8,
        z: 6.5,
        cooldown: i * 0.16
      });
    }

    sim.stars = [];
    for (let i = 0; i < cell.foundry.starCount; i++) {
      const a = rng.range(0, Math.PI * 2);
      const r = rng.range(38, 125);
      sim.stars.push({
        x: Math.cos(a) * r,
        y: rng.range(-32, 38),
        z: Math.sin(a) * r,
        warm: rng.next() > 0.55
      });
    }
    syncUi();
  }

  function emit3DSparks(x, y, z, count, r, g, b, speed = 8.0) {
    for (let i = 0; i < count; i++) {
      if (sim.sparks.length > 340) sim.sparks.shift();
      const a = rng.range(0, Math.PI * 2);
      const el = rng.range(-0.9, 0.9);
      const spd = rng.range(0.35, 1.0) * speed;
      sim.sparks.push({
        x, y, z,
        vx: Math.cos(a) * Math.cos(el) * spd,
        vy: Math.sin(el) * spd,
        vz: Math.sin(a) * Math.cos(el) * spd,
        r, g, b,
        life: rng.range(0.35, 0.85),
        maxLife: 0.85
      });
    }
  }

  function fractureAsteroid(ast) {
    sim.asteroidsFractured++;
    sim.score += cell.foundry.fractureScore;
    sim.status = `ASTEROID FRACTURED (#${sim.asteroidsFractured}) // MAGNETIC ORE EXTRACTION`;
    audio.emit("explosion", 1.12, sim.elapsedSec);
    emit3DSparks(ast.x, ast.y, ast.z, 34, 1.0, 0.68, 0.22, 11.5);

    // Spawn 4 tumbling 3D mineral rock fragments
    for (let k = 0; k < 4; k++) {
      const ang = (k / 4) * Math.PI * 2 + rng.range(-0.3, 0.3);
      sim.chunks.push({
        x: ast.x + Math.cos(ang) * 0.7,
        y: ast.y + rng.range(-0.4, 0.4),
        z: ast.z + Math.sin(ang) * 0.7,
        vx: Math.cos(ang) * rng.range(2.6, 5.2),
        vy: rng.range(-1.8, 2.2),
        vz: Math.sin(ang) * rng.range(2.6, 5.2),
        scale: ast.rx * 0.42,
        rotA: rng.range(0, 6.28),
        rotB: rng.range(0, 6.28),
        life: 2.1
      });
    }

    // Spawn glowing collectible Ore Shards!
    for (let s = 0; s < cell.foundry.shardsPerFracture; s++) {
      const ang = (s / cell.foundry.shardsPerFracture) * Math.PI * 2 + rng.range(-0.25, 0.25);
      sim.shards.push({
        x: ast.x + Math.cos(ang) * 0.9,
        y: ast.y + rng.range(-0.5, 0.5),
        z: ast.z + Math.sin(ang) * 0.9,
        vx: Math.cos(ang) * rng.range(1.6, 3.6),
        vy: rng.range(-0.9, 1.1),
        vz: Math.sin(ang) * rng.range(1.6, 3.6),
        rot: rng.range(0, 6.28),
        grade: (s + ast.grade) % 2
      });
    }
  }

  function triggerBoost() {
    const m = sim.mech;
    if (m.boostCooldown > 0) return;
    m.boostCooldown = cell.mech.boostCooldownSec;
    m.boostTimer = 0.34;
    m.vx += Math.sin(m.yaw) * cell.mech.boostSpeed * 0.65;
    m.vz += Math.cos(m.yaw) * cell.mech.boostSpeed * 0.65;
    emit3DSparks(m.x, m.y + 0.5, m.z, 18, 0.25, 0.92, 1.0, 9.0);
    audio.emit("boost", 0.95, sim.elapsedSec);
  }

  function triggerDroneSalvo() {
    for (const d of sim.drones) {
      let target = sim.hostiles[0] || sim.asteroids[0];
      if (!target) continue;
      sim.lasers.push({
        x0: d.x, y0: d.y, z0: d.z,
        x1: target.x, y1: target.y, z1: target.z,
        r: 0.22, g: 1.0, b: 0.72,
        life: 0.22
      });
      if (sim.hostiles.includes(target)) {
        target.hp -= 55;
      } else {
        target.hp -= 28;
        target.heat = clamp(target.heat + 0.35, 0, 1);
      }
    }
    audio.emit("fire", 0.92, sim.elapsedSec);
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    const m = sim.mech;
    m.boostCooldown = Math.max(0, m.boostCooldown - dt);
    m.boostTimer = Math.max(0, m.boostTimer - dt);

    // Zero-G vertical hover oscillation
    m.y = 0.25 + Math.sin(sim.elapsedSec * 2.2) * 0.28;

    let ax = 0, az = 0;
    let wantPlasma = false;

    if (sim.autopilot) {
      // Smart AI Mech Pilot:
      // 1) Deposit cargo at Orbital Smelter Beacon when >= 4 shards
      // 2) Scoop nearby loose glowing Ore Shards
      // 3) Orbit & thermally fracture nearest mineral asteroid + fire boost/drone salvo
      const smelterDx = cell.foundry.smelterX - m.x;
      const smelterDz = cell.foundry.smelterZ - m.z;
      const smelterDist = Math.hypot(smelterDx, smelterDz);

      if (m.cargoOre >= 4 && smelterDist > cell.foundry.smelterDepositRadius * 0.75) {
        ax = smelterDx / Math.max(0.1, smelterDist);
        az = smelterDz / Math.max(0.1, smelterDist);
        m.yaw = Math.atan2(ax, az);
        if (smelterDist > 11 && m.boostCooldown <= 0) triggerBoost();
      } else if (sim.shards.length > 0 && m.cargoOre < cell.mech.maxCargoOre) {
        let bestS = sim.shards[0], bestD = 999;
        for (const s of sim.shards) {
          const d = Math.hypot(s.x - m.x, s.z - m.z);
          if (d < bestD) { bestD = d; bestS = s; }
        }
        ax = (bestS.x - m.x) / Math.max(0.1, bestD);
        az = (bestS.z - m.z) / Math.max(0.1, bestD);
        m.yaw = Math.atan2(ax, az);
      } else if (sim.asteroids.length > 0) {
        let bestA = sim.asteroids[0], bestD = 999;
        for (const a of sim.asteroids) {
          const d = Math.hypot(a.x - m.x, a.z - m.z);
          if (d < bestD) { bestD = d; bestA = a; }
        }
        const dirX = (bestA.x - m.x) / Math.max(0.1, bestD);
        const dirZ = (bestA.z - m.z) / Math.max(0.1, bestD);
        m.yaw = Math.atan2(dirX, dirZ);
        if (bestD > 9.5) {
          ax = dirX;
          az = dirZ;
        } else {
          // Strafe orbit while cutting asteroid with thermal plasma beam!
          ax = -dirZ * 0.65 + (bestD < 5.5 ? -dirX * 0.5 : 0);
          az = dirX * 0.65 + (bestD < 5.5 ? -dirZ * 0.5 : 0);
        }
        if (bestD <= cell.mech.plasmaRange) {
          wantPlasma = true;
          m.plasmaTarget = bestA;
        }
      }
    } else {
      if (keys.has("KeyW") || keys.has("ArrowUp")) az -= 1;
      if (keys.has("KeyS") || keys.has("ArrowDown")) az += 1;
      if (keys.has("KeyA") || keys.has("ArrowLeft")) ax -= 1;
      if (keys.has("KeyD") || keys.has("ArrowRight")) ax += 1;
      const al = Math.hypot(ax, az);
      if (al > 0.01) {
        ax /= al;
        az /= al;
        m.yaw = Math.atan2(ax, az);
      }
      wantPlasma = m.plasmaFiring || keys.has("KeyF");
    }

    m.vx += ax * cell.mech.thrustAccel * dt;
    m.vz += az * cell.mech.thrustAccel * dt;
    m.vx -= m.vx * cell.mech.drag * dt;
    m.vz -= m.vz * cell.mech.drag * dt;

    const maxSpd = m.boostTimer > 0 ? cell.mech.boostSpeed : cell.mech.maxSpeed;
    const spd = Math.hypot(m.vx, m.vz);
    if (spd > maxSpd) {
      m.vx = (m.vx / spd) * maxSpd;
      m.vz = (m.vz / spd) * maxSpd;
    }

    m.x += m.vx * dt;
    m.z += m.vz * dt;
    const rDist = Math.hypot(m.x, m.z);
    if (rDist > cell.mech.arenaRadius) {
      m.x = (m.x / rDist) * cell.mech.arenaRadius;
      m.z = (m.z / rDist) * cell.mech.arenaRadius;
    }
    m.stridePhase += dt * (1.8 + spd * 0.55);

    // Emit thruster exhaust particles
    if (spd > 1.5 || m.boostTimer > 0) {
      emit3DSparks(
        m.x - Math.sin(m.yaw) * 0.85,
        m.y + 0.55,
        m.z - Math.cos(m.yaw) * 0.85,
        1,
        0.24, 0.88, 1.0,
        3.5
      );
    }

    // Thermal Plasma Beam Cutter logic
    let activeTarget = null;
    if (wantPlasma) {
      if (m.plasmaTarget && sim.asteroids.includes(m.plasmaTarget)) {
        const d = Math.hypot(m.plasmaTarget.x - m.x, m.plasmaTarget.z - m.z);
        if (d <= cell.mech.plasmaRange) activeTarget = m.plasmaTarget;
      }
      if (!activeTarget) {
        let bestD = cell.mech.plasmaRange;
        for (const a of sim.asteroids) {
          const d = Math.hypot(a.x - m.x, a.z - m.z);
          if (d <= bestD) { bestD = d; activeTarget = a; }
        }
      }
    }

    if (activeTarget) {
      m.yaw = Math.atan2(activeTarget.x - m.x, activeTarget.z - m.z);
      m.plasmaHitPos = [activeTarget.x, activeTarget.y, activeTarget.z];
      activeTarget.hp -= cell.mech.plasmaDps * dt;
      activeTarget.heat = clamp(1 - activeTarget.hp / activeTarget.maxHp + 0.25, 0, 1);
      if ((sim.frame % 3) === 0) {
        emit3DSparks(activeTarget.x, activeTarget.y, activeTarget.z, 2, 1.0, 0.72, 0.22, 6.5);
      }
      if ((sim.frame % 24) === 0) {
        audio.emit("fire", 0.68, sim.elapsedSec);
      }
    }
    m.plasmaTarget = activeTarget;
    audio.updateThruster(clamp(spd / cell.mech.maxSpeed, 0, 1), Boolean(activeTarget));

    // Update mineral asteroids & respawn fractured ones
    for (let i = sim.asteroids.length - 1; i >= 0; i--) {
      const a = sim.asteroids[i];
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      a.rotA += a.spinA * dt;
      a.rotB += a.spinB * dt;
      if (a !== activeTarget) a.heat = Math.max(0, a.heat - dt * 0.35);
      const ar = Math.hypot(a.x, a.z);
      if (ar > cell.mech.arenaRadius) {
        a.vx *= -1;
        a.vz *= -1;
      }
      if (a.hp <= 0) {
        fractureAsteroid(a);
        sim.asteroids.splice(i, 1);
        sim.asteroids.push(spawnAsteroid(sim.asteroidsFractured));
      }
    }

    // Update fracture chunks
    for (let i = sim.chunks.length - 1; i >= 0; i--) {
      const c = sim.chunks[i];
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      c.rotA += dt * 2.6;
      c.life -= dt;
      if (c.life <= 0) sim.chunks.splice(i, 1);
    }

    // Magnetic tractor pull & ore shard collection
    for (let i = sim.shards.length - 1; i >= 0; i--) {
      const s = sim.shards[i];
      s.vx *= 0.96;
      s.vy *= 0.96;
      s.vz *= 0.96;
      s.rot += dt * 3.4;
      const dx = m.x - s.x, dy = (m.y + 0.6) - s.y, dz = m.z - s.z;
      const d = Math.hypot(dx, dy, dz) || 0.01;
      if (d <= cell.mech.tractorRadius && m.cargoOre < cell.mech.maxCargoOre) {
        const pull = cell.mech.tractorPullSpeed;
        s.vx = lerp(s.vx, (dx / d) * pull, 0.25);
        s.vy = lerp(s.vy, (dy / d) * pull, 0.25);
        s.vz = lerp(s.vz, (dz / d) * pull, 0.25);
      }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      if (d < 1.35 && m.cargoOre < cell.mech.maxCargoOre) {
        m.cargoOre++;
        sim.oreCollected++;
        sim.score += cell.foundry.shardCollectScore;
        audio.emit("pickup", 0.9, sim.elapsedSec);
        sim.shards.splice(i, 1);
      }
    }

    // Orbital Smelter Beacon ore refinement!
    const distSmelter = Math.hypot(m.x - cell.foundry.smelterX, m.z - cell.foundry.smelterZ);
    if (m.cargoOre > 0 && distSmelter <= cell.foundry.smelterDepositRadius) {
      const count = m.cargoOre;
      m.cargoOre = 0;
      sim.ingotsSmelted += count;
      sim.score += count * cell.foundry.smeltBonusPerShard;
      sim.status = `SMELTED ${count} TITAN INGOTS AT BEACON! (TOTAL ${sim.ingotsSmelted})`;
      emit3DSparks(cell.foundry.smelterX, 0.8, cell.foundry.smelterZ, 26, 1.0, 0.82, 0.26, 10.0);
      audio.emit("wave_clear", 1.15, sim.elapsedSec);
    }

    // Spawn & step rogue kinetic raiders + Point-Defense Drone interception
    sim.hostileTimer -= dt;
    if (sim.hostileTimer <= 0 && sim.hostiles.length < cell.drones.maxHostiles) {
      sim.hostileTimer = cell.drones.hostileSpawnSec;
      const ang = rng.range(0, Math.PI * 2);
      const r = cell.mech.arenaRadius + 1.5;
      sim.hostiles.push({
        x: Math.cos(ang) * r,
        y: rng.range(0.2, 2.4),
        z: Math.sin(ang) * r,
        hp: 46,
        rot: rng.range(0, 6.28)
      });
    }

    for (let i = sim.hostiles.length - 1; i >= 0; i--) {
      const h = sim.hostiles[i];
      const dx = cell.foundry.smelterX - h.x;
      const dz = cell.foundry.smelterZ - h.z;
      const d = Math.hypot(dx, dz) || 1;
      h.x += (dx / d) * 3.8 * dt;
      h.z += (dz / d) * 3.8 * dt;
      h.rot += dt * 4.2;
      if (d < 2.2) {
        emit3DSparks(h.x, h.y, h.z, 14, 1.0, 0.35, 0.2, 7.0);
        sim.hostiles.splice(i, 1);
      } else if (h.hp <= 0) {
        sim.raidersIntercepted++;
        sim.score += cell.drones.interceptScore;
        sim.status = `POINT-DEFENSE INTERCEPTED ROGUE RAIDER (#${sim.raidersIntercepted})`;
        emit3DSparks(h.x, h.y, h.z, 20, 0.25, 1.0, 0.72, 9.5);
        audio.emit("hit", 0.88, sim.elapsedSec);
        sim.hostiles.splice(i, 1);
      }
    }

    for (let i = 0; i < sim.drones.length; i++) {
      const d = sim.drones[i];
      d.angle += cell.drones.orbitSpeed * dt;
      d.x = m.x + Math.cos(d.angle) * cell.drones.orbitRadius;
      d.y = m.y + 1.85 + Math.sin(d.angle * 2) * 0.25;
      d.z = m.z + Math.sin(d.angle) * cell.drones.orbitRadius;
      d.cooldown = Math.max(0, d.cooldown - dt);

      if (d.cooldown <= 0 && sim.hostiles.length > 0) {
        let bestH = null, bestD = cell.drones.interceptRange;
        for (const h of sim.hostiles) {
          const hd = Math.hypot(h.x - d.x, h.z - d.z);
          if (hd < bestD) { bestD = hd; bestH = h; }
        }
        if (bestH) {
          d.cooldown = cell.drones.fireCooldownSec;
          bestH.hp -= 24;
          sim.lasers.push({
            x0: d.x, y0: d.y, z0: d.z,
            x1: bestH.x, y1: bestH.y, z1: bestH.z,
            r: 0.22, g: 1.0, b: 0.76,
            life: 0.16
          });
          audio.emit("fire", 0.62, sim.elapsedSec);
        }
      }
    }

    for (let i = sim.lasers.length - 1; i >= 0; i--) {
      sim.lasers[i].life -= dt;
      if (sim.lasers[i].life <= 0) sim.lasers.splice(i, 1);
    }
    for (let i = sim.sparks.length - 1; i >= 0; i--) {
      const sp = sim.sparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;
      sp.life -= dt;
      if (sp.life <= 0) sim.sparks.splice(i, 1);
    }

    sim.score += dt * 75;
    sim.camTarget[0] = lerp(sim.camTarget[0], m.x * 0.62, cell.camera.followLag);
    sim.camTarget[1] = lerp(sim.camTarget[1], 0.6, cell.camera.followLag);
    sim.camTarget[2] = lerp(sim.camTarget[2], m.z * 0.62 - 1.2, cell.camera.followLag);
  }

  function buildAndRender3D(checkErr = false) {
    solidMesh.reset();
    beamMesh.reset();
    lineMesh.reset();
    pointMesh.reset();

    const t = sim.elapsedSec;
    const m = sim.mech;
    const camAngle = Math.sin(t * 0.18) * 0.24;
    const eye = [
      sim.camTarget[0] + Math.sin(camAngle) * cell.camera.orbitDist * 0.48,
      sim.camTarget[1] + cell.camera.orbitHeight,
      sim.camTarget[2] + cell.camera.orbitDist
    ];

    // 1. Orbital Foundry Reference Grid & Smelter Sanctuary Halo
    for (let g = -20; g <= 20; g += 4) {
      lineMesh.pushVert(g, -2.2, -20, 0.10, 0.28, 0.46, 0.26);
      lineMesh.pushVert(g, -2.2, 20, 0.10, 0.28, 0.46, 0.26);
      lineMesh.pushVert(-20, -2.2, g, 0.10, 0.28, 0.46, 0.26);
      lineMesh.pushVert(20, -2.2, g, 0.10, 0.28, 0.46, 0.26);
    }

    // 2. Rotating 3D Hexagonal Orbital Smelter Beacon
    const sx = cell.foundry.smelterX, sz = cell.foundry.smelterZ;
    solidMesh.pushOctaAsteroid(sx, 0.4, sz, 1.45, 1.45, 1.45, t * 1.4, t * 0.8, 1.0, 4.0);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + t * 0.45;
      const rx = sx + Math.cos(a) * 3.2;
      const rz = sz + Math.sin(a) * 3.2;
      solidMesh.pushBox(rx, 0.4, rz, -a, 0, 0.55, 0.85, 1.15, 0.0, 4.0);
      // Solar radiator wing panels
      if (i % 2 === 0) {
        const wx = sx + Math.cos(a) * 5.2;
        const wz = sz + Math.sin(a) * 5.2;
        solidMesh.pushBox(wx, 0.4, wz, -a, 0.2, 1.1, 0.08, 0.65, 0.0, 4.0);
      }
    }
    // Smelter docking ring lines
    const segs = 28;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const r = cell.foundry.smelterDepositRadius;
      lineMesh.pushVert(sx + Math.cos(a0) * r, -0.4, sz + Math.sin(a0) * r, 1.0, 0.72, 0.22, 0.62);
      lineMesh.pushVert(sx + Math.cos(a1) * r, -0.4, sz + Math.sin(a1) * r, 1.0, 0.72, 0.22, 0.62);
    }

    // 3. Articulated PBR Hard-Surface Bipedal Mech ("TITAN-09")
    const cy = Math.cos(m.yaw), sy = Math.sin(m.yaw);
    const mechWorld = (lx, ly, lz) => [
      m.x + lx * cy + lz * sy,
      m.y + ly,
      m.z - lx * sy + lz * cy
    ];
    // Torso chassis + white-ceramic armor breastplate + glowing cyan cockpit visor
    const torso = mechWorld(0, 1.35, 0);
    solidMesh.pushBox(torso[0], torso[1], torso[2], m.yaw, 0.06, 0.78, 0.86, 0.56, 0.0, 0.0);
    const chest = mechWorld(0, 1.48, 0.42);
    solidMesh.pushBox(chest[0], chest[1], chest[2], m.yaw, -0.1, 0.62, 0.46, 0.24, 1.0, 0.0);
    const visor = mechWorld(0, 1.88, 0.46);
    solidMesh.pushBox(visor[0], visor[1], visor[2], m.yaw, 0, 0.42, 0.16, 0.22, 0.0, 1.0);

    // Chamfered Shoulder Pauldrons & Articulated Arms
    for (const side of [-1, 1]) {
      const pauldron = mechWorld(side * 1.08, 1.88, 0);
      solidMesh.pushBox(pauldron[0], pauldron[1], pauldron[2], m.yaw, side * 0.12, 0.36, 0.34, 0.48, 1.0, 0.0);
      const armPitch = side === 1 && m.plasmaTarget ? -0.35 : Math.sin(m.stridePhase + side) * 0.18;
      const forearm = mechWorld(side * 1.12, 1.28, 0.52);
      solidMesh.pushBox(forearm[0], forearm[1], forearm[2], m.yaw, armPitch, 0.22, 0.24, 0.68, 0.0, 0.0);
      if (side === 1) {
        // Right arm Thermal Plasma Beam Emitter Coils
        const muzzle = mechWorld(1.12, 1.28, 1.26);
        solidMesh.pushBox(muzzle[0], muzzle[1], muzzle[2], m.yaw, 0, 0.18, 0.18, 0.24, m.plasmaTarget ? 1.0 : 0.2, 1.0);
      }
    }

    // Articulated Bipedal Legs (Zero-G vector thruster gait)
    for (const side of [-1, 1]) {
      const stride = Math.sin(m.stridePhase + (side > 0 ? 0 : Math.PI)) * 0.32;
      const thigh = mechWorld(side * 0.46, 0.32, stride * 0.35);
      solidMesh.pushBox(thigh[0], thigh[1], thigh[2], m.yaw, stride, 0.26, 0.48, 0.28, 0.0, 0.0);
      const boot = mechWorld(side * 0.48, -0.45, stride * 0.6 - 0.15);
      solidMesh.pushBox(boot[0], boot[1], boot[2], m.yaw, stride * 0.6, 0.30, 0.36, 0.42, 1.0, 0.0);
    }

    // Dorsal Ion Thruster Pods + Volumetric Plume Cones
    for (const side of [-0.42, 0.42]) {
      const pod = mechWorld(side, 1.55, -0.68);
      solidMesh.pushBox(pod[0], pod[1], pod[2], m.yaw, 0.2, 0.22, 0.36, 0.26, 0.0, 1.0);
      const plumeLen = 1.6 + Math.hypot(m.vx, m.vz) * 0.22 + (m.boostTimer > 0 ? 2.4 : 0);
      const plumeEnd = mechWorld(side, 1.45, -0.68 - plumeLen);
      beamMesh.pushBeamQuad(pod, plumeEnd, eye, 0.34, 0.24, 0.90, 1.0, 0.62);
      beamMesh.pushBeamQuad(pod, plumeEnd, eye, 0.14, 0.92, 0.99, 1.0, 0.85);
    }

    // Active Thermal Plasma Cutter Beam!
    if (m.plasmaTarget) {
      const muzzle = mechWorld(1.12, 1.28, 1.32);
      const hit = [m.plasmaTarget.x, m.plasmaTarget.y, m.plasmaTarget.z];
      beamMesh.pushBeamQuad(muzzle, hit, eye, 0.42, 1.0, 0.52, 0.12, 0.48);
      beamMesh.pushBeamQuad(muzzle, hit, eye, 0.16, 1.0, 0.96, 0.68, 0.94);
    }

    // 4. Rotating 3D Mineral Asteroids, Fracture Chunks & Collectible Ore Shards
    for (const a of sim.asteroids) {
      solidMesh.pushOctaAsteroid(a.x, a.y, a.z, a.rx, a.ry, a.rz, a.rotA, a.rotB, a.heat, 2.0);
    }
    for (const c of sim.chunks) {
      solidMesh.pushOctaAsteroid(c.x, c.y, c.z, c.scale, c.scale * 0.85, c.scale, c.rotA, c.rotB, 0.75, 2.0);
    }
    for (const s of sim.shards) {
      solidMesh.pushOctaAsteroid(s.x, s.y, s.z, 0.42, 0.58, 0.42, s.rot, s.rot * 0.7, s.grade, 3.0);
      pointMesh.pushVert(s.x, s.y, s.z, 1.0, 0.84, 0.28, 0.85);
    }

    // 5. Point-Defense Escort Drones, Rogue Raiders & Intercept Lasers
    for (const d of sim.drones) {
      solidMesh.pushOctaAsteroid(d.x, d.y, d.z, 0.36, 0.24, 0.36, d.angle * 2, 0, 0.0, 5.0);
    }
    for (const h of sim.hostiles) {
      solidMesh.pushOctaAsteroid(h.x, h.y, h.z, 0.68, 0.52, 0.68, h.rot, h.rot, 1.0, 6.0);
    }
    for (const l of sim.lasers) {
      beamMesh.pushBeamQuad([l.x0, l.y0, l.z0], [l.x1, l.y1, l.z1], eye, 0.14, l.r, l.g, l.b, 0.92);
    }

    // 6. Starfield & 3D Sparks
    for (const st of sim.stars) {
      pointMesh.pushVert(st.x, st.y, st.z, st.warm ? 1.0 : 0.68, st.warm ? 0.88 : 0.86, 1.0, 0.75);
    }
    for (const sp of sim.sparks) {
      const a = clamp(sp.life / sp.maxLife, 0, 1);
      pointMesh.pushVert(sp.x, sp.y, sp.z, sp.r, sp.g, sp.b, a);
    }

    const proj = mat4Perspective(
      (cell.display.fovDeg * Math.PI) / 180,
      glCanvas.width / glCanvas.height,
      cell.display.nearClip,
      cell.display.farClip
    );
    const view = mat4LookAt(eye, sim.camTarget, [0, 1, 0]);
    const viewProj = mat4Mul(proj, view);

    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(0.022, 0.042, 0.092, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    let draws = 0;
    const solidVerts = solidMesh.vertCount();
    if (solidVerts > 0) {
      gl.useProgram(solidProg);
      gl.uniformMatrix4fv(uSolid.viewProj, false, viewProj);
      gl.uniform3fv(uSolid.camPos, new Float32Array(eye));
      gl.uniform3fv(uSolid.plasmaHitPos, new Float32Array(m.plasmaHitPos));
      gl.uniform1f(uSolid.plasmaActive, m.plasmaTarget ? 1.0 : 0.0);
      gl.uniform1f(uSolid.time, t);
      gl.bindVertexArray(solidVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, solidVbo);
      gl.bufferData(gl.ARRAY_BUFFER, solidMesh.buf.subarray(0, solidMesh.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, solidVerts);
      draws++;
    }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    gl.useProgram(fxProg);
    gl.uniformMatrix4fv(uFx.viewProj, false, viewProj);

    if (lineMesh.vertCount() > 0) {
      gl.uniform1i(uFx.isPoint, 0);
      gl.uniform1f(uFx.pointSize, 1.0);
      gl.bindVertexArray(fxVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
      gl.bufferData(gl.ARRAY_BUFFER, lineMesh.buf.subarray(0, lineMesh.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINES, 0, lineMesh.vertCount());
      draws++;
    }
    if (beamMesh.vertCount() > 0) {
      gl.uniform1i(uFx.isPoint, 0);
      gl.bindVertexArray(fxVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
      gl.bufferData(gl.ARRAY_BUFFER, beamMesh.buf.subarray(0, beamMesh.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, beamMesh.vertCount());
      draws++;
    }
    if (pointMesh.vertCount() > 0) {
      gl.uniform1i(uFx.isPoint, 1);
      gl.uniform1f(uFx.pointSize, 24.0);
      gl.bindVertexArray(fxVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
      gl.bufferData(gl.ARRAY_BUFFER, pointMesh.buf.subarray(0, pointMesh.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.POINTS, 0, pointMesh.vertCount());
      draws++;
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    sim.drawCalls = draws;

    if (checkErr) {
      const err = gl.getError();
      if (err !== gl.NO_ERROR) sim.webglErrors++;
    }
  }

  function drawFoundryHud(ctx) {
    const W = stageCanvas.width;
    const m = sim.mech;
    ctx.save();

    const topGrad = ctx.createLinearGradient(0, 0, 0, 74);
    topGrad.addColorStop(0, "rgba(4, 10, 22, 0.86)");
    topGrad.addColorStop(1, "rgba(4, 10, 22, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 74);

    ctx.fillStyle = "#40e2ff";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION TITAN FOUNDRY 3D // ZERO-G HARD-SURFACE MECH & ASTEROID FRACTURE", 18, 20);
    ctx.fillStyle = "#eef6ff";
    ctx.font = "700 17.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("TITAN FOUNDRY 3D: Zero-G Hard-Surface Mech & Orbital Smelter", 18, 41);
    ctx.fillStyle = "#ffd37a";
    ctx.font = "600 11px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `CUTTER: ${m.plasmaTarget ? "THERMAL FRACTURE LOCK" : "SCANNING BELT"}  |  PILOT: ${sim.autopilot ? "AI AUTOPILOT" : "MANUAL HELM"}`,
      18, 58
    );

    // Top-right telemetry pill
    ctx.fillStyle = "rgba(6, 16, 34, 0.85)";
    ctx.strokeStyle = "rgba(64, 226, 255, 0.42)";
    ctx.beginPath();
    ctx.roundRect(W - 404, 12, 386, 48, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#3ef29c";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 390, 30);
    ctx.fillStyle = "#ffd37a";
    ctx.fillText(`FRACTURED ${sim.asteroidsFractured} | INGOTS ${sim.ingotsSmelted}`, W - 322, 30);
    ctx.fillStyle = "#40e2ff";
    ctx.textAlign = "right";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 28, 30);
    ctx.textAlign = "left";
    ctx.fillStyle = "#a8e8ff";
    ctx.fillText(
      `ORE CARGO ${m.cargoOre}/${cell.mech.maxCargoOre}  |  PD INTERCEPTS ${sim.raidersIntercepted}  |  SHARDS ${sim.oreCollected}`,
      W - 390, 48
    );

    // Left Mech & Smelter Telemetry Card
    const lpX = 16, lpY = 78, lpW = 264, lpH = 162;
    ctx.fillStyle = "rgba(6, 15, 30, 0.78)";
    ctx.strokeStyle = "rgba(64, 226, 255, 0.30)";
    ctx.beginPath();
    ctx.roundRect(lpX, lpY, lpW, lpH, 9);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#40e2ff";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText("TITAN-09 MECH & SMELTER TELEMETRY", lpX + 12, lpY + 19);

    const spd = Math.hypot(m.vx, m.vz);
    const rows = [
      ["VECTOR VELOCITY", `${spd.toFixed(1)} m/s`, "#eef6ff"],
      ["ORE HOLD BAY", `${m.cargoOre} / ${cell.mech.maxCargoOre} SHARDS`, "#ffd37a"],
      ["SMELTED INGOTS", `${sim.ingotsSmelted} TITAN BARS`, "#3ef29c"],
      ["ESCORT PD DRONES", `${sim.drones.length} ACTIVE`, "#7ef4ff"],
      ["FOUNDRY STATUS", sim.status.slice(0, 22), "#ffd37a"]
    ];
    let ry = lpY + 41;
    for (const [k, v, c] of rows) {
      ctx.fillStyle = "#8ab0d0";
      ctx.fillText(k, lpX + 12, ry);
      ctx.fillStyle = c;
      ctx.textAlign = "right";
      ctx.fillText(v, lpX + lpW - 12, ry);
      ctx.textAlign = "left";
      ry += 24;
    }

    // Right Orbital Radar Scope
    const rpW = 186, rpH = 196, rpX = W - rpW - 16, rpY = 78;
    ctx.fillStyle = "rgba(6, 15, 30, 0.80)";
    ctx.strokeStyle = "rgba(64, 226, 255, 0.34)";
    ctx.beginPath();
    ctx.roundRect(rpX, rpY, rpW, rpH, 9);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffd37a";
    ctx.font = "700 10px Consolas, 'Courier New', monospace";
    ctx.fillText("ORBITAL BELT RADAR", rpX + 14, rpY + 18);

    const cx = rpX + rpW * 0.5, cy = rpY + 106, rad = 72;
    ctx.fillStyle = "rgba(3, 9, 18, 0.9)";
    ctx.strokeStyle = "rgba(64, 226, 255, 0.34)";
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const sc = rad / (cell.mech.arenaRadius + 2);
    // Smelter core
    ctx.strokeStyle = "#ffb838";
    ctx.beginPath();
    ctx.arc(cx + cell.foundry.smelterX * sc, cy + cell.foundry.smelterZ * sc, 7, 0, Math.PI * 2);
    ctx.stroke();
    // Asteroids
    for (const a of sim.asteroids) {
      ctx.fillStyle = a.heat > 0.3 ? "#ff7828" : "#6ea2c8";
      ctx.beginPath();
      ctx.arc(cx + a.x * sc, cy + a.z * sc, 3.3, 0, Math.PI * 2);
      ctx.fill();
    }
    // Ore Shards
    for (const s of sim.shards) {
      ctx.fillStyle = "#ffd858";
      ctx.fillRect(cx + s.x * sc - 1.5, cy + s.z * sc - 1.5, 3, 3);
    }
    // Hostiles
    for (const h of sim.hostiles) {
      ctx.fillStyle = "#ff4242";
      ctx.beginPath();
      ctx.arc(cx + h.x * sc, cy + h.z * sc, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    // Mech
    ctx.fillStyle = "#40e2ff";
    ctx.beginPath();
    ctx.arc(cx + m.x * sc, cy + m.z * sc, 4.4, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function renderComposite(checkErr = false) {
    buildAndRender3D(checkErr);
    stageCtx.drawImage(glCanvas, 0, 0, stageCanvas.width, stageCanvas.height);
    drawFoundryHud(stageCtx);
  }

  function syncUi() {
    if (btnAuto) {
      btnAuto.classList.toggle("active", sim.autopilot);
      btnAuto.textContent = sim.autopilot ? "AI MECH PILOT: ON [P]" : "AI MECH PILOT [P]";
    }
    if (btnPlasma) {
      btnPlasma.classList.toggle("active", sim.mech.plasmaFiring);
    }
    if (btnAudio) {
      btnAudio.textContent = audio.muted ? "MUTED [M]" : "AUDIO [M]";
    }
  }

  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    keys.add(e.code);
    if (e.code === "KeyP") {
      sim.autopilot = !sim.autopilot;
      syncUi();
    } else if (e.code === "KeyM") {
      audio.muted = !audio.muted;
      syncUi();
    } else if (e.code === "KeyR") {
      resetSimulation(sim.seed);
    } else if (e.code === "Space") {
      sim.autopilot = false;
      triggerBoost();
      syncUi();
    } else if (e.code === "KeyE") {
      triggerDroneSalvo();
    } else if (e.code === "KeyQ") {
      sim.autopilot = false;
      sim.mech.vx = (cell.foundry.smelterX - sim.mech.x) * 1.4;
      sim.mech.vz = (cell.foundry.smelterZ - sim.mech.z) * 1.4;
      syncUi();
    } else if (["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "KeyF"].includes(e.code)) {
      sim.autopilot = false;
      syncUi();
    }
  });
  window.addEventListener("keyup", (e) => keys.delete(e.code));

  stageCanvas.addEventListener("pointerdown", () => {
    audio.unlock();
    sim.autopilot = false;
    sim.mech.plasmaFiring = true;
    syncUi();
  });
  window.addEventListener("pointerup", () => {
    sim.mech.plasmaFiring = false;
    syncUi();
  });

  if (btnPlasma) {
    btnPlasma.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.mech.plasmaFiring = !sim.mech.plasmaFiring;
      syncUi();
    });
  }
  if (btnBoost) {
    btnBoost.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      triggerBoost();
      syncUi();
    });
  }
  if (btnSalvo) {
    btnSalvo.addEventListener("click", () => {
      audio.unlock();
      triggerDroneSalvo();
    });
  }
  if (btnAuto) {
    btnAuto.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = !sim.autopilot;
      syncUi();
    });
  }
  if (btnAudio) {
    btnAudio.addEventListener("click", () => {
      audio.unlock();
      audio.muted = !audio.muted;
      syncUi();
    });
  }

  function buildTeleionState() {
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      asteroids_fractured: sim.asteroidsFractured,
      ore_collected: sim.oreCollected,
      ingots_smelted: sim.ingotsSmelted,
      raiders_intercepted: sim.raidersIntercepted,
      cargo_ore: sim.mech.cargoOre,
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
      asteroids_fractured: st.asteroids_fractured,
      ore_collected: st.ore_collected,
      ingots_smelted: st.ingots_smelted,
      raiders_intercepted: st.raiders_intercepted,
      entities: sim.asteroids.length + sim.shards.length + sim.drones.length + sim.hostiles.length + sim.sparks.length,
      drawCalls: sim.drawCalls,
      webglErrors: sim.webglErrors,
      status: st.status,
      seed: sim.seed
    };
  }

  const fixedDt = 1.0 / cell.timing.fixedStepHz;
  window.__teleionStep = (dtSec = fixedDt) => {
    const stepDt = clamp(Number(dtSec) || fixedDt, 0.001, 0.1);
    stepPhysics(stepDt);
    renderComposite(false);
    sim.frame++;
    window.__teleionState = buildTeleionState();
    return window.__teleionState;
  };

  window.__FORGE_GAME__ = {
    setAutopilot: (enabled) => {
      sim.autopilot = Boolean(enabled);
      syncUi();
    },
    reset: (newSeed) => {
      resetSimulation(newSeed);
      renderComposite(false);
      window.__teleionState = buildTeleionState();
    },
    getCaptureCanvas: () => stageCanvas,
    getTelemetry: () => getTelemetry(),
    getAudioEvents: () => audio.getEvents()
  };

  resetSimulation(sim.seed);
  renderComposite(true);
  window.__teleionState = buildTeleionState();

  let accumulator = 0;
  let lastMs = performance.now();

  function tick(nowMs) {
    const rawDt = Math.max(0.0001, (nowMs - lastMs) * 0.001);
    lastMs = nowMs;
    sim.fps = lerp(sim.fps, clamp(1.0 / rawDt, 1, 240), cell.timing.fpsSmoothingAlpha);

    accumulator += Math.min(rawDt, cell.timing.maxFrameDeltaSec);
    let subSteps = 0;
    while (accumulator >= fixedDt && subSteps < cell.timing.maxSubSteps) {
      stepPhysics(fixedDt);
      accumulator -= fixedDt;
      subSteps++;
    }

    renderComposite((sim.frame % 30) === 0);
    sim.frame++;
    window.__teleionState = buildTeleionState();
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
}

bootTitanFoundry3D().catch((err) => {
  console.error("[TITAN FOUNDRY 3D] Boot failed:", err);
});
