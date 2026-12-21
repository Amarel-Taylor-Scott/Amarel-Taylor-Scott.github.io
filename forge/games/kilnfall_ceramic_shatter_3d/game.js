/**
 * KILNFALL 3D: Glazed Ceramic Hex-to-Triangle Thermal Fracture (kilnfall_ceramic_shatter_3d)
 * Pure 60fps WebGL2 (GLSL 300 es) living destructible landscape & storm-survival arena:
 * - Specular cobalt-blue, celadon-cyan, and warm-terracotta glazed-ceramic hexagonal domes and bridges
 * - Dual-lobe GGX Clearcoat Ceramic Specular Shader (base ceramic roughness + glossy clearcoat glaze + porcelain crazing)
 * - Dynamic Hex-to-6-Triangle 3D Thermal Fracture when hit by Thermal Lance or Frost Meteors
 * - Harvest glowing Kiln-Core Embers & reignite 4 Frozen Village Beacons before the Blizzard Meter peaks!
 * - WebAudio porcelain shatter chimes + smart AI Ember Runner autopilot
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

class CeramicChimeAudio {
  constructor(cfg) {
    this.cfg = cfg;
    this.events = [];
    this.lastByType = new Map();
    this.ctx = null;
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
    } catch {
      this.ctx = null;
    }
  }
  emit(type, intensity, elapsedSec) {
    const t = Number((elapsedSec || 0).toFixed(4));
    const norm = clamp(intensity !== undefined ? intensity : 0.9, 0.1, 1.35);
    const prev = this.lastByType.get(type);
    if (prev !== undefined && t - prev < this.cfg.minEventIntervalSec) return;
    this.lastByType.set(type, t);
    if (this.events.length >= this.cfg.eventCapacity) this.events.shift();
    this.events.push({ t, type, intensity: Number(norm.toFixed(3)) });
    this._playCeramicSfx(type, norm);
  }
  _playCeramicSfx(type, intensity) {
    if (this.muted || !this.ctx || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const gainBase = this.cfg.masterGain * clamp(intensity, 0.1, 1.3);
    try {
      if (type === "explosion" || type === "hit") {
        // Multi-shard glazed porcelain shatter chimes (6 staggered crystalline pings!)
        const ratios = [1.0, 1.26, 1.50, 1.89, 2.24, 2.67];
        for (let i = 0; i < ratios.length; i++) {
          const t0 = now + i * 0.016;
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = i % 2 === 0 ? "sine" : "triangle";
          osc.frequency.setValueAtTime(this.cfg.chimeBaseHz * ratios[i], t0);
          osc.frequency.exponentialRampToValueAtTime(this.cfg.chimeBaseHz * ratios[i] * 0.94, t0 + 0.28);
          g.gain.setValueAtTime(gainBase * 0.34, t0);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.30);
          osc.connect(g);
          g.connect(this.ctx.destination);
          osc.start(t0);
          osc.stop(t0 + 0.32);
        }
      } else if (type === "wave_clear" || type === "pickup" || type === "gate") {
        // Warm kiln beacon ignition chord
        const notes = type === "pickup" ? [659.25, 987.77] : [440, 554.37, 659.25, 880];
        notes.forEach((hz, idx) => {
          const t0 = now + idx * 0.025;
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(hz, t0);
          g.gain.setValueAtTime(gainBase * 0.38, t0);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
          osc.connect(g);
          g.connect(this.ctx.destination);
          osc.start(t0);
          osc.stop(t0 + 0.48);
        });
      } else {
        // Thermal lance plasma discharge
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(920, now);
        osc.frequency.exponentialRampToValueAtTime(240, now + 0.16);
        g.gain.setValueAtTime(gainBase * 0.42, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.2);
      }
    } catch {
      // Headless safe
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

const CERAMIC_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec3 a_color;
layout(location = 3) in float a_matId;

uniform mat4 u_viewProj;
out vec3 v_worldPos;
out vec3 v_normal;
out vec3 v_color;
out float v_matId;

void main() {
  v_worldPos = a_pos;
  v_normal = a_normal;
  v_color = a_color;
  v_matId = a_matId;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
}
`;

const CERAMIC_FS = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_normal;
in vec3 v_color;
in float v_matId;

uniform vec3 u_camPos;
uniform vec3 u_runnerPos;
uniform vec4 u_beacons[4]; // xyz = pos, w = heat (0..1)
uniform float u_baseRough;
uniform float u_clearRough;
uniform float u_blizzard;
uniform float u_time;

out vec4 fragColor;

float dGgx(float ndh, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float denom = (ndh * ndh * (a2 - 1.0) + 1.0);
  return a2 / max(3.14159265 * denom * denom, 0.0001);
}

void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);
  vec3 Lsun = normalize(vec3(0.46, 0.78, 0.42));
  vec3 Lsky = normalize(vec3(-0.52, 0.48, -0.70));

  float ndl = max(dot(N, Lsun), 0.0);
  float ndv = max(dot(N, V), 0.001);
  vec3 H = normalize(Lsun + V);
  float ndh = max(dot(N, H), 0.0);

  // Dual-Lobe GGX Ceramic Base + High-IOR Glazed Clearcoat Specular!
  float specBase = dGgx(ndh, u_baseRough) * 0.22;
  float specCoat = dGgx(ndh, u_clearRough) * 0.52;
  float fresnel = pow(1.0 - ndv, 4.0);

  vec3 albedo = v_color;

  // Fine glazed porcelain crazing / hexagonal crackle pattern on ceramic surfaces (matId < 1.5)
  if (v_matId < 1.5) {
    float cx = abs(fract(v_worldPos.x * 1.35 + v_worldPos.z * 0.65) - 0.5);
    float cz = abs(fract(v_worldPos.z * 1.45 - v_worldPos.x * 0.45) - 0.5);
    float crackle = smoothstep(0.032, 0.006, min(cx, cz));
    albedo = mix(albedo, albedo * 0.72 + vec3(0.18, 0.24, 0.34), crackle * 0.45);
  }

  // Warm Kiln-Core & Village Beacon point light radiance
  vec3 beaconGlow = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 bp = u_beacons[i].xyz;
    float bh = u_beacons[i].w;
    float d = length(v_worldPos - bp);
    float att = bh / (1.0 + 0.08 * d * d);
    beaconGlow += vec3(1.0, 0.62, 0.22) * att * 1.35;
  }
  float dRun = length(v_worldPos - u_runnerPos);
  beaconGlow += vec3(1.0, 0.76, 0.34) * (0.95 / (1.0 + 0.14 * dRun * dRun));

  vec3 lit = albedo * (0.38 + 0.72 * ndl + 0.24 * max(dot(N, Lsky), 0.0)) + beaconGlow * albedo * 1.1;

  if (v_matId < 1.5) {
    // Glazed Ceramic Dome/Tile/Shard Clearcoat Highlight
    lit += vec3(0.96, 0.98, 1.0) * (specBase + specCoat * (0.45 + 0.55 * fresnel));
    lit += vec3(0.55, 0.88, 1.0) * fresnel * 0.34;
    if (v_matId > 0.5) {
      // Newly fractured tumbling shard glowing kiln-hot fracture edge!
      lit += vec3(1.0, 0.55, 0.18) * 0.32;
    }
  } else if (v_matId < 2.5) {
    // Emissive Kiln-Core Ember / Ignited Beacon Flame / Thermal Runner Core
    float pulse = 0.82 + 0.18 * sin(u_time * 7.5 + v_worldPos.x);
    lit = v_color * (1.15 * pulse) + vec3(1.0, 0.92, 0.72) * fresnel * 0.6;
  } else {
    // Basalt Caldera Under- Kiln Magma Lattice
    float vein = 0.5 + 0.5 * sin(v_worldPos.x * 0.9) * cos(v_worldPos.z * 0.9);
    lit += vec3(0.95, 0.38, 0.12) * pow(vein, 3.0) * (0.48 - 0.22 * u_blizzard);
  }

  // Frost rim tint as Blizzard Meter rises
  lit = mix(lit, lit * vec3(0.86, 0.95, 1.08) + vec3(0.08, 0.16, 0.26), u_blizzard * 0.32);

  fragColor = vec4(lit, 1.0);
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
  gl_PointSize = u_pointSize / max(1.0, gl_Position.w * 0.14);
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
    fragColor = vec4(v_color.rgb * (0.9 + 0.5 * g), v_color.a * g);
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

class MeshBatch {
  constructor(maxFloats) {
    this.buf = new Float32Array(maxFloats);
    this.idx = 0;
  }
  reset() {
    this.idx = 0;
  }
  pushTri(p0, p1, p2, col, matId) {
    if (this.idx + 30 > this.buf.length) return;
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    for (const p of [p0, p1, p2]) {
      this.buf[this.idx] = p[0];
      this.buf[this.idx + 1] = p[1];
      this.buf[this.idx + 2] = p[2];
      this.buf[this.idx + 3] = nx;
      this.buf[this.idx + 4] = ny;
      this.buf[this.idx + 5] = nz;
      this.buf[this.idx + 6] = col[0];
      this.buf[this.idx + 7] = col[1];
      this.buf[this.idx + 8] = col[2];
      this.buf[this.idx + 9] = matId;
      this.idx += 10;
    }
  }
  pushQuad(p0, p1, p2, p3, col, matId) {
    this.pushTri(p0, p1, p2, col, matId);
    this.pushTri(p0, p2, p3, col, matId);
  }
  pushBox(cx, cy, cz, hx, hy, hz, col, matId) {
    const x0 = cx - hx, x1 = cx + hx;
    const y0 = cy - hy, y1 = cy + hy;
    const z0 = cz - hz, z1 = cz + hz;
    this.pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col, matId);
    this.pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], col, matId);
    this.pushQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], col, matId);
    this.pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], col, matId);
    this.pushQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], col, matId);
    this.pushQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col, matId);
  }
}

async function bootKilnfallCeramic3D() {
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
  if (!gl) throw new Error("WebGL2 required for KILNFALL 3D");

  const ceramicProg = compileProgram(gl, CERAMIC_VS, CERAMIC_FS);
  const fxProg = compileProgram(gl, FX_VS, FX_FS);

  const solidVao = gl.createVertexArray();
  const solidVbo = gl.createBuffer();
  gl.bindVertexArray(solidVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, solidVbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 40, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 40, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 40, 24);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 40, 36);

  const fxVao = gl.createVertexArray();
  const fxVbo = gl.createBuffer();
  gl.bindVertexArray(fxVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
  gl.bindVertexArray(null);

  const uCer = {
    viewProj: gl.getUniformLocation(ceramicProg, "u_viewProj"),
    camPos: gl.getUniformLocation(ceramicProg, "u_camPos"),
    runnerPos: gl.getUniformLocation(ceramicProg, "u_runnerPos"),
    beacons: gl.getUniformLocation(ceramicProg, "u_beacons[0]"),
    baseRough: gl.getUniformLocation(ceramicProg, "u_baseRough"),
    clearRough: gl.getUniformLocation(ceramicProg, "u_clearRough"),
    blizzard: gl.getUniformLocation(ceramicProg, "u_blizzard"),
    time: gl.getUniformLocation(ceramicProg, "u_time")
  };
  const uFx = {
    viewProj: gl.getUniformLocation(fxProg, "u_viewProj"),
    pointSize: gl.getUniformLocation(fxProg, "u_pointSize"),
    isPoint: gl.getUniformLocation(fxProg, "u_isPoint")
  };

  const mesh = new MeshBatch(480000);
  const lineBuf = new Float32Array(64000);
  const pointBuf = new Float32Array(42000);

  const params = new URLSearchParams(window.location.search);
  const initialAutopilot = params.get("autopilot") === "1" || params.get("ai") === "1";
  const initialSeed = Number(params.get("seed")) || cell.timing.defaultSeed;
  const rng = new SeededRng(initialSeed);
  const audio = new CeramicChimeAudio(cell.audio);

  const btnLance = document.getElementById("btn-lance");
  const btnBeacon = document.getElementById("btn-beacon");
  const btnMeteor = document.getElementById("btn-meteor");
  const btnAuto = document.getElementById("btn-auto");
  const btnAudio = document.getElementById("btn-audio");
  const keys = new Set();

  // Precompute 6 unit hex corner offsets
  const hexCorners = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    hexCorners.push([Math.cos(a), Math.sin(a)]);
  }

  // Glazed Ceramic Palette: Royal Cobalt, Terracotta Cinnabar, Celadon Jade, Porcelain Ivory
  const GLAZE_PALETTE = [
    [0.14, 0.42, 0.88], // Specular Cobalt Glaze
    [0.84, 0.38, 0.20], // Fired Terracotta Glaze
    [0.22, 0.72, 0.76], // Celadon Turquoise Glaze
    [0.88, 0.84, 0.76]  // Warm Porcelain Cream Glaze
  ];

  const sim = {
    seed: initialSeed,
    autopilot: initialAutopilot,
    frame: 0,
    elapsedSec: 0,
    fps: 60,
    score: 0,
    webglErrors: 0,
    drawCalls: 0,
    blizzardMeter: 0.22,
    hexesFractured: 0,
    shardsSpawned: 0,
    embersHarvested: 0,
    beaconsReignited: 0,
    carriedEmbers: 1,
    lanceCooldown: 0,
    meteorTimer: 0.8,
    camAz: 0.62,
    camEl: cell.camera.elevation,
    status: "FRACTURE CERAMIC DOMES -> HARVEST KILN EMBERS -> IGNITE 4 BEACONS",
    runner: {
      x: 0,
      y: 0.8,
      z: 2.2,
      vx: 0,
      vz: 0,
      facingAngle: 0
    },
    hexTiles: [],
    shards: [],
    embers: [],
    beacons: [],
    meteors: [],
    lanceBeams: [],
    snow: []
  };

  function buildCeramicCaldera() {
    sim.hexTiles = [];
    const R = cell.ceramic.hexGridRadius;
    const hr = cell.ceramic.hexOuterRadius;
    const stepX = Math.sqrt(3) * hr * 1.03;
    const stepZ = 1.5 * hr * 1.03;

    for (let q = -R; q <= R; q++) {
      for (let r = -R; r <= R; r++) {
        const s = -q - r;
        const hexDist = Math.max(Math.abs(q), Math.abs(r), Math.abs(s));
        if (hexDist > R) continue;

        const cx = (q + r * 0.5) * stepX;
        const cz = r * stepZ;

        // Domes cluster at mid-ring & outer sanctuary clusters; flat glazed bridges connect them!
        const isCenterHub = hexDist <= 1;
        const isDome = !isCenterHub && ((Math.abs(q - r) % 2 === 0 && hexDist >= 2) || hexDist === 4);
        const paletteIdx = (Math.abs(q * 3 + r * 5) + (isDome ? 1 : 0)) % GLAZE_PALETTE.length;
        const baseY = isCenterHub ? 0.15 : (hexDist === 2 ? 0.05 : 0.18 * Math.sin(q + r));

        sim.hexTiles.push({
          q,
          r,
          x: cx,
          y: baseY,
          z: cz,
          isDome,
          isCenterHub,
          apexLift: isDome ? cell.ceramic.domeExtraHeight : 0.12,
          color: GLAZE_PALETTE[paletteIdx],
          intact: true,
          regrowTimer: 0
        });
      }
    }

    const br = cell.beacons.beaconRingRadius;
    const labels = ["NORTH KILN BEACON", "EAST KILN BEACON", "SOUTH KILN BEACON", "WEST KILN BEACON"];
    const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    sim.beacons = dirs.map(([dx, dz], i) => ({
      id: i,
      label: labels[i],
      x: dx * br,
      y: 0.4,
      z: dz * br,
      heat: cell.beacons.initialHeat + (i % 2) * 0.12,
      pulseFlash: 0
    }));
  }

  function fractureHexTile(tile, sourceTag) {
    if (!tile || !tile.intact || tile.isCenterHub) return false;
    tile.intact = false;
    tile.regrowTimer = cell.ceramic.regrowSec;
    sim.hexesFractured++;
    sim.score += cell.lance.shatterScore;

    const hr = cell.ceramic.hexOuterRadius * 0.96;
    const th = cell.ceramic.tileThickness;

    // Dynamically split the glazed hex into 6 independent tumbling 3D triangular ceramic shards!
    for (let i = 0; i < 6; i++) {
      if (sim.shards.length >= cell.ceramic.maxCeramicShards) sim.shards.shift();
      const c0 = hexCorners[i];
      const c1 = hexCorners[(i + 1) % 6];
      const midAngle = ((i + 0.5) / 6) * Math.PI * 2 + Math.PI / 6;
      const dirX = Math.cos(midAngle);
      const dirZ = Math.sin(midAngle);
      const outSpd = rng.range(3.2, 7.6);

      // Local triangle vertices relative to wedge centroid
      const centX = ((c0[0] + c1[0]) * hr) / 3;
      const centZ = ((c0[1] + c1[1]) * hr) / 3;

      sim.shards.push({
        x: tile.x + centX,
        y: tile.y + tile.apexLift * 0.5 + 0.25,
        z: tile.z + centZ,
        vx: dirX * outSpd + rng.range(-1.2, 1.2),
        vy: rng.range(4.8, 9.4),
        vz: dirZ * outSpd + rng.range(-1.2, 1.2),
        rotX: 0,
        rotY: 0,
        rotZ: 0,
        vRotX: rng.range(-8.5, 8.5),
        vRotY: rng.range(-7.5, 7.5),
        vRotZ: rng.range(-8.5, 8.5),
        v0: [-centX, tile.apexLift * 0.55, -centZ],
        v1: [c0[0] * hr - centX, 0, c0[1] * hr - centZ],
        v2: [c1[0] * hr - centX, 0, c1[1] * hr - centZ],
        thickness: th * 0.72,
        color: tile.color,
        life: rng.range(1.8, 2.9)
      });
      sim.shardsSpawned++;
    }

    // Release glowing Kiln-Core Ember(s) from the shattered ceramic dome!
    const emberYield = tile.isDome ? 2 : 1;
    for (let e = 0; e < emberYield; e++) {
      sim.embers.push({
        x: tile.x + rng.range(-0.45, 0.45),
        y: tile.y + 1.15 + e * 0.35,
        z: tile.z + rng.range(-0.45, 0.45),
        vy: rng.range(2.2, 3.8),
        bobPhase: rng.range(0, Math.PI * 2),
        life: 14.0
      });
    }

    audio.emit("explosion", tile.isDome ? 1.12 : 0.92, sim.elapsedSec);
    sim.status = `${sourceTag} SHATTERED GLAZED HEX -> 6 TRIANGULAR CERAMIC SHARDS + KILN EMBER!`;
    return true;
  }

  function fireThermalLance(targetTile = null) {
    if (sim.lanceCooldown > 0) return;
    sim.lanceCooldown = cell.lance.cooldownSec;

    let best = targetTile;
    if (!best) {
      let bestScore = Infinity;
      const fx = Math.sin(sim.runner.facingAngle);
      const fz = Math.cos(sim.runner.facingAngle);
      for (const t of sim.hexTiles) {
        if (!t.intact || t.isCenterHub) continue;
        const dx = t.x - sim.runner.x;
        const dz = t.z - sim.runner.z;
        const dist = Math.hypot(dx, dz);
        if (dist > cell.lance.range || dist < 1.1) continue;
        const align = (dx * fx + dz * fz) / dist;
        const metric = dist - align * 3.5 - (t.isDome ? 2.2 : 0);
        if (metric < bestScore) {
          bestScore = metric;
          best = t;
        }
      }
    }

    if (best) {
      sim.runner.facingAngle = Math.atan2(best.x - sim.runner.x, best.z - sim.runner.z);
      sim.lanceBeams.push({
        x0: sim.runner.x,
        y0: sim.runner.y + 0.55,
        z0: sim.runner.z,
        x1: best.x,
        y1: best.y + best.apexLift * 0.6,
        z1: best.z,
        life: cell.lance.beamLifeSec,
        maxLife: cell.lance.beamLifeSec
      });
      audio.emit("fire", 0.88, sim.elapsedSec);
      fractureHexTile(best, "THERMAL LANCE");
    }
  }

  function spawnFrostMeteor() {
    const candidates = sim.hexTiles.filter((t) => t.intact && !t.isCenterHub);
    if (candidates.length === 0) return;
    const target = candidates[Math.floor(rng.next() * candidates.length)];
    sim.meteors.push({
      x: target.x + rng.range(-3.0, 3.0),
      y: 16.5,
      z: target.z + rng.range(-3.0, 3.0),
      tx: target.x,
      ty: target.y + 0.2,
      tz: target.z,
      targetTile: target
    });
  }

  function tryDepositBeaconEmbers() {
    if (sim.carriedEmbers <= 0) return false;
    for (const b of sim.beacons) {
      const d = Math.hypot(b.x - sim.runner.x, b.z - sim.runner.z);
      if (d <= cell.beacons.depositRadius) {
        const spent = sim.carriedEmbers;
        sim.carriedEmbers = 0;
        b.heat = clamp(b.heat + spent * cell.beacons.emberHeatRestore, 0, 1.25);
        b.pulseFlash = 1.3;
        sim.blizzardMeter = clamp(sim.blizzardMeter - cell.storm.blizzardReliefPerBeacon * spent * 0.65, 0.06, 0.96);
        sim.beaconsReignited++;
        sim.score += cell.beacons.reigniteBonusScore + spent * 420;
        audio.emit("wave_clear", 1.18, sim.elapsedSec);
        sim.status = `${b.label} REIGNITED (+${spent} EMBERS) // BLIZZARD PUSHED BACK!`;
        return true;
      }
    }
    return false;
  }

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || sim.seed || cell.timing.defaultSeed;
    rng.reset(sim.seed);
    audio.reset();
    sim.frame = 0;
    sim.elapsedSec = 0;
    sim.score = 0;
    sim.blizzardMeter = 0.22;
    sim.hexesFractured = 0;
    sim.shardsSpawned = 0;
    sim.embersHarvested = 0;
    sim.beaconsReignited = 0;
    sim.carriedEmbers = 1;
    sim.lanceCooldown = 0;
    sim.meteorTimer = 0.7;
    sim.camAz = 0.62;
    sim.status = "FRACTURE CERAMIC DOMES -> HARVEST KILN EMBERS -> IGNITE 4 BEACONS";

    sim.runner.x = 0;
    sim.runner.y = 0.8;
    sim.runner.z = 1.6;
    sim.runner.vx = 0;
    sim.runner.vz = 0;
    sim.runner.facingAngle = 0;

    buildCeramicCaldera();
    sim.shards = [];
    sim.embers = [];
    sim.meteors = [];
    sim.lanceBeams = [];
    sim.snow = [];
    for (let i = 0; i < cell.storm.snowFlakeCount; i++) {
      sim.snow.push({
        x: rng.range(-15, 15),
        y: rng.range(0.5, 14),
        z: rng.range(-15, 15),
        vx: rng.range(-3.2, -1.2),
        vy: rng.range(-4.6, -2.4),
        vz: rng.range(0.8, 2.6)
      });
    }
    syncUi();
  }

  function stepEmberRunnerAI(dt) {
    // Priority 1: If carrying >= 2 embers (or a beacon is below 42% heat and we have >= 1 ember), sprint to coldest beacon!
    const coldestBeacon = sim.beacons.slice().sort((a, b) => a.heat - b.heat)[0];
    let goalX = 0;
    let goalZ = 0;

    if (sim.carriedEmbers >= 2 || (sim.carriedEmbers >= 1 && coldestBeacon.heat < 0.48)) {
      goalX = coldestBeacon.x * 0.88;
      goalZ = coldestBeacon.z * 0.88;
    } else if (sim.embers.length > 0) {
      // Priority 2: Harvest nearest glowing Kiln-Core Ember!
      const nearestEmber = sim.embers.slice().sort((a, b) =>
        Math.hypot(a.x - sim.runner.x, a.z - sim.runner.z) - Math.hypot(b.x - sim.runner.x, b.z - sim.runner.z)
      )[0];
      goalX = nearestEmber.x;
      goalZ = nearestEmber.z;
    } else {
      // Priority 3: Approach intact glazed ceramic dome & fracture with Thermal Lance!
      const domes = sim.hexTiles.filter((t) => t.intact && t.isDome);
      const pool = domes.length > 0 ? domes : sim.hexTiles.filter((t) => t.intact && !t.isCenterHub);
      if (pool.length > 0) {
        pool.sort((a, b) =>
          Math.hypot(a.x - sim.runner.x, a.z - sim.runner.z) - Math.hypot(b.x - sim.runner.x, b.z - sim.runner.z)
        );
        const pick = pool[0];
        goalX = pick.x * 0.65;
        goalZ = pick.z * 0.65;
        if (sim.lanceCooldown <= 0 && Math.hypot(pick.x - sim.runner.x, pick.z - sim.runner.z) <= cell.lance.range) {
          fireThermalLance(pick);
        }
      }
    }

    // Periodically fire thermal lance at nearby ceramic domes while on the move for continuous action!
    if (sim.lanceCooldown <= 0 && sim.carriedEmbers < cell.embers.maxCarried) {
      const nearDome = sim.hexTiles.find(
        (t) => t.intact && t.isDome && Math.hypot(t.x - sim.runner.x, t.z - sim.runner.z) < cell.lance.range * 0.85
      );
      if (nearDome) fireThermalLance(nearDome);
    }

    const dx = goalX - sim.runner.x;
    const dz = goalZ - sim.runner.z;
    const d = Math.hypot(dx, dz) || 1;
    return {
      mx: d > 0.4 ? dx / d : 0,
      mz: d > 0.4 ? dz / d : 0
    };
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    sim.lanceCooldown = Math.max(0, sim.lanceCooldown - dt);

    if (sim.autopilot) {
      sim.camAz += cell.camera.azimuthSpeed * dt;
    }

    let mx = 0, mz = 0;
    if (sim.autopilot) {
      const ai = stepEmberRunnerAI(dt);
      mx = ai.mx;
      mz = ai.mz;
    } else {
      if (keys.has("KeyA") || keys.has("ArrowLeft")) mx -= 1;
      if (keys.has("KeyD") || keys.has("ArrowRight")) mx += 1;
      if (keys.has("KeyW") || keys.has("ArrowUp")) mz -= 1;
      if (keys.has("KeyS") || keys.has("ArrowDown")) mz += 1;
      const mlen = Math.hypot(mx, mz);
      if (mlen > 1) { mx /= mlen; mz /= mlen; }
    }

    sim.runner.vx = lerp(sim.runner.vx, mx * cell.storm.runnerSpeed, 0.22);
    sim.runner.vz = lerp(sim.runner.vz, mz * cell.storm.runnerSpeed, 0.22);
    sim.runner.x = clamp(sim.runner.x + sim.runner.vx * dt, -11.2, 11.2);
    sim.runner.z = clamp(sim.runner.z + sim.runner.vz * dt, -11.2, 11.2);
    if (Math.hypot(sim.runner.vx, sim.runner.vz) > 0.5) {
      sim.runner.facingAngle = Math.atan2(sim.runner.vx, sim.runner.vz);
    }

    // Regrow kiln-refired ceramic hexes
    for (const t of sim.hexTiles) {
      if (!t.intact) {
        t.regrowTimer -= dt;
        if (t.regrowTimer <= 0) {
          t.intact = true;
        }
      }
    }

    // Frost Meteor storm shower
    sim.meteorTimer -= dt;
    if (sim.meteorTimer <= 0) {
      sim.meteorTimer = cell.storm.meteorIntervalSec;
      spawnFrostMeteor();
    }

    for (let i = sim.meteors.length - 1; i >= 0; i--) {
      const m = sim.meteors[i];
      const dx = m.tx - m.x, dy = m.ty - m.y, dz = m.tz - m.z;
      const dist = Math.hypot(dx, dy, dz) || 1;
      const step = cell.storm.meteorFallSpeed * dt;
      if (dist <= step + 0.35 || m.y <= m.ty + 0.2) {
        if (m.targetTile && m.targetTile.intact) {
          fractureHexTile(m.targetTile, "FROST METEOR");
        } else {
          audio.emit("hit", 0.78, sim.elapsedSec);
        }
        sim.meteors.splice(i, 1);
      } else {
        m.x += (dx / dist) * step;
        m.y += (dy / dist) * step;
        m.z += (dz / dist) * step;
      }
    }

    // Step tumbling 3D triangular ceramic shards!
    for (let i = sim.shards.length - 1; i >= 0; i--) {
      const s = sim.shards[i];
      s.vy -= cell.ceramic.shardGravity * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      s.rotX += s.vRotX * dt;
      s.rotY += s.vRotY * dt;
      s.rotZ += s.vRotZ * dt;
      if (s.y < -0.55) {
        s.y = -0.55;
        s.vy = Math.abs(s.vy) * 0.42;
        s.vx *= 0.76;
        s.vz *= 0.76;
      }
      s.life -= dt;
      if (s.life <= 0) sim.shards.splice(i, 1);
    }

    // Step glowing Kiln-Core Embers & harvest pickup
    for (let i = sim.embers.length - 1; i >= 0; i--) {
      const em = sim.embers[i];
      em.life -= dt;
      em.bobPhase += dt * 4.5;
      em.vy = lerp(em.vy, 0, dt * 4.0);
      em.y = Math.max(0.85, em.y + em.vy * dt);

      const d = Math.hypot(em.x - sim.runner.x, em.z - sim.runner.z);
      if (d <= cell.embers.pickupRadius && sim.carriedEmbers < cell.embers.maxCarried) {
        sim.carriedEmbers++;
        sim.embersHarvested++;
        sim.score += cell.embers.harvestScore;
        audio.emit("pickup", 0.96, sim.elapsedSec);
        sim.embers.splice(i, 1);
        continue;
      }
      if (em.life <= 0) sim.embers.splice(i, 1);
    }

    // Auto-deposit embers when Runner passes near any Village Beacon
    if (sim.carriedEmbers > 0) {
      tryDepositBeaconEmbers();
    }

    // Update 4 Village Beacons heat & Blizzard Meter balance
    let avgBeaconHeat = 0;
    for (const b of sim.beacons) {
      b.heat = clamp(b.heat - cell.beacons.freezeDecayPerSec * dt, 0.08, 1.25);
      b.pulseFlash = Math.max(0, b.pulseFlash - dt * 1.6);
      avgBeaconHeat += b.heat * 0.25;
    }
    const netBlizzardRate = cell.storm.blizzardRisePerSec - (avgBeaconHeat - 0.35) * 0.045;
    sim.blizzardMeter = clamp(sim.blizzardMeter + netBlizzardRate * dt, 0.06, 0.95);

    // Step Thermal Lance beams & snow
    for (let i = sim.lanceBeams.length - 1; i >= 0; i--) {
      sim.lanceBeams[i].life -= dt;
      if (sim.lanceBeams[i].life <= 0) sim.lanceBeams.splice(i, 1);
    }
    for (const fl of sim.snow) {
      fl.x += fl.vx * dt * (0.7 + sim.blizzardMeter);
      fl.y += fl.vy * dt * (0.7 + sim.blizzardMeter);
      fl.z += fl.vz * dt;
      if (fl.y < 0.2) {
        fl.y = 13.5;
        fl.x = rng.range(-15, 15);
        fl.z = rng.range(-15, 15);
      }
    }

    sim.score += dt * (110 + avgBeaconHeat * 95);
  }

  function rotateVec3(v, rx, ry, rz) {
    let x = v[0], y = v[1], z = v[2];
    const cx = Math.cos(rx), sx = Math.sin(rx);
    let y1 = y * cx - z * sx, z1 = y * sx + z * cx;
    const cy = Math.cos(ry), sy = Math.sin(ry);
    let x2 = x * cy + z1 * sy, z2 = -x * sy + z1 * cy;
    const cz = Math.cos(rz), sz = Math.sin(rz);
    return [x2 * cz - y1 * sz, x2 * sz + y1 * cz, z2];
  }

  function renderWebGLKilnfall(checkErr = false) {
    mesh.reset();
    let lIdx = 0;
    let pIdx = 0;

    // 1. Sub-Kiln Glowing Basalt Caldera Floor
    mesh.pushQuad([-16, -0.82, -16], [-16, -0.82, 16], [16, -0.82, 16], [16, -0.82, -16], [0.16, 0.14, 0.20], 3.0);

    // 2. Intact Glazed Ceramic Hexagonal Domes & Bridges (built from 6 specular triangular facets each!)
    const hr = cell.ceramic.hexOuterRadius * 0.96;
    const th = cell.ceramic.tileThickness;
    for (const t of sim.hexTiles) {
      if (!t.intact) continue;
      const apex = [t.x, t.y + t.apexLift, t.z];
      const sideCol = [t.color[0] * 0.78, t.color[1] * 0.78, t.color[2] * 0.82];
      for (let i = 0; i < 6; i++) {
        const c0 = hexCorners[i];
        const c1 = hexCorners[(i + 1) % 6];
        const p0Top = [t.x + c0[0] * hr, t.y, t.z + c0[1] * hr];
        const p1Top = [t.x + c1[0] * hr, t.y, t.z + c1[1] * hr];
        const p0Bot = [p0Top[0], t.y - th, p0Top[2]];
        const p1Bot = [p1Top[0], t.y - th, p1Top[2]];
        // Top glazed ceramic triangle wedge
        mesh.pushTri(apex, p1Top, p0Top, t.color, 0.0);
        // Side bevel skirt
        mesh.pushQuad(p0Top, p1Top, p1Bot, p0Bot, sideCol, 0.0);
      }
    }

    // 3. Tumbling 3D Triangular Ceramic Fracture Shards!
    for (const s of sim.shards) {
      const r0 = rotateVec3(s.v0, s.rotX, s.rotY, s.rotZ);
      const r1 = rotateVec3(s.v1, s.rotX, s.rotY, s.rotZ);
      const r2 = rotateVec3(s.v2, s.rotX, s.rotY, s.rotZ);
      const nOff = rotateVec3([0, -s.thickness, 0], s.rotX, s.rotY, s.rotZ);

      const t0 = [s.x + r0[0], s.y + r0[1], s.z + r0[2]];
      const t1 = [s.x + r1[0], s.y + r1[1], s.z + r1[2]];
      const t2 = [s.x + r2[0], s.y + r2[1], s.z + r2[2]];
      const b0 = [t0[0] + nOff[0], t0[1] + nOff[1], t0[2] + nOff[2]];
      const b1 = [t1[0] + nOff[0], t1[1] + nOff[1], t1[2] + nOff[2]];
      const b2 = [t2[0] + nOff[0], t2[1] + nOff[1], t2[2] + nOff[2]];

      mesh.pushTri(t0, t2, t1, s.color, 1.0);
      mesh.pushTri(b0, b1, b2, [0.86, 0.58, 0.36], 1.0);
      mesh.pushQuad(t0, t1, b1, b0, [0.95, 0.52, 0.22], 1.0);
      mesh.pushQuad(t1, t2, b2, b1, [0.95, 0.52, 0.22], 1.0);
      mesh.pushQuad(t2, t0, b0, b2, [0.95, 0.52, 0.22], 1.0);
    }

    // 4. 4 Village Beacon Towers + Ignited Flame Cores
    for (const b of sim.beacons) {
      mesh.pushBox(b.x, 0.55, b.z, 0.92, 0.95, 0.92, [0.22, 0.32, 0.52], 0.0);
      const flameH = 0.35 + clamp(b.heat, 0.1, 1.2) * 0.95 + b.pulseFlash * 0.3;
      const flameCol = b.heat > 0.38 ? [1.0, 0.68, 0.20] : [0.35, 0.78, 1.0];
      mesh.pushBox(b.x, 1.65 + flameH * 0.4, b.z, 0.52, flameH * 0.6, 0.52, flameCol, 2.0);
    }

    // 5. Harvestable Kiln-Core Embers
    for (const em of sim.embers) {
      const bobY = em.y + Math.sin(em.bobPhase) * 0.22;
      mesh.pushBox(em.x, bobY, em.z, 0.30, 0.38, 0.30, [1.0, 0.74, 0.22], 2.0);
    }

    // 6. Frost Meteors streaking from the storm sky
    for (const m of sim.meteors) {
      mesh.pushBox(m.x, m.y, m.z, 0.42, 0.42, 0.42, [0.48, 0.92, 1.0], 2.0);
      if (lIdx + 14 <= lineBuf.length) {
        lineBuf[lIdx] = m.x; lineBuf[lIdx + 1] = m.y; lineBuf[lIdx + 2] = m.z;
        lineBuf[lIdx + 3] = 0.45; lineBuf[lIdx + 4] = 0.95; lineBuf[lIdx + 5] = 1.0; lineBuf[lIdx + 6] = 0.9;
        lineBuf[lIdx + 7] = m.tx; lineBuf[lIdx + 8] = m.ty; lineBuf[lIdx + 9] = m.tz;
        lineBuf[lIdx + 10] = 0.45; lineBuf[lIdx + 11] = 0.95; lineBuf[lIdx + 12] = 1.0; lineBuf[lIdx + 13] = 0.25;
        lIdx += 14;
      }
    }

    // 7. Ember Runner Player Character + Carried Orbiting Embers
    const rx = sim.runner.x, ry = sim.runner.y, rz = sim.runner.z;
    mesh.pushBox(rx, ry, rz, 0.46, 0.68, 0.46, [0.96, 0.88, 0.78], 0.0);
    mesh.pushBox(rx, ry + 0.82, rz, 0.34, 0.30, 0.34, [1.0, 0.66, 0.20], 2.0);
    for (let c = 0; c < sim.carriedEmbers; c++) {
      const ca = sim.elapsedSec * 3.8 + (c / Math.max(1, sim.carriedEmbers)) * Math.PI * 2;
      mesh.pushBox(rx + Math.cos(ca) * 0.95, ry + 0.55, rz + Math.sin(ca) * 0.95, 0.18, 0.18, 0.18, [1.0, 0.78, 0.25], 2.0);
    }

    // 8. Thermal Lance Beams & Blizzard Snow Particles
    for (const bm of sim.lanceBeams) {
      const a = clamp(bm.life / bm.maxLife, 0, 1);
      if (lIdx + 14 <= lineBuf.length) {
        lineBuf[lIdx] = bm.x0; lineBuf[lIdx + 1] = bm.y0; lineBuf[lIdx + 2] = bm.z0;
        lineBuf[lIdx + 3] = 1.0; lineBuf[lIdx + 4] = 0.78; lineBuf[lIdx + 5] = 0.26; lineBuf[lIdx + 6] = a;
        lineBuf[lIdx + 7] = bm.x1; lineBuf[lIdx + 8] = bm.y1; lineBuf[lIdx + 9] = bm.z1;
        lineBuf[lIdx + 10] = 0.42; lineBuf[lIdx + 11] = 0.96; lineBuf[lIdx + 12] = 1.0; lineBuf[lIdx + 13] = a;
        lIdx += 14;
      }
    }
    for (const fl of sim.snow) {
      if (pIdx + 7 > pointBuf.length) break;
      pointBuf[pIdx] = fl.x; pointBuf[pIdx + 1] = fl.y; pointBuf[pIdx + 2] = fl.z;
      pointBuf[pIdx + 3] = 0.80; pointBuf[pIdx + 4] = 0.92; pointBuf[pIdx + 5] = 1.0; pointBuf[pIdx + 6] = 0.62;
      pIdx += 7;
    }

    const dist = cell.camera.distance;
    const eye = [
      Math.cos(sim.camAz) * Math.cos(sim.camEl) * dist,
      Math.sin(sim.camEl) * dist,
      Math.sin(sim.camAz) * Math.cos(sim.camEl) * dist
    ];
    const proj = mat4Perspective(
      (cell.display.fovDeg * Math.PI) / 180,
      glCanvas.width / glCanvas.height,
      cell.display.nearClip,
      cell.display.farClip
    );
    const view = mat4LookAt(eye, [sim.runner.x * 0.25, 0.2, sim.runner.z * 0.25], [0, 1, 0]);
    const viewProj = mat4Mul(proj, view);

    const beaconUniform = new Float32Array(16);
    for (let i = 0; i < 4; i++) {
      const b = sim.beacons[i];
      beaconUniform[i * 4] = b.x;
      beaconUniform[i * 4 + 1] = 1.8;
      beaconUniform[i * 4 + 2] = b.z;
      beaconUniform[i * 4 + 3] = clamp(b.heat, 0, 1.3);
    }

    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(0.06, 0.11, 0.21, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    let draws = 0;
    gl.useProgram(ceramicProg);
    gl.uniformMatrix4fv(uCer.viewProj, false, viewProj);
    gl.uniform3fv(uCer.camPos, eye);
    gl.uniform3f(uCer.runnerPos, sim.runner.x, sim.runner.y + 0.8, sim.runner.z);
    gl.uniform4fv(uCer.beacons, beaconUniform);
    gl.uniform1f(uCer.baseRough, cell.ceramic.baseRoughness);
    gl.uniform1f(uCer.clearRough, cell.ceramic.clearcoatRoughness);
    gl.uniform1f(uCer.blizzard, sim.blizzardMeter);
    gl.uniform1f(uCer.time, sim.elapsedSec);

    gl.bindVertexArray(solidVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, solidVbo);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.buf.subarray(0, mesh.idx), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.idx / 10);
    draws++;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    gl.useProgram(fxProg);
    gl.uniformMatrix4fv(uFx.viewProj, false, viewProj);
    gl.bindVertexArray(fxVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);

    if (lIdx > 0) {
      gl.uniform1i(uFx.isPoint, 0);
      gl.uniform1f(uFx.pointSize, 1.0);
      gl.bufferData(gl.ARRAY_BUFFER, lineBuf.subarray(0, lIdx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINES, 0, lIdx / 7);
      draws++;
    }
    if (pIdx > 0) {
      gl.uniform1i(uFx.isPoint, 1);
      gl.uniform1f(uFx.pointSize, 11.0);
      gl.bufferData(gl.ARRAY_BUFFER, pointBuf.subarray(0, pIdx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.POINTS, 0, pIdx / 7);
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

  function drawKilnfallHud(ctx) {
    const W = stageCanvas.width;
    ctx.save();

    const topGrad = ctx.createLinearGradient(0, 0, 0, 88);
    topGrad.addColorStop(0, "rgba(7, 12, 24, 0.88)");
    topGrad.addColorStop(1, "rgba(7, 12, 24, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 88);

    ctx.fillStyle = "#ff9848";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION KILNFALL 3D // WEBGL2 GGX CLEARCOAT CERAMIC & HEX-TO-6-TRI FRACTURE", 18, 19);
    ctx.fillStyle = "#f5f8ff";
    ctx.font = "700 16.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("KILNFALL 3D: Glazed Ceramic Hex-to-Triangle Fracture", 18, 39);

    ctx.fillStyle = "#ffd699";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `CARRIED EMBERS: ${sim.carriedEmbers}/${cell.embers.maxCarried}  |  HEXES SHATTERED: ${sim.hexesFractured} (${sim.shardsSpawned} TRI SHARDS)`,
      18,
      58
    );

    // Top-center 4 Village Beacons & Blizzard Meter
    const mW = 374, mX = (W - mW) * 0.5, mY = 14;
    ctx.fillStyle = "rgba(10, 16, 30, 0.88)";
    ctx.strokeStyle = "rgba(255, 152, 72, 0.45)";
    ctx.beginPath();
    ctx.roundRect(mX, mY, mW, 54, 9);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 10px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#78e8ff";
    ctx.fillText(`BLIZZARD ${(sim.blizzardMeter * 100).toFixed(0)}%`, mX + 12, mY + 15);
    ctx.fillStyle = "#ffb858";
    ctx.textAlign = "right";
    ctx.fillText(`4 VILLAGE BEACONS (${sim.beaconsReignited} IGNITIONS)`, mX + mW - 12, mY + 15);
    ctx.textAlign = "left";

    // Blizzard progress bar
    ctx.fillStyle = "rgba(20, 32, 54, 0.95)";
    ctx.fillRect(mX + 12, mY + 20, mW - 24, 8);
    const bGrad = ctx.createLinearGradient(mX + 12, 0, mX + mW - 12, 0);
    bGrad.addColorStop(0, "#46dcff");
    bGrad.addColorStop(1, "#ff5c48");
    ctx.fillStyle = bGrad;
    ctx.fillRect(mX + 12, mY + 20, (mW - 24) * sim.blizzardMeter, 8);

    // 4 Beacon Heat Mini-Bars
    const labels = ["N-KILN", "E-KILN", "S-KILN", "W-KILN"];
    for (let i = 0; i < 4; i++) {
      const bx = mX + 12 + i * 90;
      const by = mY + 34;
      const hFrac = clamp(sim.beacons[i].heat, 0, 1);
      ctx.fillStyle = "rgba(24, 30, 48, 0.95)";
      ctx.fillRect(bx, by, 80, 12);
      ctx.fillStyle = hFrac > 0.38 ? "#ff9b3d" : "#4cd6ff";
      ctx.fillRect(bx + 1, by + 1, 78 * hFrac, 10);
      ctx.fillStyle = "#08101c";
      ctx.font = "700 8.5px Consolas, 'Courier New', monospace";
      ctx.fillText(`${labels[i]} ${(hFrac * 100).toFixed(0)}%`, bx + 5, by + 9.5);
    }

    // Top-right Scoreboard
    ctx.fillStyle = "rgba(10, 16, 30, 0.88)";
    ctx.strokeStyle = "rgba(88, 228, 255, 0.45)";
    ctx.beginPath();
    ctx.roundRect(W - 324, 14, 306, 54, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#4effb0";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 310, 31);
    ctx.fillStyle = "#ffb858";
    ctx.fillText(`EMBERS ${sim.embersHarvested}`, W - 242, 31);
    ctx.fillStyle = "#66eeff";
    ctx.textAlign = "right";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 28, 31);
    ctx.textAlign = "left";

    ctx.fillStyle = "#d2e6ff";
    ctx.font = "600 10px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `ACTIVE SHARDS ${sim.shards.length} | GGX CLEARCOAT | ${sim.autopilot ? "AI RUNNER" : "MANUAL"}`,
      W - 310,
      54
    );

    ctx.fillStyle = "#ffd9a0";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText(`STATUS: ${sim.status}`, 18, 77);

    ctx.restore();
  }

  function renderComposite(checkErr = false) {
    renderWebGLKilnfall(checkErr);
    stageCtx.drawImage(glCanvas, 0, 0, stageCanvas.width, stageCanvas.height);
    drawKilnfallHud(stageCtx);
  }

  function syncUi() {
    if (btnAuto) {
      btnAuto.classList.toggle("active", sim.autopilot);
      btnAuto.textContent = sim.autopilot ? "AI EMBER RUNNER: ON [P]" : "AI EMBER RUNNER [P]";
    }
    if (btnAudio) {
      btnAudio.textContent = audio.muted ? "MUTED [M]" : "CERAMIC CHIMES [M]";
    }
  }

  if (btnLance) btnLance.addEventListener("click", () => { audio.unlock(); fireThermalLance(); });
  if (btnBeacon) btnBeacon.addEventListener("click", () => { audio.unlock(); tryDepositBeaconEmbers(); });
  if (btnMeteor) btnMeteor.addEventListener("click", () => { audio.unlock(); spawnFrostMeteor(); });
  if (btnAuto) btnAuto.addEventListener("click", () => { audio.unlock(); sim.autopilot = !sim.autopilot; syncUi(); });
  if (btnAudio) btnAudio.addEventListener("click", () => { audio.unlock(); audio.muted = !audio.muted; syncUi(); });

  stageCanvas.addEventListener("pointerdown", () => {
    audio.unlock();
    fireThermalLance();
  });

  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    keys.add(e.code);
    if (e.code === "Space") fireThermalLance();
    else if (e.code === "KeyE") tryDepositBeaconEmbers();
    else if (e.code === "KeyF") spawnFrostMeteor();
    else if (e.code === "KeyP") { sim.autopilot = !sim.autopilot; syncUi(); }
    else if (e.code === "KeyM") { audio.muted = !audio.muted; syncUi(); }
    else if (e.code === "KeyR") resetSimulation(sim.seed);
    else if (["KeyW", "KeyA", "KeyS", "KeyD"].includes(e.code)) { sim.autopilot = false; syncUi(); }
  });
  window.addEventListener("keyup", (e) => keys.delete(e.code));

  function buildTeleionState() {
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      hexes_fractured: sim.hexesFractured,
      triangular_shards_spawned: sim.shardsSpawned,
      active_shards: sim.shards.length,
      carried_embers: sim.carriedEmbers,
      embers_harvested: sim.embersHarvested,
      beacons_reignited: sim.beaconsReignited,
      blizzard_meter: Number(sim.blizzardMeter.toFixed(3)),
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
      hexes_fractured: st.hexes_fractured,
      triangular_shards_spawned: st.triangular_shards_spawned,
      embers_harvested: st.embers_harvested,
      beacons_reignited: st.beacons_reignited,
      blizzard_meter: st.blizzard_meter,
      entities: sim.hexTiles.length + sim.shards.length + sim.embers.length + sim.beacons.length,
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

bootKilnfallCeramic3D().catch((err) => {
  console.error("[KILNFALL 3D] Boot failed:", err);
});
