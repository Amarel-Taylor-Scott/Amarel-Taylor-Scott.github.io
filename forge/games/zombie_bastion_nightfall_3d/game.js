/**
 * NIGHTFALL BASTION 3D: Searchlight Barricade & Horde Survival (zombie_bastion_nightfall_3d)
 * Pure 60fps WebGL2 (GLSL 300 es) 3D nocturnal survival & fortification game:
 * - Rain-slicked fortress courtyard at midnight with specular wet cobble puddles & brazier rim-lights
 * - Dual rotating/aimable 3D volumetric searchlight beams & 3 automated twin-barrel sentry turrets
 * - 4 modular destructible/repairable timber-and-steel barricades with flying weld sparks
 * - Advancing nocturnal zombie waves with physics impulse knockback & dynamic muzzle-flash shadow contrast
 * - Accelerated Dawn Countdown Survival Clock, WebAudio storm rain/turret/radar audio & deterministic AI Warden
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

class BastionNightAudio {
  constructor(cfg) {
    this.cfg = cfg;
    this.events = [];
    this.lastByType = new Map();
    this.ctx = null;
    this.rainGain = null;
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
      const buf = this.ctx.createBuffer(1, Math.floor(sr * 1.6), sr);
      const ch = buf.getChannelData(0);
      let s = 71317;
      for (let i = 0; i < ch.length; i++) {
        s = (s * 16807) % 2147483647;
        ch[i] = ((s / 1073741823.5) - 1) * 0.55;
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const flt = this.ctx.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.value = this.cfg.rainCutoffHz;
      flt.Q.value = 0.7;
      this.rainGain = this.ctx.createGain();
      this.rainGain.gain.value = 0.0;
      src.connect(flt);
      flt.connect(this.rainGain);
      this.rainGain.connect(this.ctx.destination);
      src.start();
    } catch {
      this.ctx = null;
    }
  }
  updateRain() {
    if (!this.ctx || !this.rainGain || this.ctx.state !== "running") return;
    this.rainGain.gain.setTargetAtTime(this.muted ? 0 : 0.026, this.ctx.currentTime, 0.15);
  }
  emit(type, intensity, elapsedSec) {
    const t = Number((elapsedSec || 0).toFixed(4));
    const norm = clamp(intensity !== undefined ? intensity : 0.85, 0.08, 1.25);
    const prev = this.lastByType.get(type);
    if (prev !== undefined && t - prev < this.cfg.minEventIntervalSec) return;
    this.lastByType.set(type, t);
    if (this.events.length >= this.cfg.eventCapacity) this.events.shift();
    this.events.push({ t, type, intensity: Number(norm.toFixed(3)) });
    if (this.muted || !this.ctx || this.ctx.state !== "running") return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      if (type === "fire") {
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(210, now);
        osc.frequency.exponentialRampToValueAtTime(72, now + 0.09);
        g.gain.setValueAtTime(this.cfg.masterGain * norm * 0.65, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.1);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.11);
      } else if (type === "pickup" || type === "wave_clear") {
        // Radar sonar ping / Dawn brass chime
        osc.type = "sine";
        osc.frequency.setValueAtTime(type === "wave_clear" ? 523.25 : 880, now);
        osc.frequency.exponentialRampToValueAtTime(type === "wave_clear" ? 1046.5 : 1320, now + 0.34);
        g.gain.setValueAtTime(this.cfg.masterGain * norm * 0.72, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.38);
      } else {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(160, now);
        osc.frequency.exponentialRampToValueAtTime(58, now + 0.24);
        g.gain.setValueAtTime(this.cfg.masterGain * norm * 0.8, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.28);
      }
    } catch {
      // Headless safe
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

const BASTION_VS = `#version 300 es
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

const BASTION_FS = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_normal;
in float v_aux;
in float v_matId;

uniform vec3 u_camPos;
uniform vec3 u_beamOriginA;
uniform vec3 u_beamDirA;
uniform vec3 u_beamOriginB;
uniform vec3 u_beamDirB;
uniform float u_beamCosOuter;
uniform float u_beamCosInner;
uniform vec3 u_flashPos;
uniform float u_flashPower;
uniform float u_dawnRatio;
uniform float u_time;

out vec4 fragColor;

float spotFactor(vec3 pos, vec3 orig, vec3 dir) {
  vec3 toP = pos - orig;
  float d = length(toP);
  if (d < 0.25) return 1.0;
  float c = dot(toP / d, dir);
  float cone = smoothstep(u_beamCosOuter, u_beamCosInner, c);
  return cone / (1.0 + 0.004 * d * d);
}

void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);
  vec3 moonDir = normalize(vec3(-0.42, 0.78, 0.46));
  float ndl = max(dot(N, moonDir), 0.0);
  vec3 H = normalize(moonDir + V);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  // Dual Rotating Volumetric Searchlight Projections
  float spotA = spotFactor(v_worldPos, u_beamOriginA, u_beamDirA);
  float spotB = spotFactor(v_worldPos, u_beamOriginB, u_beamDirB);
  float totalSpot = spotA * 1.65 + spotB * 1.25;
  vec3 searchTint = vec3(0.76, 0.96, 1.0);

  // Dynamic Muzzle-Flash Point Light & Radial Shadow Contrast!
  vec3 toFlash = u_flashPos - v_worldPos;
  float flashDist = length(toFlash);
  float flashNdl = max(dot(N, toFlash / max(0.2, flashDist)), 0.0);
  float flashIllum = u_flashPower * (0.35 + 0.65 * flashNdl) / (1.0 + 0.055 * flashDist * flashDist);

  // Warm central courtyard brazier glow
  float centerDist = length(v_worldPos.xz);
  float brazierGlow = 1.0 / (1.0 + 0.025 * centerDist * centerDist);

  vec3 col = vec3(0.16);

  if (v_matId < 0.5) {
    // 0: Rain-Slicked Midnight Cobblestone Courtyard & Wet Reflective Puddles
    float cobble = 0.5 + 0.5 * sin(v_worldPos.x * 3.8) * sin(v_worldPos.z * 3.8);
    float puddle = smoothstep(0.32, 0.72, sin(v_worldPos.x * 0.45 + 1.2) * cos(v_worldPos.z * 0.42 - 0.6));
    vec3 stone = mix(vec3(0.13, 0.17, 0.24), vec3(0.21, 0.26, 0.35), cobble);
    float wetSpec = pow(max(dot(N, H), 0.0), mix(18.0, 64.0, puddle)) * (0.35 + 0.75 * puddle);
    col = stone * (0.50 + 0.55 * ndl) + vec3(0.55, 0.78, 1.0) * wetSpec;
    // Rain ripple rings in puddles
    float ripple = 0.5 + 0.5 * sin(length(fract(v_worldPos.xz * 0.7) - 0.5) * 28.0 - u_time * 9.0);
    col += vec3(0.24, 0.45, 0.68) * puddle * ripple * 0.12;
  } else if (v_matId < 1.5) {
    // 1: Fortress Bastion Stone Walls, Battlements & Searchlight Watchtower
    vec3 wall = mix(vec3(0.20, 0.24, 0.32), vec3(0.32, 0.37, 0.46), clamp(v_worldPos.y * 0.22, 0.0, 1.0));
    col = wall * (0.48 + 0.62 * ndl) + vec3(0.45, 0.70, 0.95) * fresnel * 0.25;
  } else if (v_matId < 2.5) {
    // 2: Modular Timber-and-Steel Barricades (v_aux = integrity ratio 0..1)
    float hpFrac = clamp(v_aux, 0.0, 1.0);
    vec3 timber = mix(vec3(0.72, 0.26, 0.16), vec3(0.68, 0.48, 0.24), hpFrac);
    col = timber * (0.52 + 0.58 * ndl) + vec3(0.36, 0.96, 0.66) * step(0.85, hpFrac) * 0.12;
  } else if (v_matId < 3.5) {
    // 3: Automated Twin-Barrel Sentry Turrets & Searchlight Housings
    vec3 steel = mix(vec3(0.26, 0.36, 0.46), vec3(0.32, 0.96, 0.68), step(0.5, v_aux));
    float spec = pow(max(dot(N, H), 0.0), 38.0) * 0.65;
    col = steel * (0.52 + 0.58 * ndl) + vec3(0.8, 0.98, 1.0) * spec;
  } else if (v_matId < 4.5) {
    // 4: Advancing Nocturnal Zombie Horde (toxic bioluminescent jade skin + crimson eyes; v_aux = painted flash)
    vec3 zSkin = mix(vec3(0.24, 0.48, 0.36), vec3(0.62, 0.22, 0.28), step(0.5, v_aux));
    col = zSkin * (0.48 + 0.62 * ndl) + vec3(0.42, 1.0, 0.64) * fresnel * 0.48;
  } else {
    // 5: Sanctuary Beacon Core & Warm Amber Courtyard Braziers
    col = mix(vec3(1.0, 0.68, 0.20), vec3(0.36, 1.0, 0.72), clamp(v_aux, 0.0, 1.0)) * 1.25;
  }

  // Add Searchlight Cone Ground/Target Illumination, Warm Brazier Spill & Muzzle-Flash Dynamic Shadows!
  col += searchTint * totalSpot * 0.68;
  col += vec3(1.0, 0.76, 0.32) * flashIllum * 0.95;
  col += vec3(1.0, 0.62, 0.24) * brazierGlow * 0.28;

  // Approaching Golden Dawn Horizon Warmth
  vec3 dawnTint = mix(vec3(0.06, 0.11, 0.20), vec3(0.28, 0.22, 0.32), u_dawnRatio);
  float camDist = length(u_camPos - v_worldPos);
  col = mix(col, dawnTint, clamp((camDist - 25.0) / 55.0, 0.0, 0.46));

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
  gl_PointSize = u_pointSize / max(1.0, gl_Position.w * 0.12);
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
    fragColor = vec4(v_color.rgb * (0.85 + 0.6 * g), v_color.a * g);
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

class MeshBuffer {
  constructor(cap) {
    this.buf = new Float32Array(cap);
    this.idx = 0;
  }
  reset() { this.idx = 0; }
  verts(stride) { return (this.idx / stride) | 0; }
  pushTri(p0, p1, p2, aux, matId) {
    if (this.idx + 24 > this.buf.length) return;
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const b = this.buf;
    for (const p of [p0, p1, p2]) {
      const i = this.idx;
      b[i] = p[0]; b[i + 1] = p[1]; b[i + 2] = p[2];
      b[i + 3] = nx; b[i + 4] = ny; b[i + 5] = nz;
      b[i + 6] = aux; b[i + 7] = matId;
      this.idx = i + 8;
    }
  }
  pushQuad(p0, p1, p2, p3, aux, matId) {
    this.pushTri(p0, p1, p2, aux, matId);
    this.pushTri(p0, p2, p3, aux, matId);
  }
  pushBox(cx, cy, cz, yaw, hx, hy, hz, aux, matId) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const xf = (lx, ly, lz) => [cx + lx * c + lz * s, cy + ly, cz - lx * s + lz * c];
    const p000 = xf(-hx, -hy, -hz), p100 = xf(hx, -hy, -hz);
    const p101 = xf(hx, -hy, hz), p001 = xf(-hx, -hy, hz);
    const p010 = xf(-hx, hy, -hz), p110 = xf(hx, hy, -hz);
    const p111 = xf(hx, hy, hz), p011 = xf(-hx, hy, hz);
    this.pushQuad(p001, p101, p111, p011, aux, matId);
    this.pushQuad(p100, p000, p010, p110, aux, matId);
    this.pushQuad(p101, p100, p110, p111, aux, matId);
    this.pushQuad(p000, p001, p011, p010, aux, matId);
    this.pushQuad(p011, p111, p110, p010, aux, matId);
  }
  pushColorVert(x, y, z, r, g, b, a) {
    if (this.idx + 7 > this.buf.length) return;
    const d = this.buf, i = this.idx;
    d[i] = x; d[i + 1] = y; d[i + 2] = z;
    d[i + 3] = r; d[i + 4] = g; d[i + 5] = b; d[i + 6] = a;
    this.idx = i + 7;
  }
  pushVolumetricCone(origin, dir, len, halfAngleRad, segs, r, g, b, alpha) {
    // Build orthonormal basis perpendicular to dir
    let ux = 0, uy = 1, uz = 0;
    if (Math.abs(dir[1]) > 0.9) { ux = 1; uy = 0; }
    let vx = dir[1] * uz - dir[2] * uy;
    let vy = dir[2] * ux - dir[0] * uz;
    let vz = dir[0] * uy - dir[1] * ux;
    const vl = Math.hypot(vx, vy, vz) || 1;
    vx /= vl; vy /= vl; vz /= vl;
    const wx = dir[1] * vz - dir[2] * vy;
    const wy = dir[2] * vx - dir[0] * vz;
    const wz = dir[0] * vy - dir[1] * vx;

    const rad = Math.tan(halfAngleRad) * len;
    const tip = origin;
    const baseCenter = [origin[0] + dir[0] * len, origin[1] + dir[1] * len, origin[2] + dir[2] * len];

    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const p0 = [
        baseCenter[0] + (vx * Math.cos(a0) + wx * Math.sin(a0)) * rad,
        baseCenter[1] + (vy * Math.cos(a0) + wy * Math.sin(a0)) * rad,
        baseCenter[2] + (vz * Math.cos(a0) + wz * Math.sin(a0)) * rad
      ];
      const p1 = [
        baseCenter[0] + (vx * Math.cos(a1) + wx * Math.sin(a1)) * rad,
        baseCenter[1] + (vy * Math.cos(a1) + wy * Math.sin(a1)) * rad,
        baseCenter[2] + (vz * Math.cos(a1) + wz * Math.sin(a1)) * rad
      ];
      this.pushColorVert(tip[0], tip[1], tip[2], r, g, b, alpha);
      this.pushColorVert(p0[0], p0[1], p0[2], r, g, b, 0.0);
      this.pushColorVert(p1[0], p1[1], p1[2], r, g, b, 0.0);
    }
  }
}

async function bootNightfallBastion3D() {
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
  if (!gl) throw new Error("WebGL2 required for NIGHTFALL BASTION 3D");

  const solidProg = compileProgram(gl, BASTION_VS, BASTION_FS);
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
    beamOriginA: gl.getUniformLocation(solidProg, "u_beamOriginA"),
    beamDirA: gl.getUniformLocation(solidProg, "u_beamDirA"),
    beamOriginB: gl.getUniformLocation(solidProg, "u_beamOriginB"),
    beamDirB: gl.getUniformLocation(solidProg, "u_beamDirB"),
    beamCosOuter: gl.getUniformLocation(solidProg, "u_beamCosOuter"),
    beamCosInner: gl.getUniformLocation(solidProg, "u_beamCosInner"),
    flashPos: gl.getUniformLocation(solidProg, "u_flashPos"),
    flashPower: gl.getUniformLocation(solidProg, "u_flashPower"),
    dawnRatio: gl.getUniformLocation(solidProg, "u_dawnRatio"),
    time: gl.getUniformLocation(solidProg, "u_time")
  };
  const uFx = {
    viewProj: gl.getUniformLocation(fxProg, "u_viewProj"),
    pointSize: gl.getUniformLocation(fxProg, "u_pointSize"),
    isPoint: gl.getUniformLocation(fxProg, "u_isPoint")
  };

  const solidMesh = new MeshBuffer(320000);
  const coneMesh = new MeshBuffer(64000);
  const lineMesh = new MeshBuffer(64000);
  const pointMesh = new MeshBuffer(48000);

  const params = new URLSearchParams(window.location.search);
  const initialAutopilot = params.get("autopilot") === "1" || params.get("ai") === "1";
  const initialSeed = Number(params.get("seed")) || cell.timing.defaultSeed;
  const rng = new SeededRng(initialSeed);
  const audio = new BastionNightAudio(cell.audio);

  const btnRepair = document.getElementById("btn-repair");
  const btnOverdrive = document.getElementById("btn-overdrive");
  const btnFlare = document.getElementById("btn-flare");
  const btnAuto = document.getElementById("btn-auto");
  const btnAudio = document.getElementById("btn-audio");

  const barricadeAngles = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];

  const sim = {
    seed: initialSeed,
    autopilot: initialAutopilot,
    frame: 0,
    elapsedSec: 0,
    fps: 60,
    score: 0,
    webglErrors: 0,
    drawCalls: 0,
    wave: 1,
    zombiesEliminated: 0,
    barricadesRepaired: 0,
    dawnsSurvived: 0,
    dawnTimerSec: cell.bastion.dawnDurationSec,
    searchlightAngle: 0.4,
    searchlightDist: 12.8,
    secondaryLightAngle: 3.5,
    repairCooldown: 0,
    overdriveTimer: 0,
    overdriveCooldown: 0,
    flareCooldown: 0,
    muzzleFlashPos: [0, 2.5, 0],
    muzzleFlashPower: 0,
    radarSweepAngle: 0,
    status: "MIDNIGHT WATCH // SEARCHLIGHTS ACTIVE",
    barricades: [],
    turrets: [],
    zombies: [],
    tracers: [],
    sparks: [],
    rain: [],
    spawnTimer: 0.4
  };

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || sim.seed || cell.timing.defaultSeed;
    rng.reset(sim.seed);
    audio.reset();
    sim.frame = 0;
    sim.elapsedSec = 0;
    sim.score = 0;
    sim.wave = 1;
    sim.zombiesEliminated = 0;
    sim.barricadesRepaired = 0;
    sim.dawnsSurvived = 0;
    sim.dawnTimerSec = cell.bastion.dawnDurationSec;
    sim.searchlightAngle = 0.35;
    sim.searchlightDist = 12.8;
    sim.secondaryLightAngle = Math.PI + 0.5;
    sim.repairCooldown = 0;
    sim.overdriveTimer = 0;
    sim.overdriveCooldown = 0;
    sim.flareCooldown = 0;
    sim.muzzleFlashPower = 0;
    sim.status = "MIDNIGHT WATCH // SEARCHLIGHTS ACTIVE";

    const rB = cell.bastion.courtyardRadius;
    sim.barricades = barricadeAngles.map((ang, idx) => ({
      id: idx,
      angle: ang,
      x: Math.cos(ang) * rB,
      z: Math.sin(ang) * rB,
      yaw: -ang + Math.PI * 0.5,
      hp: cell.bastion.barricadeMaxHp,
      maxHp: cell.bastion.barricadeMaxHp
    }));

    sim.turrets = [];
    for (let i = 0; i < cell.turrets.sentryCount; i++) {
      const ang = (i / cell.turrets.sentryCount) * Math.PI * 2 + 0.78;
      sim.turrets.push({
        x: Math.cos(ang) * (rB - 2.2),
        y: 2.35,
        z: Math.sin(ang) * (rB - 2.2),
        yaw: ang,
        cooldown: i * 0.08
      });
    }

    sim.zombies = [];
    for (let i = 0; i < 8; i++) {
      spawnZombie();
    }
    sim.tracers = [];
    sim.sparks = [];

    sim.rain = [];
    for (let i = 0; i < cell.bastion.rainStreaks; i++) {
      sim.rain.push({
        x: rng.range(-22, 22),
        y: rng.range(0.5, 18),
        z: rng.range(-22, 22),
        speed: rng.range(18, 26)
      });
    }
    syncUi();
  }

  function spawnZombie() {
    if (sim.zombies.length >= cell.horde.maxActive) return;
    const gateIdx = Math.floor(rng.next() * sim.barricades.length);
    const baseAng = sim.barricades[gateIdx].angle + rng.range(-0.36, 0.36);
    const dist = cell.bastion.outerPerimeter + rng.range(0, 3.5);
    const isBrute = rng.next() < cell.horde.bruteChance;
    const hp = cell.horde.baseHp * (isBrute ? 2.1 : 1.0) * (1 + (sim.wave - 1) * 0.15);
    sim.zombies.push({
      x: Math.cos(baseAng) * dist,
      z: Math.sin(baseAng) * dist,
      vx: 0,
      vz: 0,
      yaw: baseAng + Math.PI,
      hp,
      maxHp: hp,
      isBrute,
      speed: cell.horde.walkSpeed * (isBrute ? 0.78 : rng.range(0.92, 1.22)),
      gateIdx,
      stride: rng.range(0, 6.28),
      painted: false,
      attackCooldown: 0
    });
  }

  function emitSparks3D(x, y, z, count, r, g, b) {
    for (let i = 0; i < count; i++) {
      if (sim.sparks.length > 320) sim.sparks.shift();
      const a = rng.range(0, Math.PI * 2);
      const spd = rng.range(2.5, 9.5);
      sim.sparks.push({
        x, y, z,
        vx: Math.cos(a) * spd,
        vy: rng.range(1.5, 6.5),
        vz: Math.sin(a) * spd,
        r, g, b,
        life: rng.range(0.25, 0.62),
        maxLife: 0.62
      });
    }
  }

  function triggerRepairBarricades() {
    if (sim.repairCooldown > 0) return;
    sim.repairCooldown = cell.bastion.repairCooldownSec;
    let repairedAny = false;
    for (const b of sim.barricades) {
      if (b.hp < b.maxHp) {
        b.hp = Math.min(b.maxHp, b.hp + cell.bastion.repairAmount);
        emitSparks3D(b.x, 1.2, b.z, 14, 1.0, 0.82, 0.28);
        repairedAny = true;
      }
    }
    if (repairedAny) {
      sim.barricadesRepaired++;
      sim.score += cell.horde.repairScore;
      sim.status = `TIMBER & STEEL BARRICADES REINFORCED (#${sim.barricadesRepaired})`;
      audio.emit("pickup", 0.92, sim.elapsedSec);
    }
  }

  function triggerSentryOverdrive() {
    if (sim.overdriveCooldown > 0) return;
    sim.overdriveTimer = cell.turrets.overdriveDurationSec;
    sim.overdriveCooldown = cell.turrets.overdriveCooldownSec;
    sim.status = "SENTRY TURRET OVERDRIVE // RAPID SUPPRESSION!";
    audio.emit("boost", 1.0, sim.elapsedSec);
    syncUi();
  }

  function triggerShockFlare() {
    if (sim.flareCooldown > 0) return;
    sim.flareCooldown = 3.5;
    sim.muzzleFlashPos = [0, 6.5, 0];
    sim.muzzleFlashPower = 3.2;
    for (const z of sim.zombies) {
      const d = Math.hypot(z.x, z.z) || 1;
      if (d < 16.5) {
        z.hp -= 28;
        z.vx += (z.x / d) * 8.5;
        z.vz += (z.z / d) * 8.5;
      }
    }
    emitSparks3D(0, 4.5, 0, 28, 0.45, 1.0, 0.78);
    sim.status = "COURTYARD SHOCK FLARE DETONATED!";
    audio.emit("shockwave", 1.1, sim.elapsedSec);
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    audio.updateRain();

    sim.repairCooldown = Math.max(0, sim.repairCooldown - dt);
    sim.overdriveTimer = Math.max(0, sim.overdriveTimer - dt);
    sim.overdriveCooldown = Math.max(0, sim.overdriveCooldown - dt);
    sim.flareCooldown = Math.max(0, sim.flareCooldown - dt);
    sim.muzzleFlashPower = Math.max(0, sim.muzzleFlashPower - dt * 11.0);
    sim.radarSweepAngle = (sim.radarSweepAngle + dt * 2.4) % (Math.PI * 2);
    sim.secondaryLightAngle += dt * 0.65;

    // Dawn Countdown Survival Clock!
    sim.dawnTimerSec -= dt;
    if (sim.dawnTimerSec <= 0) {
      sim.dawnsSurvived++;
      sim.wave++;
      sim.dawnTimerSec = cell.bastion.dawnDurationSec;
      sim.score += cell.horde.dawnBonusScore;
      sim.status = `DAWN BREAK SURVIVED (#${sim.dawnsSurvived}) // NIGHT WAVE ${sim.wave}`;
      for (const b of sim.barricades) b.hp = b.maxHp;
      audio.emit("wave_clear", 1.18, sim.elapsedSec);
    }

    // Spawn nocturnal horde waves
    sim.spawnTimer -= dt;
    if (sim.spawnTimer <= 0) {
      sim.spawnTimer = cell.horde.spawnIntervalSec / (1 + (sim.wave - 1) * 0.12);
      spawnZombie();
    }

    // Deterministic AI Warden Autopilot:
    // Tracks closest/densest horde cluster with primary volumetric searchlight, triggers barricade repairs & sentry overdrive!
    if (sim.autopilot) {
      if (sim.zombies.length > 0) {
        let urgent = sim.zombies[0];
        let bestD = 999;
        for (const z of sim.zombies) {
          const d = Math.hypot(z.x, z.z);
          if (d < bestD) { bestD = d; urgent = z; }
        }
        const targetAng = Math.atan2(urgent.z, urgent.x);
        let diff = targetAng - sim.searchlightAngle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        sim.searchlightAngle += clamp(diff, -2.8 * dt, 2.8 * dt);
        sim.searchlightDist = lerp(sim.searchlightDist, clamp(bestD, 7.5, 17.5), dt * 4.0);
      } else {
        sim.searchlightAngle += dt * 0.9;
      }

      const damaged = sim.barricades.some((b) => b.hp < b.maxHp * 0.78);
      if (damaged && sim.repairCooldown <= 0) triggerRepairBarricades();
      if (sim.zombies.length >= 9 && sim.overdriveCooldown <= 0) triggerSentryOverdrive();
      if (sim.zombies.some((z) => Math.hypot(z.x, z.z) < 9.6) && sim.flareCooldown <= 0) triggerShockFlare();
    }

    const spotX = Math.cos(sim.searchlightAngle) * sim.searchlightDist;
    const spotZ = Math.sin(sim.searchlightAngle) * sim.searchlightDist;
    const spot2X = Math.cos(sim.secondaryLightAngle) * 13.0;
    const spot2Z = Math.sin(sim.secondaryLightAngle) * 13.0;

    // Step zombies, barricade attacks & knockback physics
    for (let i = sim.zombies.length - 1; i >= 0; i--) {
      const z = sim.zombies[i];
      const bar = sim.barricades[z.gateIdx];
      z.stride += dt * 7.5;
      z.attackCooldown = Math.max(0, z.attackCooldown - dt);

      // Check if illuminated by either Volumetric Searchlight cone!
      const dSpot1 = Math.hypot(z.x - spotX, z.z - spotZ);
      const dSpot2 = Math.hypot(z.x - spot2X, z.z - spot2Z);
      z.painted = dSpot1 < 4.6 || dSpot2 < 3.8;

      const distCenter = Math.hypot(z.x, z.z) || 1;
      const stopRadius = bar.hp > 0 ? cell.bastion.courtyardRadius + 0.95 : 2.8;

      if (distCenter > stopRadius) {
        const tx = bar.hp > 0 ? bar.x : 0;
        const tz = bar.hp > 0 ? bar.z : 0;
        const dx = tx - z.x, dz = tz - z.z;
        const dl = Math.hypot(dx, dz) || 1;
        z.yaw = Math.atan2(dx, dz);
        z.x += ((dx / dl) * z.speed + z.vx) * dt;
        z.z += ((dz / dl) * z.speed + z.vz) * dt;
      } else if (bar.hp > 0) {
        // Claw timber-and-steel barricade!
        z.x += z.vx * dt;
        z.z += z.vz * dt;
        if (z.attackCooldown <= 0) {
          z.attackCooldown = 0.65;
          bar.hp = Math.max(0, bar.hp - (z.isBrute ? 18 : 10));
          emitSparks3D(bar.x, 1.0, bar.z, 5, 1.0, 0.55, 0.22);
          audio.emit("hit", 0.68, sim.elapsedSec);
        }
      } else {
        // Push back from central bastion beacon
        z.vx += (z.x / distCenter) * 7.0;
        z.vz += (z.z / distCenter) * 7.0;
      }

      z.vx *= Math.pow(0.06, dt);
      z.vz *= Math.pow(0.06, dt);

      if (z.hp <= 0) {
        sim.zombiesEliminated++;
        sim.score += cell.horde.eliminateScore * (z.isBrute ? 2 : 1);
        emitSparks3D(z.x, 1.1, z.z, 16, 0.36, 1.0, 0.64);
        sim.zombies.splice(i, 1);
      }
    }

    // Step Automated Sentry Turrets (prioritize Searchlight-painted targets + physics knockback!)
    const fireInterval = sim.overdriveTimer > 0
      ? cell.turrets.fireIntervalSec * 0.48
      : cell.turrets.fireIntervalSec;

    for (const t of sim.turrets) {
      t.cooldown = Math.max(0, t.cooldown - dt);
      if (t.cooldown > 0 || sim.zombies.length === 0) continue;

      let bestZ = null;
      let bestScore = -1e9;
      for (const z of sim.zombies) {
        const d = Math.hypot(z.x - t.x, z.z - t.z);
        if (d > cell.turrets.range) continue;
        const priority = (z.painted ? 35 : 0) - d;
        if (priority > bestScore) {
          bestScore = priority;
          bestZ = z;
        }
      }

      if (bestZ) {
        t.cooldown = fireInterval;
        t.yaw = Math.atan2(bestZ.x - t.x, bestZ.z - t.z);
        const dmg = cell.turrets.bulletDamage * (bestZ.painted ? cell.searchlight.vulnerabilityMult : 1.0);
        bestZ.hp -= dmg;

        // Physics impulse knockback away from sentry turret!
        const dx = bestZ.x - t.x, dz = bestZ.z - t.z;
        const dl = Math.hypot(dx, dz) || 1;
        const imp = cell.turrets.knockbackImpulse * (bestZ.isBrute ? 0.55 : 1.0);
        bestZ.vx += (dx / dl) * imp;
        bestZ.vz += (dz / dl) * imp;

        // Dynamic Muzzle-Flash Light & Tracer!
        const muzzleX = t.x + (dx / dl) * 0.85;
        const muzzleZ = t.z + (dz / dl) * 0.85;
        sim.muzzleFlashPos = [muzzleX, t.y + 0.35, muzzleZ];
        sim.muzzleFlashPower = 2.15;

        sim.tracers.push({
          x0: muzzleX, y0: t.y + 0.25, z0: muzzleZ,
          x1: bestZ.x, y1: 1.15, z1: bestZ.z,
          crit: bestZ.painted,
          life: 0.09
        });
        emitSparks3D(bestZ.x, 1.15, bestZ.z, 5, 1.0, 0.84, 0.32);
        audio.emit("fire", 0.72, sim.elapsedSec);
      }
    }

    for (let i = sim.tracers.length - 1; i >= 0; i--) {
      sim.tracers[i].life -= dt;
      if (sim.tracers[i].life <= 0) sim.tracers.splice(i, 1);
    }
    for (let i = sim.sparks.length - 1; i >= 0; i--) {
      const sp = sim.sparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;
      sp.vy -= 14.0 * dt;
      sp.life -= dt;
      if (sp.life <= 0) sim.sparks.splice(i, 1);
    }
    for (const r of sim.rain) {
      r.y -= r.speed * dt;
      r.x -= 2.4 * dt;
      if (r.y < 0.1) {
        r.y = 18.0;
        r.x = rng.range(-22, 22);
        r.z = rng.range(-22, 22);
      }
    }

    sim.score += dt * 85;
  }

  function render3DBastion(checkErr = false) {
    solidMesh.reset();
    coneMesh.reset();
    lineMesh.reset();
    pointMesh.reset();

    const t = sim.elapsedSec;
    const dawnRatio = clamp(1 - sim.dawnTimerSec / cell.bastion.dawnDurationSec, 0, 1);

    // 1. Rain-Slicked Cobblestone Courtyard Grid (subdivided quads for smooth spotlight & muzzle-flash shading!)
    const gridN = 18;
    const halfSpan = 23.0;
    const step = (halfSpan * 2) / gridN;
    for (let gx = 0; gx < gridN; gx++) {
      for (let gz = 0; gz < gridN; gz++) {
        const x0 = -halfSpan + gx * step;
        const z0 = -halfSpan + gz * step;
        solidMesh.pushQuad(
          [x0, 0, z0 + step],
          [x0 + step, 0, z0 + step],
          [x0 + step, 0, z0],
          [x0, 0, z0],
          0.0,
          0.0
        );
      }
    }

    // 2. Central Searchlight Watchtower, Corner Bastion Towers, Battlement Walls & Warm Braziers
    solidMesh.pushBox(0, 2.8, 0, 0, 1.35, 2.8, 1.35, 0.0, 1.0);
    solidMesh.pushBox(0, 5.95, 0, sim.searchlightAngle, 0.85, 0.45, 0.85, 1.0, 3.0);
    solidMesh.pushBox(0, 6.55, 0, 0, 0.45, 0.35, 0.45, 1.0, 5.0);

    const rB = cell.bastion.courtyardRadius;
    for (let i = 0; i < 4; i++) {
      const cornerAng = (i + 0.5) * Math.PI * 0.5;
      const cx = Math.cos(cornerAng) * rB;
      const cz = Math.sin(cornerAng) * rB;
      // Corner masonry bastion tower + glowing amber brazier
      solidMesh.pushBox(cx, 1.65, cz, cornerAng, 1.35, 1.65, 1.35, 0.0, 1.0);
      solidMesh.pushBox(cx, 3.55, cz, cornerAng, 0.42, 0.28, 0.42, 0.0, 5.0);
      pointMesh.pushColorVert(cx, 3.9, cz, 1.0, 0.72, 0.24, 0.9);

      // Flanking curtain walls leaving breach gate opening for the modular barricade
      for (const offset of [-0.36, 0.36]) {
        const wAng = cornerAng + offset;
        solidMesh.pushBox(Math.cos(wAng) * rB, 1.1, Math.sin(wAng) * rB, -wAng + Math.PI * 0.5, 1.25, 1.1, 0.45, 0.0, 1.0);
      }
    }

    // 3. Modular Destructible / Repairable Timber-and-Steel Barricades (4 gates)
    for (const b of sim.barricades) {
      const hpFrac = clamp(b.hp / b.maxHp, 0, 1);
      if (hpFrac <= 0.02) continue;
      const planks = Math.max(1, Math.ceil(hpFrac * 3));
      for (let p = 0; p < planks; p++) {
        solidMesh.pushBox(b.x, 0.38 + p * 0.52, b.z, b.yaw, 2.05, 0.20, 0.28, hpFrac, 2.0);
      }
      // Steel cross-posts
      solidMesh.pushBox(b.x, 0.85 * hpFrac, b.z, b.yaw, 0.24, 0.85 * hpFrac, 0.36, 0.0, 3.0);
    }

    // 4. Automated Twin-Barrel Sentry Turrets
    for (const tr of sim.turrets) {
      solidMesh.pushBox(tr.x, 1.05, tr.z, 0, 0.65, 1.05, 0.65, 0.0, 1.0);
      solidMesh.pushBox(tr.x, tr.y, tr.z, tr.yaw, 0.52, 0.36, 0.62, sim.overdriveTimer > 0 ? 1.0 : 0.0, 3.0);
      const bx = tr.x + Math.sin(tr.yaw) * 0.72;
      const bz = tr.z + Math.cos(tr.yaw) * 0.72;
      solidMesh.pushBox(bx, tr.y + 0.05, bz, tr.yaw, 0.24, 0.12, 0.55, 1.0, 3.0);
    }

    // 5. Advancing Nocturnal Zombie Horde (articulated 3D torso, head, reaching arms & striding legs)
    for (const z of sim.zombies) {
      const sc = z.isBrute ? 1.42 : 1.0;
      const bob = Math.abs(Math.sin(z.stride)) * 0.12;
      const aux = z.painted ? 1.0 : 0.0;
      solidMesh.pushBox(z.x, (0.95 + bob) * sc, z.z, z.yaw, 0.34 * sc, 0.48 * sc, 0.24 * sc, aux, 4.0);
      solidMesh.pushBox(z.x, (1.62 + bob) * sc, z.z, z.yaw, 0.24 * sc, 0.24 * sc, 0.24 * sc, aux, 4.0);
      // Outstretched zombie arms
      const ax = z.x + Math.sin(z.yaw) * 0.48 * sc;
      const az = z.z + Math.cos(z.yaw) * 0.48 * sc;
      solidMesh.pushBox(ax, (1.18 + bob) * sc, az, z.yaw, 0.32 * sc, 0.11 * sc, 0.36 * sc, aux, 4.0);
    }

    // 6. Dual Volumetric Searchlight Cones, Turret Tracers, Rain Streaks & Sparks
    const beamOriginA = [0, cell.searchlight.towerHeight, 0];
    const targetA = [
      Math.cos(sim.searchlightAngle) * sim.searchlightDist,
      0,
      Math.sin(sim.searchlightAngle) * sim.searchlightDist
    ];
    let dirA = [targetA[0] - beamOriginA[0], targetA[1] - beamOriginA[1], targetA[2] - beamOriginA[2]];
    const lenA = Math.hypot(dirA[0], dirA[1], dirA[2]) || 1;
    dirA = [dirA[0] / lenA, dirA[1] / lenA, dirA[2] / lenA];

    const beamOriginB = [0, cell.searchlight.towerHeight - 0.3, 0];
    const targetB = [
      Math.cos(sim.secondaryLightAngle) * 13.0,
      0,
      Math.sin(sim.secondaryLightAngle) * 13.0
    ];
    let dirB = [targetB[0] - beamOriginB[0], targetB[1] - beamOriginB[1], targetB[2] - beamOriginB[2]];
    const lenB = Math.hypot(dirB[0], dirB[1], dirB[2]) || 1;
    dirB = [dirB[0] / lenB, dirB[1] / lenB, dirB[2] / lenB];

    const halfRad = (cell.searchlight.coneHalfAngleDeg * Math.PI) / 180;
    coneMesh.pushVolumetricCone(beamOriginA, dirA, lenA * 1.05, halfRad, 18, 0.62, 0.95, 1.0, 0.24);
    coneMesh.pushVolumetricCone(beamOriginA, dirA, lenA * 1.02, halfRad * 0.48, 14, 0.92, 0.99, 1.0, 0.28);
    coneMesh.pushVolumetricCone(beamOriginB, dirB, lenB * 1.04, halfRad * 0.85, 16, 0.45, 0.92, 0.82, 0.18);

    // Tracers
    for (const tr of sim.tracers) {
      const r = tr.crit ? 1.0 : 0.45;
      const g = 1.0;
      const b = tr.crit ? 0.38 : 0.78;
      lineMesh.pushColorVert(tr.x0, tr.y0, tr.z0, r, g, b, 0.96);
      lineMesh.pushColorVert(tr.x1, tr.y1, tr.z1, 1.0, 0.95, 0.75, 0.96);
    }

    // Midnight Rain Streaks
    for (const rn of sim.rain) {
      lineMesh.pushColorVert(rn.x, rn.y, rn.z, 0.52, 0.76, 0.98, 0.34);
      lineMesh.pushColorVert(rn.x - 0.12, rn.y - 0.85, rn.z, 0.68, 0.88, 1.0, 0.10);
    }

    // Sparks
    for (const sp of sim.sparks) {
      const a = clamp(sp.life / sp.maxLife, 0, 1);
      pointMesh.pushColorVert(sp.x, sp.y, sp.z, sp.r, sp.g, sp.b, a);
    }

    const camSway = Math.sin(t * 0.16) * 0.22;
    const eye = [
      Math.sin(camSway) * cell.camera.orbitRadius,
      cell.camera.orbitHeight,
      Math.cos(camSway) * cell.camera.orbitRadius
    ];
    const proj = mat4Perspective(
      (cell.display.fovDeg * Math.PI) / 180,
      glCanvas.width / glCanvas.height,
      cell.display.nearClip,
      cell.display.farClip
    );
    const view = mat4LookAt(eye, [0, 1.2, 0], [0, 1, 0]);
    const viewProj = mat4Mul(proj, view);

    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(
      lerp(0.035, 0.11, dawnRatio),
      lerp(0.062, 0.11, dawnRatio),
      lerp(0.125, 0.19, dawnRatio),
      1.0
    );
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    let draws = 0;
    const sVerts = solidMesh.verts(8);
    if (sVerts > 0) {
      gl.useProgram(solidProg);
      gl.uniformMatrix4fv(uSolid.viewProj, false, viewProj);
      gl.uniform3fv(uSolid.camPos, new Float32Array(eye));
      gl.uniform3fv(uSolid.beamOriginA, new Float32Array(beamOriginA));
      gl.uniform3fv(uSolid.beamDirA, new Float32Array(dirA));
      gl.uniform3fv(uSolid.beamOriginB, new Float32Array(beamOriginB));
      gl.uniform3fv(uSolid.beamDirB, new Float32Array(dirB));
      gl.uniform1f(uSolid.beamCosOuter, Math.cos(halfRad * 1.18));
      gl.uniform1f(uSolid.beamCosInner, Math.cos(halfRad * 0.35));
      gl.uniform3fv(uSolid.flashPos, new Float32Array(sim.muzzleFlashPos));
      gl.uniform1f(uSolid.flashPower, sim.muzzleFlashPower);
      gl.uniform1f(uSolid.dawnRatio, dawnRatio);
      gl.uniform1f(uSolid.time, t);

      gl.bindVertexArray(solidVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, solidVbo);
      gl.bufferData(gl.ARRAY_BUFFER, solidMesh.buf.subarray(0, solidMesh.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, sVerts);
      draws++;
    }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    gl.useProgram(fxProg);
    gl.uniformMatrix4fv(uFx.viewProj, false, viewProj);

    if (lineMesh.verts(7) > 0) {
      gl.uniform1i(uFx.isPoint, 0);
      gl.bindVertexArray(fxVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
      gl.bufferData(gl.ARRAY_BUFFER, lineMesh.buf.subarray(0, lineMesh.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINES, 0, lineMesh.verts(7));
      draws++;
    }
    if (coneMesh.verts(7) > 0) {
      gl.uniform1i(uFx.isPoint, 0);
      gl.bindVertexArray(fxVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
      gl.bufferData(gl.ARRAY_BUFFER, coneMesh.buf.subarray(0, coneMesh.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, coneMesh.verts(7));
      draws++;
    }
    if (pointMesh.verts(7) > 0) {
      gl.uniform1i(uFx.isPoint, 1);
      gl.uniform1f(uFx.pointSize, 24.0);
      gl.bindVertexArray(fxVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
      gl.bufferData(gl.ARRAY_BUFFER, pointMesh.buf.subarray(0, pointMesh.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.POINTS, 0, pointMesh.verts(7));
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

  function drawBastionHud(ctx) {
    const W = stageCanvas.width;
    const dawnFrac = clamp(1 - sim.dawnTimerSec / cell.bastion.dawnDurationSec, 0, 1);
    const clockHour = 4 + Math.floor(dawnFrac * 2);
    const clockMin = Math.floor((dawnFrac * 120) % 60);
    const clockStr = `0${clockHour}:${String(clockMin).padStart(2, "0")} -> 06:00 DAWN`;

    ctx.save();
    const topGrad = ctx.createLinearGradient(0, 0, 0, 76);
    topGrad.addColorStop(0, "rgba(4, 10, 18, 0.88)");
    topGrad.addColorStop(1, "rgba(4, 10, 18, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 76);

    ctx.fillStyle = "#5cf2a8";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION NIGHTFALL BASTION 3D // VOLUMETRIC SEARCHLIGHTS & BARRICADE SURVIVAL", 18, 20);
    ctx.fillStyle = "#eef6ff";
    ctx.font = "700 17.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("NIGHTFALL BASTION 3D: Searchlight Barricade & Horde Survival", 18, 41);
    ctx.fillStyle = "#ffd37a";
    ctx.font = "600 11px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `DAWN CLOCK: ${clockStr} (${sim.dawnTimerSec.toFixed(1)}s)  |  WARDEN: ${sim.autopilot ? "AI AUTOPILOT" : "MANUAL COMMAND"}`,
      18, 59
    );

    // Top-right Scoreboard & Dawn Countdown Pill
    ctx.fillStyle = "rgba(6, 16, 26, 0.86)";
    ctx.strokeStyle = "rgba(92, 242, 168, 0.45)";
    ctx.beginPath();
    ctx.roundRect(W - 408, 12, 390, 50, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#5cf2a8";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 394, 30);
    ctx.fillStyle = "#ffd37a";
    ctx.fillText(`ELIMINATED ${sim.zombiesEliminated} | WAVE ${sim.wave}`, W - 324, 30);
    ctx.fillStyle = "#68ecff";
    ctx.textAlign = "right";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 28, 30);
    ctx.textAlign = "left";

    // Dawn progress bar
    ctx.fillStyle = "rgba(12, 26, 36, 0.9)";
    ctx.fillRect(W - 394, 38, 362, 10);
    const dg = ctx.createLinearGradient(W - 394, 0, W - 32, 0);
    dg.addColorStop(0, "#38c8ff");
    dg.addColorStop(1, "#ffbe48");
    ctx.fillStyle = dg;
    ctx.fillRect(W - 393, 39, 360 * dawnFrac, 8);

    // Left Fortification & Barricade Integrity Panel
    const lpX = 16, lpY = 78, lpW = 264, lpH = 172;
    ctx.fillStyle = "rgba(6, 15, 24, 0.80)";
    ctx.strokeStyle = "rgba(92, 242, 168, 0.32)";
    ctx.beginPath();
    ctx.roundRect(lpX, lpY, lpW, lpH, 9);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#5cf2a8";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText("BARRICADE & SENTRY TELEMETRY", lpX + 12, lpY + 19);

    const gates = ["EAST GATE", "SOUTH GATE", "WEST GATE", "NORTH GATE"];
    for (let i = 0; i < sim.barricades.length; i++) {
      const b = sim.barricades[i];
      const frac = clamp(b.hp / b.maxHp, 0, 1);
      const y = lpY + 40 + i * 24;
      ctx.fillStyle = "#98bcce";
      ctx.fillText(gates[i], lpX + 12, y);
      ctx.fillStyle = "rgba(12, 24, 34, 0.9)";
      ctx.fillRect(lpX + 104, y - 9, 102, 10);
      ctx.fillStyle = frac > 0.45 ? "#5cf2a8" : "#ff7842";
      ctx.fillRect(lpX + 105, y - 8, 100 * frac, 8);
      ctx.fillStyle = "#eef6ff";
      ctx.textAlign = "right";
      ctx.fillText(`${Math.round(frac * 100)}%`, lpX + lpW - 12, y);
      ctx.textAlign = "left";
    }
    ctx.fillStyle = "#ffd37a";
    ctx.fillText(
      `REPAIRS ${sim.barricadesRepaired} | DAWNS ${sim.dawnsSurvived} | ${sim.overdriveTimer > 0 ? "OVERDRIVE!" : "SENTRIES OK"}`,
      lpX + 12, lpY + 154
    );

    // Right Tactical Perimeter Sonar Radar Scope
    const rpW = 190, rpH = 198, rpX = W - rpW - 16, rpY = 78;
    ctx.fillStyle = "rgba(6, 15, 24, 0.82)";
    ctx.strokeStyle = "rgba(92, 242, 168, 0.34)";
    ctx.beginPath();
    ctx.roundRect(rpX, rpY, rpW, rpH, 9);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#5cf2a8";
    ctx.font = "700 10px Consolas, 'Courier New', monospace";
    ctx.fillText("NOCTURNAL PERIMETER RADAR", rpX + 12, rpY + 18);

    const cx = rpX + rpW * 0.5, cy = rpY + 108, rad = 74;
    ctx.fillStyle = "rgba(3, 10, 16, 0.92)";
    ctx.strokeStyle = "rgba(92, 242, 168, 0.35)";
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const sc = rad / 23.0;
    // Searchlight radar wedge
    ctx.fillStyle = "rgba(120, 238, 255, 0.22)";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, rad * 0.92, sim.searchlightAngle - 0.30, sim.searchlightAngle + 0.30);
    ctx.closePath();
    ctx.fill();

    // Courtyard perimeter ring
    ctx.strokeStyle = "rgba(255, 204, 102, 0.48)";
    ctx.beginPath();
    ctx.arc(cx, cy, cell.bastion.courtyardRadius * sc, 0, Math.PI * 2);
    ctx.stroke();

    // Zombies on radar
    for (const z of sim.zombies) {
      ctx.fillStyle = z.painted ? "#ffdf68" : "#ff4e4e";
      ctx.beginPath();
      ctx.arc(cx + z.x * sc, cy + z.z * sc, z.isBrute ? 3.8 : 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Sentries
    for (const tr of sim.turrets) {
      ctx.fillStyle = "#5cf2a8";
      ctx.fillRect(cx + tr.x * sc - 2, cy + tr.z * sc - 2, 4, 4);
    }

    ctx.restore();
  }

  function renderComposite(checkErr = false) {
    render3DBastion(checkErr);
    stageCtx.drawImage(glCanvas, 0, 0, stageCanvas.width, stageCanvas.height);
    drawBastionHud(stageCtx);
  }

  function syncUi() {
    if (btnAuto) {
      btnAuto.classList.toggle("active", sim.autopilot);
      btnAuto.textContent = sim.autopilot ? "AI WARDEN PILOT: ON [P]" : "AI WARDEN PILOT [P]";
    }
    if (btnOverdrive) btnOverdrive.classList.toggle("active", sim.overdriveTimer > 0);
    if (btnAudio) btnAudio.textContent = audio.muted ? "MUTED [M]" : "RAIN AUDIO [M]";
  }

  // Interactive Searchlight Aim & Fortress Commands
  let aiming = false;
  const aimFromPointer = (e) => {
    const rect = stageCanvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
    sim.autopilot = false;
    sim.searchlightAngle = Math.atan2(ny, nx);
    sim.searchlightDist = clamp(Math.hypot(nx, ny) * 20.0, 6.5, 18.5);
    syncUi();
  };
  stageCanvas.addEventListener("pointerdown", (e) => {
    audio.unlock();
    aiming = true;
    aimFromPointer(e);
  });
  window.addEventListener("pointermove", (e) => {
    if (aiming) aimFromPointer(e);
  });
  window.addEventListener("pointerup", () => { aiming = false; });

  if (btnRepair) {
    btnRepair.addEventListener("click", () => {
      audio.unlock();
      triggerRepairBarricades();
    });
  }
  if (btnOverdrive) {
    btnOverdrive.addEventListener("click", () => {
      audio.unlock();
      triggerSentryOverdrive();
    });
  }
  if (btnFlare) {
    btnFlare.addEventListener("click", () => {
      audio.unlock();
      triggerShockFlare();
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

  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    if (e.code === "Space" || e.code === "KeyF") {
      triggerRepairBarricades();
    } else if (e.code === "KeyE") {
      triggerSentryOverdrive();
    } else if (e.code === "KeyQ") {
      triggerShockFlare();
    } else if (e.code === "KeyP") {
      sim.autopilot = !sim.autopilot;
      syncUi();
    } else if (e.code === "KeyM") {
      audio.muted = !audio.muted;
      syncUi();
    } else if (e.code === "KeyR") {
      resetSimulation(sim.seed);
    } else if (e.code === "KeyA" || e.code === "ArrowLeft") {
      sim.autopilot = false;
      sim.searchlightAngle -= 0.16;
      syncUi();
    } else if (e.code === "KeyD" || e.code === "ArrowRight") {
      sim.autopilot = false;
      sim.searchlightAngle += 0.16;
      syncUi();
    }
  });

  function buildTeleionState() {
    const avgIntegrity = sim.barricades.reduce((s, b) => s + b.hp / b.maxHp, 0) / Math.max(1, sim.barricades.length);
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      wave: sim.wave,
      zombies_eliminated: sim.zombiesEliminated,
      barricades_repaired: sim.barricadesRepaired,
      barricade_integrity_pct: Math.round(avgIntegrity * 100),
      dawn_countdown_sec: Number(sim.dawnTimerSec.toFixed(1)),
      dawns_survived: sim.dawnsSurvived,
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
      wave: st.wave,
      zombies_eliminated: st.zombies_eliminated,
      barricades_repaired: st.barricades_repaired,
      dawn_countdown_sec: st.dawn_countdown_sec,
      entities: sim.zombies.length + sim.turrets.length + sim.barricades.length + sim.rain.length + sim.sparks.length,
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

bootNightfallBastion3D().catch((err) => {
  console.error("[NIGHTFALL BASTION 3D] Boot failed:", err);
});
