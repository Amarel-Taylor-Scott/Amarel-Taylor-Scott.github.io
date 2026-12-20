/**
 * STRATA-BIM 3D: Parametric Megastructure & Seismic Damper Lab (bim_structural_architect_3d)
 * Pure 60fps WebGL2 (GLSL 300 es) 3D structural engineering & supertall seismic simulator:
 * - 24-story tiered steel-and-glass diagrid megastructure on a foundation shake-table grid
 * - Toggleable AIA/NCS engineering layers: S-GRID, M-HVAC, A-GLAZ, and X-RAY load-path isolines
 * - Suspended 730-ton Golden Tuned-Mass-Damper (TMD) pendulum sphere + hydraulic viscous bumpers
 *   counter-oscillating against Magnitude 5.0 - 8.5 P/S-wave seismic ground motion
 * - Real-time column inter-story drift & axial stress FEA shader + Outrigger BRB reinforcement
 * - Live BOM/tonnage schedule, P/S seismograph, and TMD phase-portrait HUD
 * - WebAudio seismic P/S rumble + structural harmonic chimes + deterministic AI autopilot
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

class SeismicAudioBus {
  constructor(cfg) {
    this.cfg = cfg;
    this.events = [];
    this.lastByType = new Map();
    this.ctx = null;
    this.noiseBuffer = null;
    this.rumbleOsc = null;
    this.subOsc = null;
    this.rumbleGain = null;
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
      const len = Math.floor(sr * 0.5);
      this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
      const ch = this.noiseBuffer.getChannelData(0);
      let s = 7919;
      for (let i = 0; i < len; i++) {
        s = (s * 16807) % 2147483647;
        ch[i] = (s / 1073741823.5) - 1;
      }
      this.rumbleOsc = this.ctx.createOscillator();
      this.subOsc = this.ctx.createOscillator();
      this.rumbleGain = this.ctx.createGain();
      this.rumbleOsc.type = "triangle";
      this.subOsc.type = "sine";
      this.rumbleOsc.frequency.value = this.cfg.rumbleBaseHz;
      this.subOsc.frequency.value = this.cfg.rumbleBaseHz * 0.65;
      this.rumbleGain.gain.value = 0.0;
      this.rumbleOsc.connect(this.rumbleGain);
      this.subOsc.connect(this.rumbleGain);
      this.rumbleGain.connect(this.ctx.destination);
      this.rumbleOsc.start();
      this.subOsc.start();
    } catch {
      this.ctx = null;
    }
  }
  updateSeismicRumble(magnitude, pgaG) {
    if (!this.ctx || !this.rumbleGain || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const gainTarget = this.muted ? 0.0 : clamp(0.012 + pgaG * 0.065, 0.0, 0.085);
    const f1 = this.cfg.rumbleBaseHz + (magnitude - 5.0) * this.cfg.rumbleMagHzScale;
    this.rumbleOsc.frequency.setTargetAtTime(f1, now, 0.08);
    this.subOsc.frequency.setTargetAtTime(f1 * 0.62, now, 0.08);
    this.rumbleGain.gain.setTargetAtTime(gainTarget, now, 0.09);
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
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = patch.wave || "sine";
      osc.frequency.setValueAtTime(Math.max(22, patch.freqStart), now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(22, patch.freqEnd), now + dur);
      g.gain.setValueAtTime(Math.max(0.0001, gainVal), now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);

      // Harmonic overtone bell for structural chimes
      if (type === "gate" || type === "wave_clear" || type === "pickup") {
        const bell = this.ctx.createOscillator();
        const bg = this.ctx.createGain();
        bell.type = "sine";
        bell.frequency.setValueAtTime(patch.freqEnd * 1.498, now);
        bg.gain.setValueAtTime(Math.max(0.0001, gainVal * 0.42), now);
        bg.gain.exponentialRampToValueAtTime(0.0001, now + dur * 1.25);
        bell.connect(bg);
        bg.connect(this.ctx.destination);
        bell.start(now);
        bell.stop(now + dur * 1.28);
      }

      if (patch.noise > 0.02 && this.noiseBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const ng = this.ctx.createGain();
        ng.gain.setValueAtTime(Math.max(0.0001, gainVal * patch.noise), now);
        ng.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.85);
        src.connect(ng);
        ng.connect(this.ctx.destination);
        src.start(now);
        src.stop(now + dur);
      }
    } catch {
      // Safe headless fallback
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

// Material IDs in WebGL2 shader:
// 0.0 = S-GRID Structural Steel (FEA drift/axial stress heatmap + isolines)
// 1.0 = M-HVAC Mechanical Core & Chilled-Water / Air Risers (copper-cyan metallic PBR)
// 2.0 = A-GLAZ Architectural Curtain-Wall Glass (Fresnel sky reflection + warm office bands)
// 3.0 = Golden Tuned-Mass-Damper (TMD) Sphere & Hydraulic Pistons (warm brushed gold + specular bloom)
// 4.0 = Outrigger Buckling-Restrained Brace (BRB) Reinforcement (golden-cyan high-strength alloy)
// 5.0 = Foundation Shake-Table Concrete Slab & Pile Cap

const BIM_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in float a_stress;
layout(location = 3) in float a_matId;

uniform mat4 u_viewProj;
out vec3 v_worldPos;
out vec3 v_normal;
out float v_stress;
out float v_matId;

void main() {
  v_worldPos = a_pos;
  v_normal = a_normal;
  v_stress = a_stress;
  v_matId = a_matId;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
}
`;

const BIM_FS = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_normal;
in float v_stress;
in float v_matId;

uniform vec3 u_camPos;
uniform float u_time;
uniform float u_xray;
uniform float u_alpha;

out vec4 fragColor;

vec3 feaHeatmap(float s) {
  float t = clamp(s, 0.0, 1.08);
  vec3 c0 = vec3(0.10, 0.36, 0.92); // Cobalt nominal
  vec3 c1 = vec3(0.08, 0.82, 0.96); // Cyan elastic
  vec3 c2 = vec3(0.14, 0.90, 0.52); // Emerald optimal
  vec3 c3 = vec3(1.00, 0.74, 0.16); // Amber drift warning
  vec3 c4 = vec3(1.00, 0.22, 0.14); // Crimson plastic hinge
  vec3 c5 = vec3(1.00, 0.97, 0.88); // White-hot yield
  if (t < 0.24) return mix(c0, c1, t / 0.24);
  if (t < 0.48) return mix(c1, c2, (t - 0.24) / 0.24);
  if (t < 0.72) return mix(c2, c3, (t - 0.48) / 0.24);
  if (t < 0.90) return mix(c3, c4, (t - 0.72) / 0.18);
  return mix(c4, c5, clamp((t - 0.90) / 0.15, 0.0, 1.0));
}

void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);
  vec3 L1 = normalize(vec3(-0.52, 0.76, 0.39));
  vec3 L2 = normalize(vec3(0.64, 0.38, -0.66));
  vec3 L3 = normalize(vec3(0.0, -0.85, 0.52)); // Upward architectural uplight
  float ndl1 = max(dot(N, L1), 0.0);
  float ndl2 = max(dot(N, L2), 0.0);
  float ndl3 = max(dot(N, L3), 0.0);
  vec3 H1 = normalize(L1 + V);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  vec3 col = vec3(0.2);
  float outAlpha = u_alpha;

  if (v_matId < 0.5) {
    // 0: S-GRID Structural Steel Columns, Girders & Diagrid
    vec3 heat = feaHeatmap(v_stress);
    float spec = pow(max(dot(N, H1), 0.0), 38.0) * 0.62;
    col = heat * (0.38 + 0.62 * ndl1 + 0.28 * ndl2 + 0.14 * ndl3);
    col += vec3(0.88, 0.96, 1.0) * spec;
    col += mix(heat, vec3(0.42, 0.92, 1.0), 0.5) * fresnel * 0.36;
    if (u_xray > 0.5) {
      float iso = abs(fract(v_worldPos.y * 2.2 - u_time * 1.8 + v_stress * 3.0) - 0.5) * 2.0;
      float band = 1.0 - smoothstep(0.0, 0.16, iso);
      col += vec3(0.45, 0.98, 1.0) * band * 0.45;
    }
    float hot = smoothstep(0.75, 1.02, v_stress);
    col += vec3(1.0, 0.48, 0.14) * hot * (0.48 + 0.14 * sin(u_time * 15.0));
  } else if (v_matId < 1.5) {
    // 1: M-HVAC Mechanical Core, Elevator Shafts & Chilled-Water Risers
    float band = fract(v_worldPos.y * 2.27);
    vec3 coreBase = mix(vec3(0.16, 0.26, 0.38), vec3(0.12, 0.64, 0.78), step(0.72, band));
    // Copper-amber riser accent on side normals
    float riserMask = smoothstep(0.65, 0.95, abs(N.x));
    coreBase = mix(coreBase, vec3(0.86, 0.52, 0.22), riserMask * 0.45);
    float spec = pow(max(dot(N, H1), 0.0), 28.0) * 0.45;
    col = coreBase * (0.42 + 0.56 * ndl1 + 0.25 * ndl2) + vec3(0.75, 0.92, 1.0) * spec;
    col += vec3(0.18, 0.85, 0.95) * fresnel * 0.26;
  } else if (v_matId < 2.5) {
    // 2: A-GLAZ Architectural Curtain-Wall Glazing
    vec3 skyReflect = mix(vec3(0.05, 0.18, 0.36), vec3(0.28, 0.84, 1.0), clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
    float floorMullion = abs(fract(v_worldPos.y / 0.44) - 0.5) * 2.0;
    float warmInterior = smoothstep(0.18, 0.68, floorMullion);
    vec3 officeGlow = vec3(1.0, 0.84, 0.52) * warmInterior * 0.46;
    float spec = pow(max(dot(N, H1), 0.0), 64.0) * 0.95;
    col = skyReflect * (0.44 + 0.52 * ndl1) + officeGlow + vec3(0.92, 0.98, 1.0) * spec;
    col += vec3(0.42, 0.94, 1.0) * fresnel * 0.62;
    outAlpha = clamp(0.36 + fresnel * 0.32, 0.28, 0.72) * u_alpha;
  } else if (v_matId < 3.5) {
    // 3: Golden Tuned-Mass-Damper (TMD) Sphere & Hydraulic Damper Rings
    float latRing = abs(fract(v_worldPos.y * 7.5) - 0.5) * 2.0;
    float plateGroove = smoothstep(0.08, 0.22, latRing);
    vec3 goldBase = mix(vec3(0.76, 0.48, 0.08), vec3(1.0, 0.84, 0.28), plateGroove);
    float spec1 = pow(max(dot(N, H1), 0.0), 52.0) * 1.15;
    vec3 H2 = normalize(L2 + V);
    float spec2 = pow(max(dot(N, H2), 0.0), 26.0) * 0.55;
    col = goldBase * (0.46 + 0.66 * ndl1 + 0.34 * ndl2 + 0.22 * ndl3);
    col += vec3(1.0, 0.96, 0.78) * (spec1 + spec2);
    col += vec3(1.0, 0.76, 0.22) * fresnel * 0.65;
    // Subtle resonance emissive aura proportional to damper kinetic energy (v_stress stores normalized TMD energy)
    col += vec3(1.0, 0.78, 0.25) * clamp(v_stress, 0.0, 1.0) * 0.32;
  } else if (v_matId < 4.5) {
    // 4: Outrigger BRB Reinforcement Trusses
    vec3 brbBase = mix(vec3(0.20, 0.94, 0.88), vec3(1.0, 0.82, 0.32), 0.48);
    float spec = pow(max(dot(N, H1), 0.0), 44.0) * 0.85;
    col = brbBase * (0.48 + 0.60 * ndl1 + 0.28 * ndl2) + vec3(1.0, 0.98, 0.88) * spec;
    col += vec3(0.35, 1.0, 0.86) * fresnel * 0.45;
  } else {
    // 5: Foundation Shake-Table Plinth & Pile Cap
    float checker = mod(floor(v_worldPos.x * 1.2) + floor(v_worldPos.z * 1.2), 2.0);
    vec3 slab = mix(vec3(0.10, 0.16, 0.26), vec3(0.14, 0.22, 0.34), checker * 0.6);
    col = slab * (0.45 + 0.55 * ndl1 + 0.2 * ndl2);
    col += vec3(0.22, 0.68, 0.95) * fresnel * 0.18;
  }

  fragColor = vec4(col, outAlpha);
}
`;

const LINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec4 a_color;

uniform mat4 u_viewProj;
uniform float u_pointSize;
out vec4 v_color;

void main() {
  v_color = a_color;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
  gl_PointSize = u_pointSize / max(1.1, gl_Position.w * 0.14);
}
`;

const LINE_FS = `#version 300 es
precision highp float;
in vec4 v_color;
uniform int u_isPoint;
out vec4 fragColor;

void main() {
  if (u_isPoint == 1) {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(uv, uv);
    if (r2 > 1.0) discard;
    float glow = exp(-r2 * 2.5);
    fragColor = vec4(v_color.rgb * (0.85 + 0.55 * glow), v_color.a * glow);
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

// Fast geometry emitters directly into preallocated Float32Array (stride 8: x,y,z, nx,ny,nz, stress, matId)
class FastMeshCursor {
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
  pushTri(ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, stress, matId) {
    const b = this.buf;
    let i = this.idx;
    if (i + 24 > b.length) return;
    b[i] = ax; b[i + 1] = ay; b[i + 2] = az; b[i + 3] = nx; b[i + 4] = ny; b[i + 5] = nz; b[i + 6] = stress; b[i + 7] = matId;
    b[i + 8] = bx; b[i + 9] = by; b[i + 10] = bz; b[i + 11] = nx; b[i + 12] = ny; b[i + 13] = nz; b[i + 14] = stress; b[i + 15] = matId;
    b[i + 16] = cx; b[i + 17] = cy; b[i + 18] = cz; b[i + 19] = nx; b[i + 20] = ny; b[i + 21] = nz; b[i + 22] = stress; b[i + 23] = matId;
    this.idx = i + 24;
  }
  pushQuad(p0, p1, p2, p3, stress, matId) {
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p3[0] - p0[0], e2y = p3[1] - p0[1], e2z = p3[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    this.pushTri(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], nx, ny, nz, stress, matId);
    this.pushTri(p0[0], p0[1], p0[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2], nx, ny, nz, stress, matId);
  }
  pushBeam(x0, y0, z0, x1, y1, z1, r, stress, matId) {
    // 4-sided structural box-section beam between (x0,y0,z0) and (x1,y1,z1)
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return;
    const ux = dx / len, uy = dy / len, uz = dz / len;
    let rx = 0, ry = 1, rz = 0;
    if (Math.abs(uy) > 0.9) { rx = 1; ry = 0; rz = 0; }
    let vx = uy * rz - uz * ry;
    let vy = uz * rx - ux * rz;
    let vz = ux * ry - uy * rx;
    const vl = Math.hypot(vx, vy, vz) || 1;
    vx = (vx / vl) * r; vy = (vy / vl) * r; vz = (vz / vl) * r;
    const wx = (uy * (vz / r) - uz * (vy / r)) * r;
    const wy = (uz * (vx / r) - ux * (vz / r)) * r;
    const wz = (ux * (vy / r) - uy * (vx / r)) * r;

    const a0 = [x0 + vx + wx, y0 + vy + wy, z0 + vz + wz];
    const a1 = [x0 - vx + wx, y0 - vy + wy, z0 - vz + wz];
    const a2 = [x0 - vx - wx, y0 - vy - wy, z0 - vz - wz];
    const a3 = [x0 + vx - wx, y0 + vy - wy, z0 + vz - wz];

    const b0 = [x1 + vx + wx, y1 + vy + wy, z1 + vz + wz];
    const b1 = [x1 - vx + wx, y1 - vy + wy, z1 - vz + wz];
    const b2 = [x1 - vx - wx, y1 - vy - wy, z1 - vz - wz];
    const b3 = [x1 + vx - wx, y1 + vy - wy, z1 + vz - wz];

    this.pushQuad(a0, b0, b1, a1, stress, matId);
    this.pushQuad(a1, b1, b2, a2, stress, matId);
    this.pushQuad(a2, b2, b3, a3, stress, matId);
    this.pushQuad(a3, b3, b0, a0, stress, matId);
  }
  pushBox(cx, cy, cz, hx, hy, hz, stress, matId) {
    const x0 = cx - hx, x1 = cx + hx;
    const y0 = cy - hy, y1 = cy + hy;
    const z0 = cz - hz, z1 = cz + hz;
    this.pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], stress, matId);
    this.pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], stress, matId);
    this.pushQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], stress, matId);
    this.pushQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], stress, matId);
    this.pushQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], stress, matId);
    this.pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], stress, matId);
  }
  pushSphere(cx, cy, cz, radius, latSteps, lonSteps, stress, matId) {
    for (let i = 0; i < latSteps; i++) {
      const th0 = (i / latSteps) * Math.PI;
      const th1 = ((i + 1) / latSteps) * Math.PI;
      const st0 = Math.sin(th0), ct0 = Math.cos(th0);
      const st1 = Math.sin(th1), ct1 = Math.cos(th1);
      for (let j = 0; j < lonSteps; j++) {
        const ph0 = (j / lonSteps) * Math.PI * 2;
        const ph1 = ((j + 1) / lonSteps) * Math.PI * 2;
        const cp0 = Math.cos(ph0), sp0 = Math.sin(ph0);
        const cp1 = Math.cos(ph1), sp1 = Math.sin(ph1);

        const n00 = [st0 * cp0, ct0, st0 * sp0];
        const n10 = [st1 * cp0, ct1, st1 * sp0];
        const n11 = [st1 * cp1, ct1, st1 * sp1];
        const n01 = [st0 * cp1, ct0, st0 * sp1];

        const p00 = [cx + n00[0] * radius, cy + n00[1] * radius, cz + n00[2] * radius];
        const p10 = [cx + n10[0] * radius, cy + n10[1] * radius, cz + n10[2] * radius];
        const p11 = [cx + n11[0] * radius, cy + n11[1] * radius, cz + n11[2] * radius];
        const p01 = [cx + n01[0] * radius, cy + n01[1] * radius, cz + n01[2] * radius];

        const nx = 0.25 * (n00[0] + n10[0] + n11[0] + n01[0]);
        const ny = 0.25 * (n00[1] + n10[1] + n11[1] + n01[1]);
        const nz = 0.25 * (n00[2] + n10[2] + n11[2] + n01[2]);
        const nl = Math.hypot(nx, ny, nz) || 1;
        this.pushTri(p00[0], p00[1], p00[2], p10[0], p10[1], p10[2], p11[0], p11[1], p11[2], nx / nl, ny / nl, nz / nl, stress, matId);
        this.pushTri(p00[0], p00[1], p00[2], p11[0], p11[1], p11[2], p01[0], p01[1], p01[2], nx / nl, ny / nl, nz / nl, stress, matId);
      }
    }
  }
}

class FastLineCursor {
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
  pushLine(x0, y0, z0, x1, y1, z1, r, g, b, a) {
    const arr = this.buf;
    const i = this.idx;
    if (i + 14 > arr.length) return;
    arr[i] = x0; arr[i + 1] = y0; arr[i + 2] = z0; arr[i + 3] = r; arr[i + 4] = g; arr[i + 5] = b; arr[i + 6] = a;
    arr[i + 7] = x1; arr[i + 8] = y1; arr[i + 9] = z1; arr[i + 10] = r; arr[i + 11] = g; arr[i + 12] = b; arr[i + 13] = a;
    this.idx = i + 14;
  }
  pushPoint(x, y, z, r, g, b, a) {
    const arr = this.buf;
    const i = this.idx;
    if (i + 7 > arr.length) return;
    arr[i] = x; arr[i + 1] = y; arr[i + 2] = z; arr[i + 3] = r; arr[i + 4] = g; arr[i + 5] = b; arr[i + 6] = a;
    this.idx = i + 7;
  }
}

class StrataBimRenderer {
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

    this.bimProg = compileProgram(gl, BIM_VS, BIM_FS);
    this.lineProg = compileProgram(gl, LINE_VS, LINE_FS);

    this.uBim = {
      viewProj: gl.getUniformLocation(this.bimProg, "u_viewProj"),
      camPos: gl.getUniformLocation(this.bimProg, "u_camPos"),
      time: gl.getUniformLocation(this.bimProg, "u_time"),
      xray: gl.getUniformLocation(this.bimProg, "u_xray"),
      alpha: gl.getUniformLocation(this.bimProg, "u_alpha")
    };
    this.uLine = {
      viewProj: gl.getUniformLocation(this.lineProg, "u_viewProj"),
      pointSize: gl.getUniformLocation(this.lineProg, "u_pointSize"),
      isPoint: gl.getUniformLocation(this.lineProg, "u_isPoint")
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

    this.lineVao = gl.createVertexArray();
    this.lineBuf = gl.createBuffer();
    gl.bindVertexArray(this.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
  }

  render(buffers, checkErr) {
    const gl = this.gl;
    let dc = 0;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.035, 0.068, 0.135, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    // 1. Opaque BIM solids (S-GRID, M-HVAC, Golden TMD, Outrigger BRBs, Foundation Plinth)
    if (buffers.opaqueCursor.vertCount() > 0) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.useProgram(this.bimProg);
      gl.uniformMatrix4fv(this.uBim.viewProj, false, buffers.viewProj);
      gl.uniform3fv(this.uBim.camPos, buffers.camPos);
      gl.uniform1f(this.uBim.time, buffers.time);
      gl.uniform1f(this.uBim.xray, buffers.xray ? 1.0 : 0.0);
      gl.uniform1f(this.uBim.alpha, 1.0);

      gl.bindVertexArray(this.solidVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.solidBuf);
      gl.bufferData(gl.ARRAY_BUFFER, buffers.opaqueCursor.buf.subarray(0, buffers.opaqueCursor.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, buffers.opaqueCursor.vertCount());
      dc++;
    }

    // 2. Seismic wave rings, foundation blueprint grid, TMD cables & X-RAY load-path lines
    if (buffers.lineCursor.vertCount() > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(this.uLine.viewProj, false, buffers.viewProj);
      gl.uniform1f(this.uLine.pointSize, 1.0);
      gl.uniform1i(this.uLine.isPoint, 0);

      gl.bindVertexArray(this.lineVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf);
      gl.bufferData(gl.ARRAY_BUFFER, buffers.lineCursor.buf.subarray(0, buffers.lineCursor.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINES, 0, buffers.lineCursor.vertCount());
      dc++;
    }

    // 3. Semi-translucent A-GLAZ architectural curtain-wall glazing
    if (buffers.glassCursor.vertCount() > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(this.bimProg);
      gl.uniformMatrix4fv(this.uBim.viewProj, false, buffers.viewProj);
      gl.uniform3fv(this.uBim.camPos, buffers.camPos);
      gl.uniform1f(this.uBim.time, buffers.time);
      gl.uniform1f(this.uBim.xray, buffers.xray ? 1.0 : 0.0);
      gl.uniform1f(this.uBim.alpha, 1.0);

      gl.bindVertexArray(this.solidVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.solidBuf);
      gl.bufferData(gl.ARRAY_BUFFER, buffers.glassCursor.buf.subarray(0, buffers.glassCursor.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, buffers.glassCursor.vertCount());
      dc++;
    }

    // 4. Additive glowing city horizon lights, TMD golden aura particles & BRB weld sparks
    if (buffers.pointCursor.vertCount() > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(this.uLine.viewProj, false, buffers.viewProj);
      gl.uniform1f(this.uLine.pointSize, 20.0);
      gl.uniform1i(this.uLine.isPoint, 1);

      gl.bindVertexArray(this.lineVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf);
      gl.bufferData(gl.ARRAY_BUFFER, buffers.pointCursor.buf.subarray(0, buffers.pointCursor.idx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.POINTS, 0, buffers.pointCursor.vertCount());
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

async function bootStrataBim() {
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

  const renderer = new StrataBimRenderer(glCanvas);
  const audio = new SeismicAudioBus(cell.audio);

  const initialSeed = Number(params.get("seed")) || cell.timing.defaultSeed;
  const autoParam = params.get("autopilot");
  const startAutopilot = autoParam === "1" || autoParam === "true";
  const N = cell.tower.storyCount;

  const opaqueCursor = new FastMeshCursor(360000);
  const glassCursor = new FastMeshCursor(140000);
  const lineCursor = new FastLineCursor(160000);
  const pointCursor = new FastLineCursor(28000);

  // Precompute metropolitan skyline ambient lights around the shake-table test site
  const rngInit = new SeededRng(initialSeed);
  const cityLights = [];
  for (let i = 0; i < cell.seismic.seismicWaveParticles; i++) {
    const ang = rngInit.range(0, Math.PI * 2);
    const rad = rngInit.range(9.5, 34.0);
    const h = rngInit.range(0.05, 5.2) * (rad > 15 ? 1.0 : 0.35);
    const warm = rngInit.next() > 0.45;
    cityLights.push({
      x: Math.cos(ang) * rad,
      y: h,
      z: Math.sin(ang) * rad,
      r: warm ? 1.0 : 0.32,
      g: warm ? 0.78 : 0.88,
      b: warm ? 0.42 : 1.0,
      a: rngInit.range(0.28, 0.72)
    });
  }

  const sim = {
    seed: initialSeed,
    rng: new SeededRng(initialSeed),
    autopilot: startAutopilot,
    elapsedSec: 0,
    frame: 0,
    fps: cell.timing.fixedStepHz,
    score: 0,
    certifiedStages: 0,
    siteIndex: 0,
    stageTimerSec: 0,
    stageCertDone: false,

    // Toggleable AIA / NCS BIM Engineering Layers
    layerSGrid: cell.layers.sGridDefault,
    layerMHvac: cell.layers.mHvacDefault,
    layerAGlaz: cell.layers.aGlazDefault,
    layerXray: cell.layers.xrayDefault,
    crownFocus: false,

    // Seismic & Outrigger BRB state
    magnitude: cell.seismic.defaultMagnitude,
    tmdTune: cell.tmd.defaultTuningRatio,
    outriggerActive: false,
    outriggerBlend: 0,
    pgaG: 0.18,
    groundX: 0,
    groundZ: 0,
    groundVx: 0,
    groundVz: 0,
    groundAx: 0,
    groundAz: 0,

    // Coupled 2D (X, Z) modal tower response + TMD pendulum displacement relative to crown anchor
    modalX: 0,
    modalVx: 0,
    modalZ: 0,
    modalVz: 0,
    mode2X: 0,
    mode2Vx: 0,
    tmdRelX: 0,
    tmdVx: 0,
    tmdRelZ: 0,
    tmdVz: 0,
    dissipatedEnergyMj: 0,
    tmdPhaseLagDeg: 89.4,

    // Per-story kinematics & FEA outputs
    storyX: new Float32Array(N + 1),
    storyZ: new Float32Array(N + 1),
    storyDrift: new Float32Array(N),
    storyStressNorm: new Float32Array(N),
    peakDriftRatio: 0,
    peakStressMpa: 185,
    roofSwayMeters: 0,
    safetyFactor: 2.4,
    status: "NOMINAL_ELASTIC",

    // History traces for HUD seismograph & TMD Lissajous phase scope
    seismoHistory: new Float32Array(84),
    seismoPtr: 0,
    phaseTrailTower: new Float32Array(64),
    phaseTrailTmd: new Float32Array(64),
    phasePtr: 0,
    sparks: [],

    // Camera orbit
    camAzimuth: cell.camera.autoAzimuthBaseRad,
    camElev: 0.22,
    camBlendCrown: 0,
    dragging: false,
    lastMouseX: 0,
    lastMouseY: 0
  };

  // UI DOM Elements
  const slMag = document.getElementById("sl-mag");
  const slTune = document.getElementById("sl-tune");
  const btnSGrid = document.getElementById("btn-sgrid");
  const btnMHvac = document.getElementById("btn-mhvac");
  const btnAGlaz = document.getElementById("btn-aglaz");
  const btnXray = document.getElementById("btn-xray");
  const btnSite = document.getElementById("btn-site");
  const btnBrace = document.getElementById("btn-brace");
  const btnCrown = document.getElementById("btn-crown");
  const btnAuto = document.getElementById("btn-auto");
  const btnAudio = document.getElementById("btn-audio");

  function syncUiControls() {
    if (slMag) slMag.value = sim.magnitude.toFixed(2);
    if (slTune) slTune.value = sim.tmdTune.toFixed(2);
    if (btnSGrid) btnSGrid.classList.toggle("active", sim.layerSGrid);
    if (btnMHvac) btnMHvac.classList.toggle("active", sim.layerMHvac);
    if (btnAGlaz) btnAGlaz.classList.toggle("active", sim.layerAGlaz);
    if (btnXray) btnXray.classList.toggle("active", sim.layerXray);
    if (btnSite) btnSite.textContent = `SITE ${sim.siteIndex + 1}/${cell.scenarios.length} [C]`;
    if (btnBrace) {
      btnBrace.classList.toggle("active", sim.outriggerActive);
      btnBrace.textContent = sim.outriggerActive ? "BRB WELDED [SPACE]" : "OUTRIGGER BRB [SPACE]";
    }
    if (btnCrown) btnCrown.classList.toggle("active", sim.crownFocus);
    if (btnAuto) btnAuto.classList.toggle("active", sim.autopilot);
    if (btnAudio) {
      btnAudio.classList.toggle("active", !audio.muted);
      btnAudio.textContent = audio.muted ? "MUTED [M]" : "AUDIO [M]";
    }
  }

  function spawnWeldSparks(storyIdx, count) {
    const y = storyIdx * cell.tower.storyHeight;
    const hw = storyHalfWidth(storyIdx);
    for (let i = 0; i < count; i++) {
      const ang = sim.rng.range(0, Math.PI * 2);
      sim.sparks.push({
        x: sim.storyX[storyIdx] + Math.cos(ang) * hw,
        y,
        z: sim.storyZ[storyIdx] + Math.sin(ang) * hw,
        vx: Math.cos(ang) * sim.rng.range(0.6, 2.4),
        vy: sim.rng.range(0.5, 2.2),
        vz: Math.sin(ang) * sim.rng.range(0.6, 2.4),
        life: sim.rng.range(0.35, 0.85),
        maxLife: 0.85
      });
    }
  }

  function engageOutriggerBrb() {
    if (sim.outriggerActive) return;
    sim.outriggerActive = true;
    for (const st of [6, 12, 18, 22]) {
      if (st <= N) spawnWeldSparks(st, 18);
    }
    audio.emit("pickup", 1.0, sim.elapsedSec);
    audio.emit("boost", 0.9, sim.elapsedSec);
    syncUiControls();
  }

  function loadScenario(idx, resetBrace = true) {
    sim.siteIndex = ((idx % cell.scenarios.length) + cell.scenarios.length) % cell.scenarios.length;
    sim.stageTimerSec = 0;
    sim.stageCertDone = false;
    if (resetBrace) {
      sim.outriggerActive = false;
      sim.outriggerBlend = 0;
    }
    audio.emit("gate", 0.82, sim.elapsedSec);
    syncUiControls();
  }

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || cell.timing.defaultSeed;
    sim.rng.reset(sim.seed);
    sim.elapsedSec = 0;
    sim.frame = 0;
    sim.score = 0;
    sim.certifiedStages = 0;
    sim.siteIndex = 0;
    sim.stageTimerSec = 0;
    sim.stageCertDone = false;
    sim.layerSGrid = cell.layers.sGridDefault;
    sim.layerMHvac = cell.layers.mHvacDefault;
    sim.layerAGlaz = cell.layers.aGlazDefault;
    sim.layerXray = cell.layers.xrayDefault;
    sim.crownFocus = false;
    sim.magnitude = cell.seismic.defaultMagnitude;
    sim.tmdTune = cell.tmd.defaultTuningRatio;
    sim.outriggerActive = false;
    sim.outriggerBlend = 0;
    sim.modalX = 0; sim.modalVx = 0;
    sim.modalZ = 0; sim.modalVz = 0;
    sim.mode2X = 0; sim.mode2Vx = 0;
    sim.tmdRelX = 0; sim.tmdVx = 0;
    sim.tmdRelZ = 0; sim.tmdVz = 0;
    sim.dissipatedEnergyMj = 0;
    sim.seismoHistory.fill(0);
    sim.phaseTrailTower.fill(0);
    sim.phaseTrailTmd.fill(0);
    sim.sparks.length = 0;
    audio.reset();
    syncUiControls();
  }

  function storyHalfWidth(s) {
    const tw = cell.tower;
    const frac = s / tw.storyCount;
    const tierIdx = Math.floor(s / tw.tierStories);
    const localInTier = (s % tw.tierStories) / tw.tierStories;
    // Pagoda bamboo-tiered setback flare (inspired by Taipei 101!)
    const flare = localInTier * 0.13 - tierIdx * tw.tierSetback * 0.45;
    return Math.max(0.72, lerp(tw.baseHalfWidth, tw.topHalfWidth, frac * 0.85) + flare);
  }

  function updateAutopilot(dt) {
    const ap = cell.autopilot;
    sim.stageTimerSec += dt;
    const u = clamp(sim.stageTimerSec / ap.cycleSec, 0, 1);

    // Smoothly showcase BIM layers & crown TMD view across the 7.4s engineering cycle
    if (u < ap.phaseInspectEnd) {
      const p = u / ap.phaseInspectEnd;
      sim.magnitude = lerp(ap.magStart, ap.magPeak * 0.86, p);
      sim.tmdTune = 1.0;
      sim.layerSGrid = true;
      sim.layerMHvac = true;
      // Briefly peel glazing during mid-inspection so internal M-HVAC core + TMD atrium shine clearly
      sim.layerAGlaz = p < 0.45;
      sim.layerXray = p >= 0.45;
      sim.crownFocus = false;
    } else if (u < ap.phaseQuakePeakEnd) {
      const p = (u - ap.phaseInspectEnd) / (ap.phaseQuakePeakEnd - ap.phaseInspectEnd);
      sim.magnitude = lerp(ap.magPeak * 0.86, ap.magPeak, smoothstep(0, 1, p));
      sim.layerAGlaz = true;
      sim.layerXray = true;
      sim.crownFocus = p > 0.35; // Zoom toward glowing Golden TMD pendulum counter-oscillation!
    } else if (u < ap.phaseReinforceEnd) {
      if (!sim.outriggerActive) {
        engageOutriggerBrb();
      }
      sim.magnitude = lerp(ap.magPeak, ap.magHold, 0.5);
      sim.layerAGlaz = true;
      sim.layerXray = false;
      sim.crownFocus = false;
      if (!sim.stageCertDone && sim.outriggerBlend > 0.72 && sim.safetyFactor >= 1.15) {
        sim.stageCertDone = true;
        sim.certifiedStages++;
        sim.score += ap.stageCertBonus;
        audio.emit("wave_clear", 1.0, sim.elapsedSec);
      }
    } else {
      sim.magnitude = ap.magHold;
      sim.layerAGlaz = true;
      sim.layerXray = false;
      sim.crownFocus = false;
    }

    if (sim.stageTimerSec >= ap.cycleSec) {
      loadScenario(sim.siteIndex + 1, true);
    }
    syncUiControls();
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    if (sim.autopilot) {
      updateAutopilot(dt);
    }

    if (sim.outriggerActive) {
      sim.outriggerBlend = clamp(sim.outriggerBlend + dt * cell.fea.reinforceWeldRate, 0, 1);
    } else {
      sim.outriggerBlend = clamp(sim.outriggerBlend - dt * cell.fea.reinforceWeldRate, 0, 1);
    }

    const sc = cell.scenarios[sim.siteIndex];
    const seis = cell.seismic;
    const t = sim.elapsedSec;

    // Exponential seismic amplitude scaling from Magnitude Mw 5.0 .. 8.5
    const magNorm = clamp((sim.magnitude - seis.minMagnitude) / (seis.maxMagnitude - seis.minMagnitude), 0, 1);
    const ampScale = seis.groundAmpScale * (0.14 + 0.86 * Math.pow(magNorm, 1.55));
    sim.pgaG = 0.06 + 0.92 * Math.pow(magNorm, 1.65);

    const wP = Math.PI * 2 * seis.pWaveFreqHz * sc.freqMult;
    const wS = Math.PI * 2 * seis.sWaveFreqHz * sc.freqMult;

    // High-frequency P-wave compression + dominant lower-frequency S-wave shear ground motion
    const prevGx = sim.groundX;
    const prevGz = sim.groundZ;
    sim.groundX = ampScale * (Math.sin(wS * t) * 0.78 + sc.pToSRatio * Math.sin(wP * t + 0.7) * 0.34);
    sim.groundZ = ampScale * (Math.cos(wS * 0.84 * t + 0.4) * 0.56 + sc.pToSRatio * Math.cos(wP * 1.1 * t) * 0.24);
    const nVx = (sim.groundX - prevGx) / dt;
    const nVz = (sim.groundZ - prevGz) / dt;
    sim.groundAx = clamp((nVx - sim.groundVx) / dt, -28, 28);
    sim.groundAz = clamp((nVz - sim.groundVz) / dt, -28, 28);
    sim.groundVx = nVx;
    sim.groundVz = nVz;

    // Outrigger BRB reinforcement multiplies effective lateral stiffness & viscous damping
    const kEff = seis.modalStiffness * lerp(1.0, seis.outriggerStiffnessMult, sim.outriggerBlend);
    const cEff = seis.modalDamping * lerp(1.0, seis.outriggerDampingMult, sim.outriggerBlend);

    // Tuned-Mass-Damper (TMD) natural angular frequency & viscous damper force
    const wTmd = Math.PI * 2 * cell.tmd.naturalFreqHz * sim.tmdTune;
    const kTmd = wTmd * wTmd;
    const cTmd = 2.0 * cell.tmd.dampingRatio * wTmd;

    // Coupled 1st-mode tower sway + TMD counter-oscillating pendulum (X & Z axes)
    const tmdForceOnTowerX = cell.tmd.suppressionGain * (kTmd * sim.tmdRelX + cTmd * sim.tmdVx);
    const tmdForceOnTowerZ = cell.tmd.suppressionGain * (kTmd * sim.tmdRelZ + cTmd * sim.tmdVz);

    const towerAccX = -sim.groundAx * 0.68 - kEff * sim.modalX - cEff * sim.modalVx + tmdForceOnTowerX;
    const towerAccZ = -sim.groundAz * 0.68 - kEff * sim.modalZ - cEff * sim.modalVz + tmdForceOnTowerZ;

    sim.modalVx += towerAccX * dt;
    sim.modalX = clamp(sim.modalX + sim.modalVx * dt, -1.65, 1.65);
    sim.modalVz += towerAccZ * dt;
    sim.modalZ = clamp(sim.modalZ + sim.modalVz * dt, -1.65, 1.65);

    // 2nd whip mode for realistic high-rise P-wave inter-story shear ripple
    const k2 = kEff * 4.8;
    const c2 = cEff * 2.1;
    const m2Acc = -sim.groundAx * 0.09 - k2 * sim.mode2X - c2 * sim.mode2Vx;
    sim.mode2Vx += m2Acc * dt;
    sim.mode2X = clamp(sim.mode2X + sim.mode2Vx * dt, -0.42, 0.42);

    // TMD pendulum equation driven by crown acceleration (-towerAcc * couplingGain)
    const tmdAccX = -towerAccX * cell.tmd.couplingGain - kTmd * sim.tmdRelX - cTmd * sim.tmdVx;
    const tmdAccZ = -towerAccZ * cell.tmd.couplingGain - kTmd * sim.tmdRelZ - cTmd * sim.tmdVz;
    sim.tmdVx += tmdAccX * dt;
    sim.tmdVz += tmdAccZ * dt;
    sim.tmdRelX = clamp(sim.tmdRelX + sim.tmdVx * dt, -cell.tmd.maxSwingOffset, cell.tmd.maxSwingOffset);
    sim.tmdRelZ = clamp(sim.tmdRelZ + sim.tmdVz * dt, -cell.tmd.maxSwingOffset, cell.tmd.maxSwingOffset);

    // Energy dissipated by hydraulic TMD bumpers (MJ)
    const powerMw = (cTmd * (sim.tmdVx * sim.tmdVx + sim.tmdVz * sim.tmdVz)) * (cell.tmd.massTons * 0.0085);
    sim.dissipatedEnergyMj += powerMw * dt;

    // Phase angle difference estimate between tower sway & TMD velocity/position (~90 deg optimal resonance!)
    const tuneDetune = Math.abs(sim.tmdTune - 1.0);
    sim.tmdPhaseLagDeg = clamp(90.0 - tuneDetune * 72.0 + Math.sin(t * 2.4) * 2.6, 28.0, 96.0);

    // Compute per-story world displacement, inter-story drift ratio, and column axial+bending stress
    sim.storyX[0] = sim.groundX;
    sim.storyZ[0] = sim.groundZ;
    let maxDrift = 0;
    const sh = cell.tower.storyHeight;
    for (let s = 1; s <= N; s++) {
      const uNorm = s / N;
      // Fundamental cantilever-shear hybrid mode shape + 2nd mode whip
      const phi1 = Math.pow(uNorm, 1.38);
      const phi2 = Math.sin(uNorm * Math.PI * 2.0) * 0.35;
      sim.storyX[s] = sim.groundX + sim.modalX * phi1 + sim.mode2X * phi2;
      sim.storyZ[s] = sim.groundZ + sim.modalZ * phi1;

      const dx = sim.storyX[s] - sim.storyX[s - 1];
      const dz = sim.storyZ[s] - sim.storyZ[s - 1];
      const driftRatio = (Math.hypot(dx, dz) / sh) * 0.28;
      sim.storyDrift[s - 1] = driftRatio;
      if (driftRatio > maxDrift) maxDrift = driftRatio;

      // Overturning moment stress highest in lower-mid mega-columns + shear hotspots
      const gravityLoad = (1.0 - uNorm) * 0.24;
      const driftStress = driftRatio / cell.fea.criticalDriftRatio;
      sim.storyStressNorm[s - 1] = clamp(gravityLoad + driftStress * 0.88, 0.06, 1.08);
    }

    sim.peakDriftRatio = maxDrift;
    const roofDx = sim.storyX[N] - sim.groundX;
    const roofDz = sim.storyZ[N] - sim.groundZ;
    sim.roofSwayMeters = Math.hypot(roofDx, roofDz) * 1.45;
    sim.peakStressMpa = clamp(
      cell.fea.nominalStressMpa + (maxDrift / cell.fea.criticalDriftRatio) * (cell.fea.maxDisplayMpa - cell.fea.nominalStressMpa),
      95,
      cell.fea.maxDisplayMpa * 1.08
    );
    sim.safetyFactor = clamp(cell.fea.yieldStressMpa / Math.max(80, sim.peakStressMpa), 0.55, 3.8);

    if (sim.peakDriftRatio >= cell.fea.criticalDriftRatio) {
      sim.status = "CRITICAL_DRIFT_ALARM";
      if ((sim.frame % 36) === 0) audio.emit("shockwave", 0.88, sim.elapsedSec);
    } else if (sim.peakDriftRatio >= cell.fea.yieldDriftRatio) {
      sim.status = "SEISMIC_SHEAR_WARNING";
      if ((sim.frame % 48) === 0) audio.emit("hit", 0.65, sim.elapsedSec);
    } else if (sim.outriggerBlend > 0.65) {
      sim.status = "BRB_DAMPED_CERTIFIED";
    } else {
      sim.status = "TMD_ACTIVE_ELASTIC";
    }

    // Periodic harmonic chime when Golden TMD counter-oscillation absorbs a large S-wave crest
    const tmdSpeed = Math.hypot(sim.tmdVx, sim.tmdVz);
    if (tmdSpeed > 1.35 && (sim.frame % 45) === 0) {
      audio.emit("gate", clamp(tmdSpeed * 0.42, 0.4, 0.95), sim.elapsedSec);
    }

    audio.updateSeismicRumble(sim.magnitude, sim.pgaG);

    // Score accumulation proportional to seismic energy damped safely
    sim.score += dt * cell.autopilot.continuousScoreRate * (0.7 + magNorm + sim.outriggerBlend * 0.65);

    // Record HUD history traces every 2 steps
    if ((sim.frame % 2) === 0) {
      sim.seismoHistory[sim.seismoPtr] = clamp(sim.groundAx / 18.0, -1, 1);
      sim.seismoPtr = (sim.seismoPtr + 1) % sim.seismoHistory.length;

      sim.phaseTrailTower[sim.phasePtr] = clamp((sim.storyX[N] - sim.groundX) / 1.2, -1, 1);
      sim.phaseTrailTmd[sim.phasePtr] = clamp(sim.tmdRelX / cell.tmd.maxSwingOffset, -1, 1);
      sim.phasePtr = (sim.phasePtr + 1) % sim.phaseTrailTower.length;
    }

    // Step BRB weld sparks
    for (let i = sim.sparks.length - 1; i >= 0; i--) {
      const sp = sim.sparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;
      sp.vy -= 4.8 * dt;
      sp.life -= dt;
      if (sp.life <= 0) sim.sparks.splice(i, 1);
    }

    // Smooth camera orbit & crown zoom blend
    sim.camBlendCrown = lerp(sim.camBlendCrown, sim.crownFocus ? 1.0 : 0.0, clamp(dt * 3.2, 0, 1));
    if (!sim.dragging && sim.autopilot) {
      sim.camAzimuth =
        cell.camera.autoAzimuthBaseRad +
        Math.sin(sim.elapsedSec * cell.camera.autoAzimuthFreq) * cell.camera.autoAzimuthAmpRad;
      sim.camElev = 0.20 + Math.sin(sim.elapsedSec * cell.camera.autoElevFreq) * cell.camera.autoElevAmpRad;
    }
  }

  function buildRenderBuffers() {
    opaqueCursor.reset();
    glassCursor.reset();
    lineCursor.reset();
    pointCursor.reset();

    const tw = cell.tower;
    const sh = tw.storyHeight;
    const t = sim.elapsedSec;

    // 1. Foundation Shake-Table Plinth & Pile-Cap Caissons (moves with seismic groundX/Z!)
    const gx = sim.groundX;
    const gz = sim.groundZ;
    opaqueCursor.pushBox(gx, -0.18, gz, 2.75, 0.18, 2.75, 0.15, 5.0);
    // Corner seismic isolator bearings & deep friction piles
    for (const px of [-1.75, 0, 1.75]) {
      for (const pz of [-1.75, 0, 1.75]) {
        opaqueCursor.pushBeam(gx + px, -0.36, gz + pz, px * 0.98, -tw.pileDepth, pz * 0.98, 0.11, 0.35, 0.0);
      }
    }

    // Foundation blueprint grid & concentric P/S seismic shockwave rings
    const ext = tw.foundationHalfExtent;
    const step = tw.foundationGridStep;
    for (let v = -ext; v <= ext + 0.01; v += step) {
      const major = Math.abs(Math.round(v / step) % 2) === 0;
      const a = major ? 0.34 : 0.16;
      lineCursor.pushLine(gx + v, -0.01, gz - ext, gx + v, -0.01, gz + ext, 0.20, 0.68, 0.96, a);
      lineCursor.pushLine(gx - ext, -0.01, gz + v, gx + ext, -0.01, gz + v, 0.20, 0.68, 0.96, a);
    }

    const ringCount = cell.seismic.waveRingCount;
    const magGlow = clamp((sim.magnitude - 5.0) / 3.5, 0.15, 1.0);
    for (let rIdx = 0; rIdx < ringCount; rIdx++) {
      const phase = ((t * 0.85 + rIdx / ringCount) % 1.0);
      const rad = 1.6 + phase * (ext * 1.18);
      const fade = (1.0 - phase) * (0.28 + 0.52 * magGlow);
      const isSWave = (rIdx % 2) === 0;
      const cr = isSWave ? 1.0 : 0.22;
      const cg = isSWave ? 0.62 : 0.90;
      const cb = isSWave ? 0.18 : 1.0;
      const segs = 32;
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;
        lineCursor.pushLine(
          gx + Math.cos(a0) * rad, 0.02, gz + Math.sin(a0) * rad,
          gx + Math.cos(a1) * rad, 0.02, gz + Math.sin(a1) * rad,
          cr, cg, cb, fade
        );
      }
    }

    // 2. Story-by-Story Megastructure BIM Assembly
    for (let s = 0; s < N; s++) {
      const y0 = s * sh;
      const y1 = (s + 1) * sh;
      const x0 = sim.storyX[s], z0 = sim.storyZ[s];
      const x1 = sim.storyX[s + 1], z1 = sim.storyZ[s + 1];
      const hw0 = storyHalfWidth(s);
      const hw1 = storyHalfWidth(s + 1);
      const stress = sim.storyStressNorm[s];
      const isAtrium = s >= tw.atriumStartStory && s <= tw.atriumEndStory;

      // Corners of bottom and top slab of story s
      const c00 = [x0 - hw0, y0, z0 - hw0];
      const c10 = [x0 + hw0, y0, z0 - hw0];
      const c11 = [x0 + hw0, y0, z0 + hw0];
      const c01 = [x0 - hw0, y0, z0 + hw0];

      const t00 = [x1 - hw1, y1, z1 - hw1];
      const t10 = [x1 + hw1, y1, z1 - hw1];
      const t11 = [x1 + hw1, y1, z1 + hw1];
      const t01 = [x1 - hw1, y1, z1 + hw1];

      // LAYER 1: S-GRID (Mega-columns, perimeter spandrel girders, floor framing & diagrid X-bracing)
      if (sim.layerSGrid) {
        const colR = lerp(0.068, 0.044, s / N);
        opaqueCursor.pushBeam(c00[0], c00[1], c00[2], t00[0], t00[1], t00[2], colR, stress, 0.0);
        opaqueCursor.pushBeam(c10[0], c10[1], c10[2], t10[0], t10[1], t10[2], colR, stress, 0.0);
        opaqueCursor.pushBeam(c11[0], c11[1], c11[2], t11[0], t11[1], t11[2], colR, stress, 0.0);
        opaqueCursor.pushBeam(c01[0], c01[1], c01[2], t01[0], t01[1], t01[2], colR, stress, 0.0);

        // Intermediate mega-columns on each face
        const m0N = [x0, y0, z0 - hw0], m1N = [x1, y1, z1 - hw1];
        const m0S = [x0, y0, z0 + hw0], m1S = [x1, y1, z1 + hw1];
        const m0W = [x0 - hw0, y0, z0], m1W = [x1 - hw1, y1, z1];
        const m0E = [x0 + hw0, y0, z0], m1E = [x1 + hw1, y1, z1];
        opaqueCursor.pushBeam(m0N[0], m0N[1], m0N[2], m1N[0], m1N[1], m1N[2], colR * 0.78, stress * 0.94, 0.0);
        opaqueCursor.pushBeam(m0S[0], m0S[1], m0S[2], m1S[0], m1S[1], m1S[2], colR * 0.78, stress * 0.94, 0.0);
        opaqueCursor.pushBeam(m0W[0], m0W[1], m0W[2], m1W[0], m1W[1], m1W[2], colR * 0.78, stress * 0.94, 0.0);
        opaqueCursor.pushBeam(m0E[0], m0E[1], m0E[2], m1E[0], m1E[1], m1E[2], colR * 0.78, stress * 0.94, 0.0);

        // Perimeter ring girders
        const gR = 0.036;
        opaqueCursor.pushBeam(t00[0], t00[1], t00[2], t10[0], t10[1], t10[2], gR, stress * 0.88, 0.0);
        opaqueCursor.pushBeam(t10[0], t10[1], t10[2], t11[0], t11[1], t11[2], gR, stress * 0.88, 0.0);
        opaqueCursor.pushBeam(t11[0], t11[1], t11[2], t01[0], t01[1], t01[2], gR, stress * 0.88, 0.0);
        opaqueCursor.pushBeam(t01[0], t01[1], t01[2], t00[0], t00[1], t00[2], gR, stress * 0.88, 0.0);

        // Diagrid chevron / X-bracing across all 4 faces (2-story diamond rhythm)
        const dR = 0.031;
        if ((s % 2) === 0) {
          // Chevron /A\ apex at mid-face top
          opaqueCursor.pushBeam(c00[0], c00[1], c00[2], m1N[0], m1N[1], m1N[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(c10[0], c10[1], c10[2], m1N[0], m1N[1], m1N[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(c11[0], c11[1], c11[2], m1S[0], m1S[1], m1S[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(c01[0], c01[1], c01[2], m1S[0], m1S[1], m1S[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(c00[0], c00[1], c00[2], m1W[0], m1W[1], m1W[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(c01[0], c01[1], c01[2], m1W[0], m1W[1], m1W[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(c10[0], c10[1], c10[2], m1E[0], m1E[1], m1E[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(c11[0], c11[1], c11[2], m1E[0], m1E[1], m1E[2], dR, stress * 1.05, 0.0);
        } else {
          // Inverted \V/ closing diamond
          opaqueCursor.pushBeam(m0N[0], m0N[1], m0N[2], t00[0], t00[1], t00[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(m0N[0], m0N[1], m0N[2], t10[0], t10[1], t10[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(m0S[0], m0S[1], m0S[2], t11[0], t11[1], t11[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(m0S[0], m0S[1], m0S[2], t01[0], t01[1], t01[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(m0W[0], m0W[1], m0W[2], t00[0], t00[1], t00[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(m0W[0], m0W[1], m0W[2], t01[0], t01[1], t01[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(m0E[0], m0E[1], m0E[2], t10[0], t10[1], t10[2], dR, stress * 1.05, 0.0);
          opaqueCursor.pushBeam(m0E[0], m0E[1], m0E[2], t11[0], t11[1], t11[2], dR, stress * 1.05, 0.0);
        }

        // Pagoda tier belt-cornice outrigger ring every 6 stories
        if (((s + 1) % tw.tierStories) === 0) {
          const flare = hw1 + 0.12;
          opaqueCursor.pushBeam(x1 - flare, y1, z1 - flare, x1 + flare, y1, z1 - flare, 0.052, stress, 0.0);
          opaqueCursor.pushBeam(x1 + flare, y1, z1 - flare, x1 + flare, y1, z1 + flare, 0.052, stress, 0.0);
          opaqueCursor.pushBeam(x1 + flare, y1, z1 + flare, x1 - flare, y1, z1 + flare, 0.052, stress, 0.0);
          opaqueCursor.pushBeam(x1 - flare, y1, z1 + flare, x1 - flare, y1, z1 - flare, 0.052, stress, 0.0);
        }
      }

      // LAYER 2: M-HVAC (Central Mechanical Core, Chilled-Water & Supply-Air Risers)
      // Stopped below crown TMD atrium (story 18) so the central atrium stays open for the 730-ton Golden TMD Pendulum!
      if (sim.layerMHvac && !isAtrium) {
        const cw = tw.coreHalfWidth;
        const cxMid = 0.5 * (x0 + x1);
        const czMid = 0.5 * (z0 + z1);
        const cyMid = 0.5 * (y0 + y1);
        opaqueCursor.pushBox(cxMid, cyMid, czMid, cw, sh * 0.48, cw, stress * 0.65, 1.0);
        // External chilled-water & HVAC supply risers hugging the mechanical core
        for (const [rx, rz] of [[-cw - 0.11, -0.22], [-cw - 0.11, 0.22], [cw + 0.11, -0.22], [cw + 0.11, 0.22]]) {
          opaqueCursor.pushBeam(x0 + rx, y0, z0 + rz, x1 + rx, y1, z1 + rz, 0.038, stress, 1.0);
        }
      }

      // Outrigger Buckling-Restrained Braces (BRB) welded across mechanical tiers & perimeter mega-columns
      if (sim.outriggerBlend > 0.02 && (s === 5 || s === 11 || s === 17 || s === 21)) {
        const bScale = sim.outriggerBlend;
        const bR = 0.048 * bScale;
        opaqueCursor.pushBeam(c00[0], c00[1], c00[2], t10[0], t10[1], t10[2], bR, stress, 4.0);
        opaqueCursor.pushBeam(c10[0], c10[1], c10[2], t00[0], t00[1], t00[2], bR, stress, 4.0);
        opaqueCursor.pushBeam(c10[0], c10[1], c10[2], t11[0], t11[1], t11[2], bR, stress, 4.0);
        opaqueCursor.pushBeam(c11[0], c11[1], c11[2], t10[0], t10[1], t10[2], bR, stress, 4.0);
        opaqueCursor.pushBeam(c11[0], c11[1], c11[2], t01[0], t01[1], t01[2], bR, stress, 4.0);
        opaqueCursor.pushBeam(c01[0], c01[1], c01[2], t11[0], t11[1], t11[2], bR, stress, 4.0);
        opaqueCursor.pushBeam(c01[0], c01[1], c01[2], t00[0], t00[1], t00[2], bR, stress, 4.0);
        opaqueCursor.pushBeam(c00[0], c00[1], c00[2], t01[0], t01[1], t01[2], bR, stress, 4.0);
        // Core-to-perimeter radial outrigger trusses
        opaqueCursor.pushBeam(x0, y0, z0, t00[0], t00[1], t00[2], bR * 0.9, stress, 4.0);
        opaqueCursor.pushBeam(x0, y0, z0, t10[0], t10[1], t10[2], bR * 0.9, stress, 4.0);
        opaqueCursor.pushBeam(x0, y0, z0, t11[0], t11[1], t11[2], bR * 0.9, stress, 4.0);
        opaqueCursor.pushBeam(x0, y0, z0, t01[0], t01[1], t01[2], bR * 0.9, stress, 4.0);
      }

      // LAYER 3: A-GLAZ Architectural Curtain-Wall Glass Panels
      // Observation atrium stories (18..22) keep panoramic clear viewing portals on front/side faces so the Golden TMD is crystal-clear!
      if (sim.layerAGlaz && !isAtrium) {
        const inset = 0.975;
        const g00 = [x0 - hw0 * inset, y0, z0 - hw0 * inset];
        const g10 = [x0 + hw0 * inset, y0, z0 - hw0 * inset];
        const g11 = [x0 + hw0 * inset, y0, z0 + hw0 * inset];
        const g01 = [x0 - hw0 * inset, y0, z0 + hw0 * inset];
        const h00 = [x1 - hw1 * inset, y1, z1 - hw1 * inset];
        const h10 = [x1 + hw1 * inset, y1, z1 - hw1 * inset];
        const h11 = [x1 + hw1 * inset, y1, z1 + hw1 * inset];
        const h01 = [x1 - hw1 * inset, y1, z1 + hw1 * inset];

        glassCursor.pushQuad(g01, g11, h11, h01, stress, 2.0);
        glassCursor.pushQuad(g10, g00, h00, h10, stress, 2.0);
        glassCursor.pushQuad(g11, g10, h10, h11, stress, 2.0);
        glassCursor.pushQuad(g00, g01, h01, h00, stress, 2.0);
      }

      // LAYER 4: X-RAY Load-Path Axial & Shear Force Isolines
      if (sim.layerXray) {
        const lr = lerp(0.18, 1.0, stress);
        const lg = lerp(0.95, 0.32, stress);
        const lb = lerp(1.0, 0.16, stress);
        lineCursor.pushLine(c00[0], c00[1], c00[2], t10[0], t10[1], t10[2], lr, lg, lb, 0.72);
        lineCursor.pushLine(c10[0], c10[1], c10[2], t11[0], t11[1], t11[2], lr, lg, lb, 0.72);
        lineCursor.pushLine(c11[0], c11[1], c11[2], t01[0], t01[1], t01[2], lr, lg, lb, 0.72);
        lineCursor.pushLine(c01[0], c01[1], c01[2], t00[0], t00[1], t00[2], lr, lg, lb, 0.72);
        lineCursor.pushLine(x0, y0, z0, x1, y1, z1, 0.35, 0.96, 1.0, 0.85);
      }
    }

    // 3. Crown Spire Pinnacle & Architectural Communications Mast above Story N
    const roofY = N * sh;
    const rx = sim.storyX[N], rz = sim.storyZ[N];
    const rHw = storyHalfWidth(N);
    if (sim.layerSGrid) {
      opaqueCursor.pushBeam(rx - rHw, roofY, rz - rHw, rx, roofY + 0.85, rz, 0.045, sim.storyStressNorm[N - 1], 0.0);
      opaqueCursor.pushBeam(rx + rHw, roofY, rz - rHw, rx, roofY + 0.85, rz, 0.045, sim.storyStressNorm[N - 1], 0.0);
      opaqueCursor.pushBeam(rx + rHw, roofY, rz + rHw, rx, roofY + 0.85, rz, 0.045, sim.storyStressNorm[N - 1], 0.0);
      opaqueCursor.pushBeam(rx - rHw, roofY, rz + rHw, rx, roofY + 0.85, rz, 0.045, sim.storyStressNorm[N - 1], 0.0);
      opaqueCursor.pushBeam(rx, roofY + 0.85, rz, rx + (sim.modalX * 0.14), roofY + 2.15, rz + (sim.modalZ * 0.14), 0.048, 0.45, 3.0);
    }
    // Aviation beacon light at spire tip
    const beaconPulse = 0.55 + 0.45 * Math.sin(t * 6.5);
    pointCursor.pushPoint(rx + (sim.modalX * 0.14), roofY + 2.18, rz + (sim.modalZ * 0.14), 1.0, 0.78, 0.25, beaconPulse);

    // 4. GOLDEN TUNED-MASS-DAMPER (TMD) PENDULUM SPHERE IN CROWN ATRIUM (Stories 18..23)
    const ancStory = cell.tmd.anchorStory;
    const ancY = ancStory * sh;
    const ancX = sim.storyX[ancStory];
    const ancZ = sim.storyZ[ancStory];
    const ancHw = storyHalfWidth(ancStory) * 0.62;

    const L = cell.tmd.cableLength;
    const relX = sim.tmdRelX;
    const relZ = sim.tmdRelZ;
    const horizSq = Math.min(L * L * 0.82, relX * relX + relZ * relZ);
    const dropY = Math.sqrt(L * L - horizSq);

    const sphX = ancX + relX;
    const sphY = ancY - dropY;
    const sphZ = ancZ + relZ;
    const sphR = cell.tmd.sphereRadius;
    const tmdEnergyNorm = clamp(Math.hypot(sim.tmdVx, sim.tmdVz) * 0.55, 0.15, 1.0);

    // Main 730-ton segmented Golden TMD Sphere + equatorial bumper collar
    opaqueCursor.pushSphere(sphX, sphY, sphZ, sphR, 14, 20, tmdEnergyNorm, 3.0);
    opaqueCursor.pushBox(sphX, sphY, sphZ, sphR * 1.12, 0.055, sphR * 1.12, tmdEnergyNorm, 3.0);

    // 4 Multi-strand steel suspension cables from Story-23 crown ring down to TMD sphere shoulders
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const ax = ancX + sx * ancHw;
      const az = ancZ + sz * ancHw;
      const bx = sphX + sx * sphR * 0.45;
      const by = sphY + sphR * 0.68;
      const bz = sphZ + sz * sphR * 0.45;
      opaqueCursor.pushBeam(ax, ancY, az, bx, by, bz, 0.022, 0.7, 3.0);
      lineCursor.pushLine(ax, ancY, az, bx, by, bz, 1.0, 0.86, 0.42, 0.85);
    }

    // 4 Hydraulic viscous bumper cylinders connecting atrium floor (Story 18) to TMD cradle pin
    const floorStory = tw.atriumStartStory;
    const flY = floorStory * sh;
    const flX = sim.storyX[floorStory];
    const flZ = sim.storyZ[floorStory];
    const flHw = storyHalfWidth(floorStory) * 0.72;
    for (const [sx, sz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      opaqueCursor.pushBeam(
        flX + sx * flHw, flY + 0.08, flZ + sz * flHw,
        sphX + sx * sphR * 0.35, sphY - sphR * 0.78, sphZ + sz * sphR * 0.35,
        0.028, tmdEnergyNorm, 4.0
      );
    }

    // Golden resonance aura halo points around TMD sphere
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2 + t * 1.6;
      pointCursor.pushPoint(
        sphX + Math.cos(a) * (sphR * 1.24),
        sphY + Math.sin(a * 2.0) * 0.12,
        sphZ + Math.sin(a) * (sphR * 1.24),
        1.0, 0.82, 0.28, 0.42 + 0.35 * tmdEnergyNorm
      );
    }

    // 5. Ambient metropolitan skyline lights & active weld sparks
    for (const cl of cityLights) {
      pointCursor.pushPoint(cl.x, cl.y, cl.z, cl.r, cl.g, cl.b, cl.a);
    }
    for (const sp of sim.sparks) {
      const alpha = clamp(sp.life / sp.maxLife, 0, 1);
      pointCursor.pushPoint(sp.x, sp.y, sp.z, 1.0, 0.88, 0.38, alpha);
    }

    // Camera matrix
    const cam = cell.camera;
    const rad = lerp(cam.orbitRadius, cam.crownFocusRadius, sim.camBlendCrown);
    const tgtY = lerp(cam.targetY, cam.crownFocusTargetY, sim.camBlendCrown);
    const tgtX = lerp(0, ancX * 0.5, sim.camBlendCrown);
    const tgtZ = lerp(0, ancZ * 0.5, sim.camBlendCrown);

    const cosE = Math.cos(sim.camElev);
    const eye = [
      tgtX + Math.sin(sim.camAzimuth) * rad * cosE,
      tgtY + Math.sin(sim.camElev) * rad + lerp(1.1, 0.3, sim.camBlendCrown),
      tgtZ + Math.cos(sim.camAzimuth) * rad * cosE
    ];
    const proj = mat4Perspective(
      (cell.display.fovDeg * Math.PI) / 180,
      cell.display.canvasWidth / cell.display.canvasHeight,
      cell.display.nearClip,
      cell.display.farClip
    );
    const view = mat4LookAt(eye, [tgtX, tgtY, tgtZ], [0, 1, 0]);
    const viewProj = mat4Mul(proj, view);

    return {
      viewProj,
      camPos: new Float32Array(eye),
      time: sim.elapsedSec,
      xray: sim.layerXray,
      opaqueCursor,
      glassCursor,
      lineCursor,
      pointCursor
    };
  }

  function computeBomSchedule() {
    const tw = cell.tower;
    const steelTons = Math.round(tw.storyCount * tw.steelTonsPerStory + sim.outriggerBlend * tw.outriggerBonusSteelTons);
    const concreteM3 = Math.round(tw.storyCount * tw.concreteM3PerStory);
    const glazingM2 = Math.round((tw.storyCount - 5) * tw.glazingM2PerStory);
    return { steelTons, concreteM3, glazingM2, tmdTons: Math.round(cell.tmd.massTons) };
  }

  function drawBimHud(ctx) {
    const W = stageCanvas.width;
    const H = stageCanvas.height;
    const sc = cell.scenarios[sim.siteIndex];
    const bom = computeBomSchedule();

    ctx.save();

    // Subtle top vignette for crisp typography
    const topGrad = ctx.createLinearGradient(0, 0, 0, 74);
    topGrad.addColorStop(0, "rgba(4, 10, 22, 0.84)");
    topGrad.addColorStop(1, "rgba(4, 10, 22, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 74);

    // Header Title & Active Site Badge
    ctx.fillStyle = "#ffbe4f";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION STRATA-BIM 3D // AIA/NCS STRUCTURAL & SEISMIC DAMPER DIGITAL TWIN", 18, 20);
    ctx.fillStyle = "#eef6ff";
    ctx.font = "700 18px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("STRATA-BIM 3D: Parametric Megastructure & Golden TMD Pendulum", 18, 42);
    ctx.fillStyle = "#7ceeff";
    ctx.font = "600 11.5px Consolas, 'Courier New', monospace";
    ctx.fillText(`${sc.label}  |  MODE: ${sim.autopilot ? "AI SEISMIC AUTOPILOT" : "MANUAL ENGINEER"}`, 18, 59);

    // Top-Right Telemetry Pills (FPS, Score, Certified Quakes)
    ctx.fillStyle = "rgba(8, 18, 36, 0.84)";
    ctx.strokeStyle = "rgba(255, 190, 79, 0.45)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(W - 356, 12, 338, 46, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#3ef29c";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 342, 31);
    ctx.fillStyle = "#ffbe4f";
    ctx.fillText(`CERTIFIED ${sim.certifiedStages}`, W - 268, 31);
    ctx.fillStyle = "#38e8ff";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 154, 31);

    // Active AIA/NCS Layer Indicators
    const layers = [
      ["S-GRID", sim.layerSGrid, "#38e8ff"],
      ["M-HVAC", sim.layerMHvac, "#2ef29c"],
      ["A-GLAZ", sim.layerAGlaz, "#8ec5ff"],
      ["X-RAY", sim.layerXray, "#ffbe4f"]
    ];
    let lx = W - 342;
    for (const [lbl, on, col] of layers) {
      ctx.fillStyle = on ? col : "rgba(140, 165, 195, 0.38)";
      ctx.fillText(`${on ? "[x]" : "[ ]"} ${lbl}`, lx, 49);
      lx += 82;
    }

    // LEFT PANEL: Seismic Ground Motion & Column Inter-Story Drift FEA
    const lpX = 16, lpY = 78, lpW = 282, lpH = 292;
    ctx.fillStyle = "rgba(7, 15, 30, 0.80)";
    ctx.strokeStyle = "rgba(56, 232, 255, 0.32)";
    ctx.beginPath();
    ctx.roundRect(lpX, lpY, lpW, lpH, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#38e8ff";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText("SEISMIC P/S-WAVE & DRIFT FEA", lpX + 12, lpY + 20);

    const driftPct = (sim.peakDriftRatio * 100).toFixed(2);
    const statusCol =
      sim.status === "CRITICAL_DRIFT_ALARM" ? "#ff4838" :
      sim.status === "SEISMIC_SHEAR_WARNING" ? "#ffbe4f" : "#2ef29c";

    const rowsLeft = [
      ["SEISMIC MAGNITUDE", `Mw ${sim.magnitude.toFixed(2)} (${sim.pgaG.toFixed(2)}g PGA)`, "#ffd27a"],
      ["ROOF CROWN SWAY", `${sim.roofSwayMeters.toFixed(2)} m`, "#eef6ff"],
      ["PEAK STORY DRIFT", `${driftPct}% (lim 1.15%)`, statusCol],
      ["PEAK AXIAL STRESS", `${sim.peakStressMpa.toFixed(0)} MPa`, "#7ceeff"],
      ["SAFETY FACTOR", `${sim.safetyFactor.toFixed(2)}x`, statusCol],
      ["OUTRIGGER BRB", sim.outriggerActive ? `WELDED (${Math.round(sim.outriggerBlend * 100)}%)` : "STANDBY [SPACE]", sim.outriggerActive ? "#2ef29c" : "#ffbe4f"]
    ];
    let ry = lpY + 40;
    ctx.font = "600 11px Consolas, 'Courier New', monospace";
    for (const [k, v, c] of rowsLeft) {
      ctx.fillStyle = "#93adc8";
      ctx.fillText(k, lpX + 12, ry);
      ctx.fillStyle = c;
      ctx.textAlign = "right";
      ctx.fillText(v, lpX + lpW - 12, ry);
      ctx.textAlign = "left";
      ry += 19;
    }

    // P/S-Wave Ground Acceleration Seismograph Waveform
    const sgX = lpX + 12, sgY = lpY + 162, sgW = lpW - 24, sgH = 48;
    ctx.fillStyle = "rgba(4, 9, 18, 0.85)";
    ctx.strokeStyle = "rgba(56, 232, 255, 0.24)";
    ctx.fillRect(sgX, sgY, sgW, sgH);
    ctx.strokeRect(sgX, sgY, sgW, sgH);
    ctx.fillStyle = "#88a8c8";
    ctx.font = "600 9.5px Consolas, 'Courier New', monospace";
    ctx.fillText("P/S GROUND ACCEL SEISMOGRAPH", sgX + 6, sgY + 12);

    ctx.strokeStyle = "#38e8ff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const hLen = sim.seismoHistory.length;
    for (let i = 0; i < hLen; i++) {
      const idx = (sim.seismoPtr + i) % hLen;
      const px = sgX + (i / (hLen - 1)) * sgW;
      const py = sgY + sgH * 0.56 - sim.seismoHistory[idx] * (sgH * 0.36);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 24-Story Inter-Story Drift Profile Sparkbar
    const dpX = lpX + 12, dpY = lpY + 220, dpW = lpW - 24, dpH = 58;
    ctx.fillStyle = "rgba(4, 9, 18, 0.85)";
    ctx.fillRect(dpX, dpY, dpW, dpH);
    ctx.strokeStyle = "rgba(255, 190, 79, 0.24)";
    ctx.strokeRect(dpX, dpY, dpW, dpH);
    ctx.fillStyle = "#ffd27a";
    ctx.fillText("24-STORY INTER-STORY DRIFT PROFILE", dpX + 6, dpY + 12);

    const barW = (dpW - 12) / N;
    for (let s = 0; s < N; s++) {
      const norm = clamp(sim.storyDrift[s] / cell.fea.criticalDriftRatio, 0.05, 1.0);
      const bh = norm * (dpH - 20);
      ctx.fillStyle = norm > 0.82 ? "#ff4838" : norm > 0.55 ? "#ffbe4f" : "#2ef29c";
      ctx.fillRect(dpX + 6 + s * barW, dpY + dpH - 4 - bh, Math.max(2, barW - 1.5), bh);
    }

    // RIGHT PANEL: Golden TMD Pendulum Phase Scope & Live BIM BOM Schedule
    const rpW = 282, rpH = 292, rpX = W - rpW - 16, rpY = 78;
    ctx.fillStyle = "rgba(7, 15, 30, 0.80)";
    ctx.strokeStyle = "rgba(255, 190, 79, 0.36)";
    ctx.beginPath();
    ctx.roundRect(rpX, rpY, rpW, rpH, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#ffbe4f";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText("GOLDEN TMD PENDULUM & BIM BOM", rpX + 12, rpY + 20);

    // Lissajous Counter-Oscillation Phase Scope (Tower Sway X vs TMD Pendulum X)
    const scX = rpX + 14, scY = rpY + 30, scS = 94;
    ctx.fillStyle = "rgba(4, 9, 18, 0.88)";
    ctx.strokeStyle = "rgba(255, 190, 79, 0.30)";
    ctx.fillRect(scX, scY, scS, scS);
    ctx.strokeRect(scX, scY, scS, scS);
    ctx.strokeStyle = "rgba(120, 170, 220, 0.22)";
    ctx.beginPath();
    ctx.moveTo(scX + scS * 0.5, scY); ctx.lineTo(scX + scS * 0.5, scY + scS);
    ctx.moveTo(scX, scY + scS * 0.5); ctx.lineTo(scX + scS, scY + scS * 0.5);
    ctx.stroke();

    ctx.strokeStyle = "#ffbe4f";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    const pLen = sim.phaseTrailTower.length;
    for (let i = 0; i < pLen; i++) {
      const idx = (sim.phasePtr + i) % pLen;
      const px = scX + scS * 0.5 + sim.phaseTrailTower[idx] * (scS * 0.42);
      const py = scY + scS * 0.5 - sim.phaseTrailTmd[idx] * (scS * 0.42);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    // Live TMD sphere dot on scope
    const lastIdx = (sim.phasePtr + pLen - 1) % pLen;
    ctx.fillStyle = "#ffe082";
    ctx.beginPath();
    ctx.arc(
      scX + scS * 0.5 + sim.phaseTrailTower[lastIdx] * (scS * 0.42),
      scY + scS * 0.5 - sim.phaseTrailTmd[lastIdx] * (scS * 0.42),
      3.5, 0, Math.PI * 2
    );
    ctx.fill();

    // TMD Metrics beside scope
    const tx = scX + scS + 10;
    ctx.font = "600 10.5px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#93adc8";
    ctx.fillText("MASS:", tx, scY + 16);
    ctx.fillStyle = "#ffd27a";
    ctx.fillText(`${bom.tmdTons} TONS`, tx + 52, scY + 16);

    ctx.fillStyle = "#93adc8";
    ctx.fillText("STROKE:", tx, scY + 36);
    ctx.fillStyle = "#eef6ff";
    ctx.fillText(`${(Math.hypot(sim.tmdRelX, sim.tmdRelZ) * 1.4).toFixed(2)} m`, tx + 52, scY + 36);

    ctx.fillStyle = "#93adc8";
    ctx.fillText("PHASE:", tx, scY + 56);
    ctx.fillStyle = "#2ef29c";
    ctx.fillText(`-${sim.tmdPhaseLagDeg.toFixed(1)} deg`, tx + 52, scY + 56);

    ctx.fillStyle = "#93adc8";
    ctx.fillText("DAMPED:", tx, scY + 76);
    ctx.fillStyle = "#38e8ff";
    ctx.fillText(`${sim.dissipatedEnergyMj.toFixed(1)} MJ`, tx + 52, scY + 76);

    ctx.fillStyle = "#88a8c8";
    ctx.font = "600 9px Consolas, 'Courier New', monospace";
    ctx.fillText("PHASE LISSAJOUS", scX + 5, scY + scS - 5);

    // Live AIA / BIM Quantity Takeoff & Tonnage Schedule
    ctx.fillStyle = "#38e8ff";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText("LIVE BIM QUANTITY SCHEDULE (BOM)", rpX + 12, rpY + 146);

    const bomRows = [
      ["S-GRID DIAGRID STEEL", `${bom.steelTons.toLocaleString()} t`, "#eef6ff"],
      ["M-HVAC CORE CONCRETE", `${bom.concreteM3.toLocaleString()} m3`, "#9be7ff"],
      ["A-GLAZ CURTAIN GLASS", `${bom.glazingM2.toLocaleString()} m2`, "#8ec5ff"],
      ["CROWN GOLDEN TMD", `${bom.tmdTons} t (4-CABLE)`, "#ffd27a"],
      ["STRUCTURAL STATE", sim.status, statusCol]
    ];
    let by = rpY + 166;
    ctx.font = "600 10.5px Consolas, 'Courier New', monospace";
    for (const [k, v, c] of bomRows) {
      ctx.fillStyle = "#93adc8";
      ctx.fillText(k, rpX + 12, by);
      ctx.fillStyle = c;
      ctx.textAlign = "right";
      ctx.fillText(v, rpX + rpW - 12, by);
      ctx.textAlign = "left";
      by += 20;
    }

    // FEA Stress Colorbar Legend at bottom of right panel
    const lgX = rpX + 12, lgY = rpY + 266, lgW = rpW - 24, lgH = 10;
    const heatGrad = ctx.createLinearGradient(lgX, 0, lgX + lgW, 0);
    heatGrad.addColorStop(0.0, "#195ceb");
    heatGrad.addColorStop(0.25, "#14d1f5");
    heatGrad.addColorStop(0.50, "#24e685");
    heatGrad.addColorStop(0.75, "#ffbd29");
    heatGrad.addColorStop(1.0, "#ff3824");
    ctx.fillStyle = heatGrad;
    ctx.fillRect(lgX, lgY, lgW, lgH);
    ctx.fillStyle = "#b8cde4";
    ctx.font = "600 9px Consolas, 'Courier New', monospace";
    ctx.fillText("100 MPa (ELASTIC)", lgX, lgY - 3);
    ctx.textAlign = "right";
    ctx.fillText("620 MPa (YIELD)", lgX + lgW, lgY - 3);
    ctx.textAlign = "left";

    ctx.restore();
  }

  // Event Listeners
  if (slMag) {
    slMag.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.magnitude = clamp(Number(slMag.value), cell.seismic.minMagnitude, cell.seismic.maxMagnitude);
      syncUiControls();
    });
  }
  if (slTune) {
    slTune.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.tmdTune = clamp(Number(slTune.value), 0.65, 1.35);
      syncUiControls();
    });
  }
  if (btnSGrid) btnSGrid.addEventListener("click", () => { audio.unlock(); sim.autopilot = false; sim.layerSGrid = !sim.layerSGrid; syncUiControls(); });
  if (btnMHvac) btnMHvac.addEventListener("click", () => { audio.unlock(); sim.autopilot = false; sim.layerMHvac = !sim.layerMHvac; syncUiControls(); });
  if (btnAGlaz) btnAGlaz.addEventListener("click", () => { audio.unlock(); sim.autopilot = false; sim.layerAGlaz = !sim.layerAGlaz; syncUiControls(); });
  if (btnXray) btnXray.addEventListener("click", () => { audio.unlock(); sim.autopilot = false; sim.layerXray = !sim.layerXray; syncUiControls(); });
  if (btnSite) btnSite.addEventListener("click", () => { audio.unlock(); sim.autopilot = false; loadScenario(sim.siteIndex + 1, true); });
  if (btnBrace) {
    btnBrace.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      if (sim.outriggerActive) {
        sim.outriggerActive = false;
        syncUiControls();
      } else {
        engageOutriggerBrb();
      }
    });
  }
  if (btnCrown) btnCrown.addEventListener("click", () => { audio.unlock(); sim.autopilot = false; sim.crownFocus = !sim.crownFocus; syncUiControls(); });
  if (btnAuto) btnAuto.addEventListener("click", () => { audio.unlock(); sim.autopilot = !sim.autopilot; syncUiControls(); });
  if (btnAudio) btnAudio.addEventListener("click", () => { audio.unlock(); audio.muted = !audio.muted; syncUiControls(); });

  stageCanvas.addEventListener("pointerdown", (e) => {
    audio.unlock();
    sim.dragging = true;
    sim.lastMouseX = e.clientX;
    sim.lastMouseY = e.clientY;
  });
  window.addEventListener("pointermove", (e) => {
    if (!sim.dragging) return;
    const dx = e.clientX - sim.lastMouseX;
    const dy = e.clientY - sim.lastMouseY;
    sim.lastMouseX = e.clientX;
    sim.lastMouseY = e.clientY;
    sim.camAzimuth -= dx * 0.0065;
    sim.camElev = clamp(sim.camElev + dy * 0.005, -0.05, 0.78);
  });
  window.addEventListener("pointerup", () => {
    sim.dragging = false;
  });

  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === "Digit1") { sim.autopilot = false; sim.layerSGrid = !sim.layerSGrid; syncUiControls(); }
    else if (e.code === "Digit2") { sim.autopilot = false; sim.layerMHvac = !sim.layerMHvac; syncUiControls(); }
    else if (e.code === "Digit3") { sim.autopilot = false; sim.layerAGlaz = !sim.layerAGlaz; syncUiControls(); }
    else if (e.code === "KeyX") { sim.autopilot = false; sim.layerXray = !sim.layerXray; syncUiControls(); }
    else if (e.code === "KeyC") { sim.autopilot = false; loadScenario(sim.siteIndex + 1, true); }
    else if (e.code === "Space") { sim.autopilot = false; engageOutriggerBrb(); }
    else if (e.code === "KeyV") { sim.autopilot = false; sim.crownFocus = !sim.crownFocus; syncUiControls(); }
    else if (e.code === "KeyP") { sim.autopilot = !sim.autopilot; syncUiControls(); }
    else if (e.code === "KeyM") { audio.muted = !audio.muted; syncUiControls(); }
    else if (e.code === "KeyR") { resetSimulation(sim.seed); }
    else if (e.code === "ArrowUp" || e.code === "KeyW") {
      sim.autopilot = false;
      sim.magnitude = clamp(sim.magnitude + 0.15, cell.seismic.minMagnitude, cell.seismic.maxMagnitude);
      syncUiControls();
    } else if (e.code === "ArrowDown" || e.code === "KeyS") {
      sim.autopilot = false;
      sim.magnitude = clamp(sim.magnitude - 0.15, cell.seismic.minMagnitude, cell.seismic.maxMagnitude);
      syncUiControls();
    } else if (e.code === "ArrowRight" || e.code === "KeyD") {
      sim.autopilot = false;
      sim.tmdTune = clamp(sim.tmdTune + 0.04, 0.65, 1.35);
      syncUiControls();
    } else if (e.code === "ArrowLeft" || e.code === "KeyA") {
      sim.autopilot = false;
      sim.tmdTune = clamp(sim.tmdTune - 0.04, 0.65, 1.35);
      syncUiControls();
    }
  });

  function renderCompositeFrame(checkGlErr = false) {
    const buffers = buildRenderBuffers();
    renderer.render(buffers, checkGlErr);
    stageCtx.drawImage(glCanvas, 0, 0, stageCanvas.width, stageCanvas.height);
    drawBimHud(stageCtx);
  }

  function buildTeleionState() {
    const bom = computeBomSchedule();
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      magnitude_mw: Number(sim.magnitude.toFixed(2)),
      pga_g: Number(sim.pgaG.toFixed(3)),
      peak_drift_pct: Number((sim.peakDriftRatio * 100).toFixed(3)),
      peak_stress_mpa: Number(sim.peakStressMpa.toFixed(1)),
      safety_factor: Number(sim.safetyFactor.toFixed(2)),
      tmd_stroke_m: Number((Math.hypot(sim.tmdRelX, sim.tmdRelZ) * 1.4).toFixed(3)),
      tmd_phase_lag_deg: Number(sim.tmdPhaseLagDeg.toFixed(1)),
      dissipated_energy_mj: Number(sim.dissipatedEnergyMj.toFixed(2)),
      steel_tonnage: bom.steelTons,
      outrigger_reinforced: sim.outriggerActive,
      layers: {
        s_grid: sim.layerSGrid,
        m_hvac: sim.layerMHvac,
        a_glaz: sim.layerAGlaz,
        xray: sim.layerXray
      },
      site_mode: cell.scenarios[sim.siteIndex].id,
      certified_stages: sim.certifiedStages,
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
      magnitude_mw: st.magnitude_mw,
      peak_drift_pct: st.peak_drift_pct,
      peak_stress_mpa: st.peak_stress_mpa,
      tmd_stroke_m: st.tmd_stroke_m,
      steel_tonnage: st.steel_tonnage,
      certifiedStages: sim.certifiedStages,
      entities: N * 12 + cityLights.length + sim.sparks.length,
      drawCalls: renderer.lastDrawCalls,
      webglErrors: renderer.webglErrorCount,
      status: sim.status,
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

bootStrataBim().catch((err) => {
  console.error("[STRATA-BIM 3D] Boot failed:", err);
});
