/**
 * TIDAL SEAWALL 3D: Storm-Surge Floodgate & Hydro-Turbine Lab (tidal_seawall_hydraulic_sim_3d)
 * Pure 60fps WebGL2 (GLSL 300 es) coastal civil-engineering & storm-surge simulator:
 * - Multi-harmonic 3D Gerstner/trochoidal ocean storm waves surging against a Brutalist Concrete Seawall
 * - 4 controllable hydraulic sluice gates (G1..G4) + foaming 3D penstock discharge jets
 * - 4 spinning 3D Kaplan hydro-turbines generating Megawatts (MW) for the Harbor Grid skyline
 * - Real-time hydrostatic wall stress FEA heatmap overlay (MPa) + 3 emergency breakwater repair drones!
 * - WebAudio ocean storm swell & Kaplan turbine hum + smart AI Hydraulic Engineer autopilot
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

class SeawallHydraulicAudio {
  constructor(cfg) {
    this.cfg = cfg;
    this.events = [];
    this.lastByType = new Map();
    this.ctx = null;
    this.turbineOsc = null;
    this.turbineGain = null;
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
      this.turbineOsc = this.ctx.createOscillator();
      this.turbineOsc.type = "sawtooth";
      this.turbineOsc.frequency.value = this.cfg.turbineBaseHz;
      const flt = this.ctx.createBiquadFilter();
      flt.type = "lowpass";
      flt.frequency.value = 340;
      this.turbineGain = this.ctx.createGain();
      this.turbineGain.gain.value = 0.0;
      this.turbineOsc.connect(flt);
      flt.connect(this.turbineGain);
      this.turbineGain.connect(this.ctx.destination);
      this.turbineOsc.start();
    } catch {
      this.ctx = null;
    }
  }
  updateTurbineHum(totalMw) {
    if (!this.ctx || !this.turbineOsc || !this.turbineGain || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const hz = clamp(this.cfg.turbineBaseHz * (0.65 + totalMw / 210), 65, 290);
    this.turbineOsc.frequency.setTargetAtTime(hz, now, 0.1);
    const g = this.muted ? 0 : 0.024 * clamp(totalMw / 180, 0.2, 1.2);
    this.turbineGain.gain.setTargetAtTime(g, now, 0.12);
  }
  emit(type, intensity, elapsedSec) {
    const t = Number((elapsedSec || 0).toFixed(4));
    const norm = clamp(intensity !== undefined ? intensity : 0.88, 0.1, 1.3);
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
      if (type === "boss_slam" || type === "shockwave") {
        // Ocean wave slam against concrete seawall
        osc.type = "sine";
        osc.frequency.setValueAtTime(118, now);
        osc.frequency.exponentialRampToValueAtTime(34, now + 0.42);
      } else if (type === "wave_clear" || type === "gate") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.24);
      } else {
        osc.type = "sine";
        osc.frequency.setValueAtTime(320, now);
        osc.frequency.exponentialRampToValueAtTime(640, now + 0.18);
      }
      g.gain.setValueAtTime(this.cfg.masterGain * norm * 0.65, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.36);
    } catch {
      // Headless safe
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

const SEAWALL_VS = `#version 300 es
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

const SEAWALL_FS = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_normal;
in vec3 v_color;
in float v_matId;

uniform vec3 u_camPos;
uniform float u_bayStress[4];
uniform float u_bayX[4];
uniform float u_showHeatmap;
uniform float u_harborPowered;
uniform float u_time;

out vec4 fragColor;

vec3 feaStressPalette(float s) {
  float t = clamp(s, 0.0, 1.0);
  vec3 c0 = vec3(0.14, 0.44, 0.88);
  vec3 c1 = vec3(0.12, 0.88, 0.72);
  vec3 c2 = vec3(1.00, 0.76, 0.16);
  vec3 c3 = vec3(0.98, 0.20, 0.16);
  if (t < 0.35) return mix(c0, c1, t / 0.35);
  if (t < 0.70) return mix(c1, c2, (t - 0.35) / 0.35);
  return mix(c2, c3, (t - 0.70) / 0.30);
}

void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);
  vec3 Lsun = normalize(vec3(-0.42, 0.76, -0.50));
  vec3 Lfill = normalize(vec3(0.55, 0.45, 0.70));

  float ndl = max(dot(N, Lsun), 0.0) * 0.78 + max(dot(N, Lfill), 0.0) * 0.34;
  vec3 H = normalize(Lsun + V);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);

  vec3 lit = v_color * (0.38 + 0.74 * ndl);

  if (v_matId < 0.5) {
    // 0: Brutalist Reinforced Concrete Seawall & Buttresses + Hydrostatic Stress FEA Heatmap!
    float boardSeam = smoothstep(0.03, 0.005, abs(fract(v_worldPos.y * 0.85) - 0.5));
    lit *= (1.0 - boardSeam * 0.14);

    if (u_showHeatmap > 0.5) {
      // Hydrostatic pressure peaks near lower seaward face (z <= 0.4, low y) and around active bays
      float depthFactor = clamp(1.18 - (v_worldPos.y + 1.0) / 6.2, 0.18, 1.15);
      float faceFactor = v_worldPos.z < 0.6 ? 1.0 : 0.52;
      float bayPeak = 0.0;
      float wSum = 0.001;
      for (int i = 0; i < 4; i++) {
        float dx = v_worldPos.x - u_bayX[i];
        float w = exp(-dx * dx * 0.12);
        bayPeak += u_bayStress[i] * w;
        wSum += w;
      }
      float localStress = clamp((bayPeak / wSum) * depthFactor * faceFactor, 0.0, 1.0);
      vec3 heat = feaStressPalette(localStress);
      lit = mix(lit, heat * (0.58 + 0.52 * ndl), 0.62);
    }
  } else if (v_matId < 1.5) {
    // 1: 3D Multi-Harmonic Storm Ocean & Harbor Water with Crest Foam & Fresnel Sky Glint
    float spec = pow(max(dot(N, H), 0.0), 72.0);
    float foam = smoothstep(2.15, 3.35, v_worldPos.y) + smoothstep(0.32, 0.75, 1.0 - N.y) * 0.55;
    vec3 skyRefl = vec3(0.45, 0.82, 0.98);
    lit = mix(lit, skyRefl, fresnel * 0.55) + vec3(0.96, 0.99, 1.0) * (spec * 0.85 + clamp(foam, 0.0, 1.0) * 0.62);
  } else if (v_matId < 2.5) {
    // 2: Brushed Bronze/Steel Kaplan Hydro-Turbine Runners & Hydraulic Sluice Gates
    float spec = pow(max(dot(N, H), 0.0), 54.0);
    lit += vec3(1.0, 0.92, 0.75) * spec * 0.82 + vec3(0.35, 0.92, 1.0) * fresnel * 0.30;
  } else {
    // 3: Emissive Harbor Grid Windows, Drone Beacons & Penstock Foam
    float pulse = 0.86 + 0.14 * sin(u_time * 5.0 + v_worldPos.x);
    lit = v_color * (0.85 + 0.45 * u_harborPowered * pulse);
  }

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
  gl_PointSize = u_pointSize / max(1.0, gl_Position.w * 0.15);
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
    float g = exp(-r2 * 2.1);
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

async function bootTidalSeawall3D() {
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
  if (!gl) throw new Error("WebGL2 required for TIDAL SEAWALL 3D");

  const seawallProg = compileProgram(gl, SEAWALL_VS, SEAWALL_FS);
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

  const uWall = {
    viewProj: gl.getUniformLocation(seawallProg, "u_viewProj"),
    camPos: gl.getUniformLocation(seawallProg, "u_camPos"),
    bayStress: gl.getUniformLocation(seawallProg, "u_bayStress[0]"),
    bayX: gl.getUniformLocation(seawallProg, "u_bayX[0]"),
    showHeatmap: gl.getUniformLocation(seawallProg, "u_showHeatmap"),
    harborPowered: gl.getUniformLocation(seawallProg, "u_harborPowered"),
    time: gl.getUniformLocation(seawallProg, "u_time")
  };
  const uFx = {
    viewProj: gl.getUniformLocation(fxProg, "u_viewProj"),
    pointSize: gl.getUniformLocation(fxProg, "u_pointSize"),
    isPoint: gl.getUniformLocation(fxProg, "u_isPoint")
  };

  const mesh = new MeshBatch(520000);
  const lineBuf = new Float32Array(32000);
  const pointBuf = new Float32Array(42000);

  const params = new URLSearchParams(window.location.search);
  const initialAutopilot = params.get("autopilot") === "1" || params.get("ai") === "1";
  const initialSeed = Number(params.get("seed")) || cell.timing.defaultSeed;
  const rng = new SeededRng(initialSeed);
  const audio = new SeawallHydraulicAudio(cell.audio);

  const slGates = document.getElementById("sl-gates");
  const slSurge = document.getElementById("sl-surge");
  const btnGates = [
    document.getElementById("btn-g1"),
    document.getElementById("btn-g2"),
    document.getElementById("btn-g3"),
    document.getElementById("btn-g4")
  ];
  const btnHeat = document.getElementById("btn-heat");
  const btnDrones = document.getElementById("btn-drones");
  const btnAuto = document.getElementById("btn-auto");
  const btnAudio = document.getElementById("btn-audio");

  const bayCentersX = [-7.2, -2.4, 2.4, 7.2];

  const sim = {
    seed: initialSeed,
    autopilot: initialAutopilot,
    frame: 0,
    elapsedSec: 0,
    fps: 60,
    score: 0,
    webglErrors: 0,
    drawCalls: 0,
    showHeatmap: true,
    stormSurgeScale: cell.ocean.stormAmpScale,
    gateTargets: [0.58, 0.56, 0.56, 0.58],
    gateOpen: [0.58, 0.56, 0.56, 0.58],
    turbineAngles: [0, 0.8, 1.6, 2.4],
    turbineMw: [40, 40, 40, 40],
    totalMw: 160,
    harborReservePct: 86,
    bayWaveCrestM: [2.0, 2.0, 2.0, 2.0],
    bayStressMpa: [14.0, 14.0, 14.0, 14.0],
    peakStressMpa: 15.0,
    wallIntegrityPct: cell.fea.initialIntegrityPct,
    harborLevelM: 0.85,
    rogueSurgesWeathered: 0,
    rogueCooldown: 0,
    droneOverdriveTimer: 0,
    camAz: cell.camera.defaultAzimuth,
    camEl: cell.camera.defaultElevation,
    status: "HARBOR GRID 100% POWERED // KAPLAN TURBINES SYNCHRONIZED",
    drones: [],
    spray: []
  };

  /**
   * 4-Harmonic Directional Coastal Storm-Surge Wave Elevation at (x, z <= 0, t)
   */
  function sampleStormWaveY(x, z, t) {
    const amp = sim.stormSurgeScale;
    const rogueEnv = Math.pow(0.5 + 0.5 * Math.sin((t * Math.PI * 2) / cell.ocean.roguePeriodSec), 4.0);
    const rogueCrest = rogueEnv * 1.45 * Math.exp(-Math.pow((z + 3.5 + Math.sin(t * 1.1) * 3.0) * 0.28, 2));

    const w1 = Math.sin(z * 0.48 + t * 2.55 + x * 0.08) * 0.78;
    const w2 = Math.sin(z * 0.82 + t * 3.40 - x * 0.19) * 0.42;
    const w3 = Math.cos(x * 0.36 - z * 0.55 - t * 2.15) * 0.28;
    const w4 = Math.sin(z * 1.45 + x * 0.62 + t * 4.80) * 0.16;

    // Standing reflection amplification right against the concrete seawall face (z -> 0)
    const wallClapotis = 1.0 + 0.34 * Math.exp(z * 0.32);
    return cell.ocean.baseSeaLevel + (w1 + w2 + w3 + w4 + rogueCrest) * amp * wallClapotis;
  }

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || sim.seed || cell.timing.defaultSeed;
    rng.reset(sim.seed);
    audio.reset();
    sim.frame = 0;
    sim.elapsedSec = 0;
    sim.score = 0;
    sim.showHeatmap = true;
    sim.stormSurgeScale = cell.ocean.stormAmpScale;
    const g0 = cell.hydraulics.defaultGateOpen;
    sim.gateTargets = [g0, g0, g0, g0];
    sim.gateOpen = [g0, g0, g0, g0];
    sim.turbineAngles = [0, 0.8, 1.6, 2.4];
    sim.turbineMw = [40, 40, 40, 40];
    sim.totalMw = 160;
    sim.harborReservePct = 88;
    sim.wallIntegrityPct = cell.fea.initialIntegrityPct;
    sim.harborLevelM = 0.88;
    sim.rogueSurgesWeathered = 0;
    sim.rogueCooldown = 0;
    sim.droneOverdriveTimer = 0;
    sim.camAz = cell.camera.defaultAzimuth;
    sim.camEl = cell.camera.defaultElevation;
    sim.status = "HARBOR GRID 100% POWERED // KAPLAN TURBINES SYNCHRONIZED";

    sim.drones = [];
    for (let i = 0; i < cell.fea.repairDroneCount; i++) {
      sim.drones.push({
        id: i,
        x: bayCentersX[i % 4],
        y: 6.8 + (i % 2) * 0.6,
        z: -0.4,
        targetBay: i % 4,
        rotorPhase: i * 1.3
      });
    }

    sim.spray = [];
    for (let i = 0; i < cell.ocean.sprayParticleCount; i++) {
      const bay = bayCentersX[i % 4];
      sim.spray.push({
        x: bay + rng.range(-1.2, 1.2),
        y: rng.range(0.4, 3.2),
        z: rng.range(0.8, 7.5),
        vx: rng.range(-0.8, 0.8),
        vy: rng.range(0.8, 3.5),
        vz: rng.range(3.5, 9.5),
        seaward: i % 3 === 0
      });
    }
    syncUi();
  }

  function triggerDroneOverdrive() {
    sim.droneOverdriveTimer = cell.fea.overdriveDurationSec;
    sim.wallIntegrityPct = clamp(sim.wallIntegrityPct + 4.5, 0, 100);
    audio.emit("boost", 0.95, sim.elapsedSec);
    sim.status = "BREAKWATER REPAIR DRONES OVERDRIVE // POLYMER GROUT SEALING!";
    syncUi();
  }

  function stepHydraulicEngineerAI(dt) {
    // Modulate all 4 sluice gates dynamically based on incoming wave crest per bay,
    // balancing Harbor Grid MW target (156 MW) while relieving rogue-wave hydrostatic MPa
    // and preventing harbor basin overtopping!
    const demandPerBay = cell.hydraulics.harborDemandMw / 4;
    for (let i = 0; i < 4; i++) {
      const head = Math.max(0.4, sim.bayWaveCrestM[i] - sim.harborLevelM * 0.45);
      // Ideal gate opening to hit Harbor Grid MW while venting peak hydrostatic head
      let idealOpen = clamp((demandPerBay / cell.hydraulics.turbineMaxMwEach) / clamp(head * 0.48, 0.45, 1.45), 0.24, 0.92);
      if (sim.bayStressMpa[i] > cell.fea.allowableStressMpa * 0.72 && sim.harborLevelM < cell.hydraulics.harborSafeLevelM * 0.88) {
        idealOpen = clamp(idealOpen + 0.22, 0.30, 0.95);
      } else if (sim.harborLevelM > cell.hydraulics.harborSafeLevelM * 0.85) {
        idealOpen = clamp(idealOpen - 0.20, 0.18, 0.75);
      }
      sim.gateTargets[i] = idealOpen;
    }

    if ((sim.peakStressMpa > cell.fea.allowableStressMpa * 0.76 || sim.wallIntegrityPct < 93) && sim.droneOverdriveTimer <= 0) {
      triggerDroneOverdrive();
    }

    // Gentle cinematic camera orbit across seawall, ocean waves, and cutaway Kaplan turbines
    sim.camAz = cell.camera.defaultAzimuth + Math.sin(sim.elapsedSec * 0.24) * 0.52;
    sim.camEl = cell.camera.defaultElevation + Math.cos(sim.elapsedSec * 0.19) * 0.10;
    syncUi();
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    sim.droneOverdriveTimer = Math.max(0, sim.droneOverdriveTimer - dt);
    sim.rogueCooldown = Math.max(0, sim.rogueCooldown - dt);

    if (sim.autopilot) {
      stepHydraulicEngineerAI(dt);
    }

    let totalMw = 0;
    let totalDischarge = 0;
    let maxStress = 0;
    let highestStressBay = 0;

    for (let i = 0; i < 4; i++) {
      // Smooth hydraulic cylinder gate actuation
      const diff = sim.gateTargets[i] - sim.gateOpen[i];
      const maxDelta = cell.hydraulics.gateActuateSpeed * dt;
      sim.gateOpen[i] += clamp(diff, -maxDelta, maxDelta);

      const waveY = sampleStormWaveY(bayCentersX[i], -1.1, sim.elapsedSec);
      sim.bayWaveCrestM[i] = waveY;

      // Hydraulic head DeltaH (m) & Sluice Penstock Discharge
      const headM = Math.max(0.35, waveY + 1.4 - sim.harborLevelM * 0.4);
      const dischargeFrac = sim.gateOpen[i] * Math.sqrt(headM * 0.42);
      totalDischarge += dischargeFrac;

      // Kaplan Hydro-Turbine Runner Spin & Megawatt Output (P = eta * rho * g * Q * H)
      const mw = clamp(dischargeFrac * headM * 21.5, 0, cell.hydraulics.turbineMaxMwEach * 1.08);
      sim.turbineMw[i] = mw;
      totalMw += mw;
      sim.turbineAngles[i] += dt * (2.2 + mw * 0.22);

      // Hydrostatic Head + Dynamic Wave-Slam Stress (MPa) relieved partially by sluice flow
      const relief = 1.0 - sim.gateOpen[i] * 0.34;
      const slamMpa = (6.8 + Math.pow(Math.max(0, waveY), 1.65) * 4.4) * relief;
      sim.bayStressMpa[i] = slamMpa;
      if (slamMpa > maxStress) {
        maxStress = slamMpa;
        highestStressBay = i;
      }
    }

    sim.totalMw = totalMw;
    sim.peakStressMpa = maxStress;

    // Rogue storm wave slam event detection
    if (maxStress > cell.fea.allowableStressMpa * 0.74 && sim.rogueCooldown <= 0) {
      sim.rogueCooldown = 2.6;
      sim.rogueSurgesWeathered++;
      sim.score += 650;
      audio.emit("boss_slam", 1.05, sim.elapsedSec);
    }

    // Protected Harbor Tailrace Water Level balance (inflow from 4 sluices minus tidal canal drainage)
    const harborInflow = totalDischarge * 0.36;
    const harborDrain = (sim.harborLevelM - 0.55) * 0.92;
    sim.harborLevelM = clamp(sim.harborLevelM + (harborInflow - harborDrain) * dt, 0.48, 2.55);

    // Seawall structural integrity & autonomous breakwater repair drones
    const overload = Math.max(0, maxStress - cell.fea.allowableStressMpa * 0.88);
    const repairBoost = sim.droneOverdriveTimer > 0 ? 2.2 : 1.0;
    sim.wallIntegrityPct = clamp(
      sim.wallIntegrityPct - overload * 0.32 * dt + cell.fea.droneRepairPerSec * 0.35 * repairBoost * dt,
      25,
      100
    );

    for (let d = 0; d < sim.drones.length; d++) {
      const dr = sim.drones[d];
      dr.targetBay = (d === 0) ? highestStressBay : ((highestStressBay + d) % 4);
      const tx = bayCentersX[dr.targetBay] + Math.sin(sim.elapsedSec * 1.8 + d * 2.1) * 1.2;
      const ty = 6.2 + Math.cos(sim.elapsedSec * 2.4 + d) * 0.45;
      const tz = -0.6 + Math.sin(sim.elapsedSec * 1.5 + d) * 0.8;
      dr.x = lerp(dr.x, tx, dt * 2.8);
      dr.y = lerp(dr.y, ty, dt * 2.8);
      dr.z = lerp(dr.z, tz, dt * 2.8);
      dr.rotorPhase += dt * 24;
    }

    // Harbor Grid Power Reserve
    const powerRatio = sim.totalMw / cell.hydraulics.harborDemandMw;
    if (powerRatio >= 0.92 && sim.harborLevelM <= cell.hydraulics.harborSafeLevelM) {
      sim.harborReservePct = clamp(sim.harborReservePct + dt * 3.2, 0, 100);
      sim.score += dt * (210 + sim.totalMw * 0.6);
      sim.status = `HARBOR GRID ${Math.round(sim.totalMw)} MW (${Math.round(powerRatio * 100)}%) // SEAWALL STABLE`;
      if ((sim.frame % 150) === 60) {
        sim.score += cell.fea.gridStableBonusScore * 0.25;
        audio.emit("gate", 0.86, sim.elapsedSec);
      }
    } else if (sim.harborLevelM > cell.hydraulics.harborSafeLevelM) {
      sim.status = "HARBOR TAILRACE HIGH WATER // THROTTLE SLUICE GATES!";
      sim.score += dt * 65;
    } else {
      sim.harborReservePct = clamp(sim.harborReservePct - dt * 2.5, 15, 100);
      sim.status = `HARBOR GRID MW DEFICIT (${Math.round(sim.totalMw)}/${cell.hydraulics.harborDemandMw} MW) // OPEN SLUICES!`;
      sim.score += dt * 80;
    }

    // Step hydraulic tailrace jet spray & seaward wave crest spray particles
    for (let i = 0; i < sim.spray.length; i++) {
      const sp = sim.spray[i];
      const bayIdx = i % 4;
      if (sp.seaward) {
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vy -= 9.8 * dt;
        sp.z += sp.vz * 0.25 * dt;
        if (sp.y < 0.8 || sp.z > 0.5) {
          sp.x = bayCentersX[bayIdx] + rng.range(-2.2, 2.2);
          sp.y = Math.max(1.2, sim.bayWaveCrestM[bayIdx]);
          sp.z = rng.range(-2.4, -0.8);
          sp.vy = rng.range(2.2, 5.8) * sim.stormSurgeScale;
        }
      } else {
        const gOpen = sim.gateOpen[bayIdx];
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vy -= 8.5 * dt;
        sp.z += sp.vz * (0.45 + gOpen) * dt;
        if (sp.y < sim.harborLevelM - 0.3 || sp.z > 9.2) {
          sp.x = bayCentersX[bayIdx] + rng.range(-0.9, 0.9);
          sp.y = 0.65 + gOpen * 1.1;
          sp.z = 1.4;
          sp.vy = rng.range(0.6, 2.4) * gOpen;
          sp.vz = rng.range(4.5, 10.5);
        }
      }
    }

    audio.updateTurbineHum(sim.totalMw);
  }

  function renderWebGLSeawall(checkErr = false) {
    mesh.reset();
    let lIdx = 0;
    let pIdx = 0;

    const seaW = cell.ocean.seaWidth;
    const seaD = cell.ocean.seaDepth;
    const cols = cell.ocean.gridCols;
    const rows = cell.ocean.gridRows;

    // 1. Multi-Harmonic 3D Storm Ocean Mesh (Z from -seaD to -0.8)
    const oceanCol = [0.09, 0.40, 0.66];
    for (let r = 0; r < rows; r++) {
      const z0 = lerp(-seaD, -0.85, r / rows);
      const z1 = lerp(-seaD, -0.85, (r + 1) / rows);
      for (let c = 0; c < cols; c++) {
        const x0 = lerp(-seaW * 0.5, seaW * 0.5, c / cols);
        const x1 = lerp(-seaW * 0.5, seaW * 0.5, (c + 1) / cols);
        const y00 = sampleStormWaveY(x0, z0, sim.elapsedSec);
        const y10 = sampleStormWaveY(x1, z0, sim.elapsedSec);
        const y11 = sampleStormWaveY(x1, z1, sim.elapsedSec);
        const y01 = sampleStormWaveY(x0, z1, sim.elapsedSec);
        mesh.pushQuad([x0, y00, z0], [x0, y01, z1], [x1, y11, z1], [x1, y10, z0], oceanCol, 1.0);
      }
    }

    // 2. Calm Protected Harbor Tailrace Basin (Z from +0.85 to +13.5) with 4 Foaming Tailrace Channels
    const harbCols = 24;
    const harbRows = 10;
    const harbCol = [0.10, 0.48, 0.64];
    for (let r = 0; r < harbRows; r++) {
      const z0 = lerp(0.85, 13.5, r / harbRows);
      const z1 = lerp(0.85, 13.5, (r + 1) / harbRows);
      for (let c = 0; c < harbCols; c++) {
        const x0 = lerp(-seaW * 0.5, seaW * 0.5, c / harbCols);
        const x1 = lerp(-seaW * 0.5, seaW * 0.5, (c + 1) / harbCols);
        const rip0 = sim.harborLevelM + Math.sin(z0 * 1.4 - sim.elapsedSec * 5.0 + x0 * 0.5) * 0.12;
        const rip1 = sim.harborLevelM + Math.sin(z1 * 1.4 - sim.elapsedSec * 5.0 + x1 * 0.5) * 0.12;
        mesh.pushQuad([x0, rip0, z0], [x0, rip1, z1], [x1, rip1, z1], [x1, rip0, z0], harbCol, 1.0);
      }
    }

    // 3. Brutalist Concrete Seawall Dam, 5 Massive Buttress Piers, Crown Catwalk & 4 Sluice Penstock Bays!
    const concCol = [0.54, 0.58, 0.64];
    const pierX = [-12.0, -9.6, -4.8, 0.0, 4.8, 9.6, 12.0];
    for (const px of pierX) {
      mesh.pushBox(px, 2.3, 0.0, 0.95, 3.3, 1.65, concCol, 0.0);
      // Sloped seaward wave-deflector buttress nose
      mesh.pushBox(px, 0.9, -1.55, 0.72, 1.9, 0.65, concCol, 0.0);
    }
    // Upper Seawall Crown Deck Roadway spanning entire 26m crest
    mesh.pushBox(0, 5.05, 0.0, seaW * 0.5, 0.55, 1.45, concCol, 0.0);
    // Submerged Seawall Sill Foundation
    mesh.pushBox(0, -0.45, 0.0, seaW * 0.5, 0.65, 2.1, concCol, 0.0);

    // 4. 4 Controllable Steel Hydraulic Sluice Gates (G1..G4) + 4 Spinning 3D Kaplan Hydro-Turbines!
    for (let i = 0; i < 4; i++) {
      const bx = bayCentersX[i];
      const open = sim.gateOpen[i];
      // Vertical Steel Sluice Gate Leaf (lifts upward as open -> 1.0)
      const gateCenterY = 1.65 + open * 2.35;
      mesh.pushBox(bx, gateCenterY, -0.55, 1.38, 1.55, 0.24, [0.76, 0.62, 0.32], 2.0);

      // Foaming 3D Hydraulic Discharge Plume streaming through open sluice bay
      if (open > 0.08) {
        const plumeH = 0.25 + open * 0.95;
        mesh.pushBox(bx, sim.harborLevelM + plumeH * 0.35, 2.3, 1.15, plumeH * 0.45, 1.85, [0.58, 0.94, 1.0], 3.0);
      }

      // Cutaway Turbine Scroll Chamber + Spinning 5-Blade 3D Kaplan Runner!
      const tz = 1.65;
      const ty = 1.55;
      // Cutaway housing cradle
      mesh.pushBox(bx, 0.35, tz, 1.32, 0.28, 1.05, [0.34, 0.40, 0.50], 0.0);
      // Central bronze Kaplan turbine hub & vertical generator shaft
      mesh.pushBox(bx, ty + 1.45, tz, 0.22, 1.55, 0.22, [0.68, 0.78, 0.88], 2.0);
      mesh.pushBox(bx, ty, tz, 0.42, 0.42, 0.42, [0.92, 0.72, 0.34], 2.0);
      // Top generator stator drum on crown deck with live MW glow ring
      mesh.pushBox(bx, 5.85, tz * 0.4, 0.68, 0.36, 0.68, [0.24, 0.78, 0.88], 2.0);

      // 5 Spinning Pitched Kaplan Runner Blades
      const blades = 5;
      for (let b = 0; b < blades; b++) {
        const ang = sim.turbineAngles[i] + (b / blades) * Math.PI * 2;
        const rIn = 0.38, rOut = 1.18;
        const aL = ang - 0.28, aR = ang + 0.28;
        const p0 = [bx + Math.cos(aL) * rIn, ty + 0.14, tz + Math.sin(aL) * rIn];
        const p1 = [bx + Math.cos(aL) * rOut, ty + 0.22, tz + Math.sin(aL) * rOut];
        const p2 = [bx + Math.cos(aR) * rOut, ty - 0.18, tz + Math.sin(aR) * rOut];
        const p3 = [bx + Math.cos(aR) * rIn, ty - 0.10, tz + Math.sin(aR) * rIn];
        mesh.pushQuad(p0, p1, p2, p3, [0.95, 0.76, 0.36], 2.0);
      }
    }

    // 5. Harbor Shore Quay & Harbor Grid Skyline Towers (Z = +14.2)
    mesh.pushBox(0, 1.1, 14.8, seaW * 0.52, 1.5, 1.6, [0.34, 0.39, 0.48], 0.0);
    const poweredFrac = clamp(sim.totalMw / cell.hydraulics.harborDemandMw, 0.2, 1.2);
    const towers = [
      { x: -7.6, h: 3.4, w: 1.8 },
      { x: -2.6, h: 4.8, w: 2.1 }, // Main Harbor Control Tower
      { x: 2.8, h: 4.2, w: 1.9 },
      { x: 7.8, h: 3.1, w: 1.7 }
    ];
    for (const tw of towers) {
      mesh.pushBox(tw.x, 2.5 + tw.h * 0.5, 15.1, tw.w * 0.5, tw.h * 0.5, 0.95, [0.22, 0.28, 0.40], 0.0);
      // Glowing Harbor Grid Power Window Strips
      const winCol = poweredFrac >= 0.9 ? [0.34, 0.98, 0.74] : [1.0, 0.68, 0.24];
      mesh.pushBox(tw.x, 2.5 + tw.h * 0.55, 14.12, tw.w * 0.38, tw.h * 0.36, 0.06, winCol, 3.0);
    }

    // 6. 3 Autonomous Breakwater Repair Drones + Polymer-Grout Laser Repair Beams!
    for (const dr of sim.drones) {
      mesh.pushBox(dr.x, dr.y, dr.z, 0.42, 0.16, 0.42, [0.95, 0.80, 0.32], 2.0);
      mesh.pushBox(dr.x, dr.y - 0.16, dr.z, 0.20, 0.14, 0.20, [0.36, 0.96, 1.0], 3.0);

      // Repair beam onto target seawall pier
      const tx = bayCentersX[dr.targetBay];
      if (lIdx + 14 <= lineBuf.length) {
        const boost = sim.droneOverdriveTimer > 0 ? 1.0 : 0.65;
        lineBuf[lIdx] = dr.x; lineBuf[lIdx + 1] = dr.y - 0.18; lineBuf[lIdx + 2] = dr.z;
        lineBuf[lIdx + 3] = 0.32; lineBuf[lIdx + 4] = 0.98; lineBuf[lIdx + 5] = 0.88; lineBuf[lIdx + 6] = boost;
        lineBuf[lIdx + 7] = tx; lineBuf[lIdx + 8] = 3.2; lineBuf[lIdx + 9] = -0.3;
        lineBuf[lIdx + 10] = 1.0; lineBuf[lIdx + 11] = 0.84; lineBuf[lIdx + 12] = 0.36; lineBuf[lIdx + 13] = boost;
        lIdx += 14;
      }
    }

    // 7. Ocean Wave Crest Spray & Sluice Tailrace Mist Particles
    for (const sp of sim.spray) {
      if (pIdx + 7 > pointBuf.length) break;
      pointBuf[pIdx] = sp.x; pointBuf[pIdx + 1] = sp.y; pointBuf[pIdx + 2] = sp.z;
      pointBuf[pIdx + 3] = 0.78; pointBuf[pIdx + 4] = 0.96; pointBuf[pIdx + 5] = 1.0; pointBuf[pIdx + 6] = 0.65;
      pIdx += 7;
    }

    const rCam = cell.camera.radius;
    const eye = [
      Math.sin(sim.camAz) * Math.cos(sim.camEl) * rCam,
      Math.sin(sim.camEl) * rCam + 2.2,
      Math.cos(sim.camAz) * Math.cos(sim.camEl) * rCam
    ];
    const proj = mat4Perspective(
      (cell.display.fovDeg * Math.PI) / 180,
      glCanvas.width / glCanvas.height,
      cell.display.nearClip,
      cell.display.farClip
    );
    const view = mat4LookAt(eye, [0, 2.1, 1.2], [0, 1, 0]);
    const viewProj = mat4Mul(proj, view);

    const stressNorm = new Float32Array(4);
    for (let i = 0; i < 4; i++) {
      stressNorm[i] = clamp(sim.bayStressMpa[i] / cell.fea.allowableStressMpa, 0, 1.15);
    }

    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(0.06, 0.12, 0.22, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    let draws = 0;
    gl.useProgram(seawallProg);
    gl.uniformMatrix4fv(uWall.viewProj, false, viewProj);
    gl.uniform3fv(uWall.camPos, eye);
    gl.uniform1fv(uWall.bayStress, stressNorm);
    gl.uniform1fv(uWall.bayX, new Float32Array(bayCentersX));
    gl.uniform1f(uWall.showHeatmap, sim.showHeatmap ? 1.0 : 0.0);
    gl.uniform1f(uWall.harborPowered, poweredFrac);
    gl.uniform1f(uWall.time, sim.elapsedSec);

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
      gl.uniform1f(uFx.pointSize, 12.0);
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

  function drawSeawallHud(ctx) {
    const W = stageCanvas.width;
    ctx.save();

    const topGrad = ctx.createLinearGradient(0, 0, 0, 90);
    topGrad.addColorStop(0, "rgba(6, 12, 24, 0.88)");
    topGrad.addColorStop(1, "rgba(6, 12, 24, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 90);

    ctx.fillStyle = "#46e6ff";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION TIDAL SEAWALL 3D // MULTI-HARMONIC STORM SURGE & KAPLAN HYDRO-TURBINE FEA", 18, 19);
    ctx.fillStyle = "#f4f8ff";
    ctx.font = "700 16.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("TIDAL SEAWALL 3D: Floodgate & Hydro-Turbine Lab", 18, 39);

    ctx.fillStyle = "#9ef5ff";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `PEAK WALL STRESS: ${sim.peakStressMpa.toFixed(1)}/${cell.fea.allowableStressMpa} MPa  |  HARBOR LEVEL: ${sim.harborLevelM.toFixed(2)}m  |  INTEGRITY: ${sim.wallIntegrityPct.toFixed(1)}%`,
      18,
      58
    );

    // Top-center Harbor Grid MW & 4 Sluice/Turbine Bays Readout
    const mW = 384, mX = (W - mW) * 0.5, mY = 14;
    ctx.fillStyle = "rgba(8, 16, 30, 0.88)";
    ctx.strokeStyle = "rgba(70, 230, 255, 0.46)";
    ctx.beginPath();
    ctx.roundRect(mX, mY, mW, 54, 9);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 10px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#44f2a8";
    ctx.fillText(`HARBOR GRID: ${Math.round(sim.totalMw)} MW (TARGET ${cell.hydraulics.harborDemandMw} MW)`, mX + 12, mY + 15);
    ctx.fillStyle = "#ffd166";
    ctx.textAlign = "right";
    ctx.fillText(`RESERVE ${Math.round(sim.harborReservePct)}%`, mX + mW - 12, mY + 15);
    ctx.textAlign = "left";

    for (let i = 0; i < 4; i++) {
      const bx = mX + 12 + i * 92;
      const by = mY + 23;
      const openPct = Math.round(sim.gateOpen[i] * 100);
      const mw = Math.round(sim.turbineMw[i]);
      ctx.fillStyle = "rgba(18, 30, 52, 0.95)";
      ctx.fillRect(bx, by, 84, 24);
      ctx.fillStyle = "rgba(70, 230, 255, 0.32)";
      ctx.fillRect(bx + 1, by + 1, 82 * clamp(sim.gateOpen[i], 0, 1), 22);
      ctx.fillStyle = "#eef8ff";
      ctx.font = "700 9px Consolas, 'Courier New', monospace";
      ctx.fillText(`G${i + 1}:${openPct}% ${mw}MW`, bx + 5, by + 15);
    }

    // Top-right Scoreboard
    ctx.fillStyle = "rgba(8, 16, 30, 0.88)";
    ctx.strokeStyle = "rgba(68, 242, 168, 0.45)";
    ctx.beginPath();
    ctx.roundRect(W - 322, 14, 304, 54, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#44f2a8";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 308, 31);
    ctx.fillStyle = "#ffd166";
    ctx.fillText(`SURGES ${sim.rogueSurgesWeathered}`, W - 242, 31);
    ctx.fillStyle = "#46e6ff";
    ctx.textAlign = "right";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 28, 31);
    ctx.textAlign = "left";

    ctx.fillStyle = "#cce6ff";
    ctx.font = "600 10px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `DRONES: ${sim.droneOverdriveTimer > 0 ? "OVERDRIVE" : "PATROL"} | FEA ${sim.showHeatmap ? "ON" : "OFF"} | ${sim.autopilot ? "AI ENG" : "MANUAL"}`,
      W - 308,
      54
    );

    ctx.fillStyle = "#ffe09c";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText(`STATUS: ${sim.status}`, 18, 77);

    ctx.restore();
  }

  function renderComposite(checkErr = false) {
    renderWebGLSeawall(checkErr);
    stageCtx.drawImage(glCanvas, 0, 0, stageCanvas.width, stageCanvas.height);
    drawSeawallHud(stageCtx);
  }

  function syncUi() {
    const avgGate = (sim.gateTargets[0] + sim.gateTargets[1] + sim.gateTargets[2] + sim.gateTargets[3]) * 0.25;
    if (slGates) slGates.value = avgGate.toFixed(2);
    if (slSurge) slSurge.value = sim.stormSurgeScale.toFixed(2);
    if (btnHeat) btnHeat.classList.toggle("active", sim.showHeatmap);
    if (btnAuto) {
      btnAuto.classList.toggle("active", sim.autopilot);
      btnAuto.textContent = sim.autopilot ? "AI HYDRAULIC: ON [P]" : "AI HYDRAULIC [P]";
    }
    if (btnAudio) btnAudio.textContent = audio.muted ? "MUTED [M]" : "AUDIO [M]";
  }

  if (slGates) {
    slGates.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      const v = clamp(Number(slGates.value), 0.05, 1.0);
      sim.gateTargets = [v, v, v, v];
      syncUi();
    });
  }
  if (slSurge) {
    slSurge.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.stormSurgeScale = clamp(Number(slSurge.value), 0.5, 1.8);
      syncUi();
    });
  }
  btnGates.forEach((btn, idx) => {
    if (!btn) return;
    btn.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.gateTargets[idx] = sim.gateTargets[idx] > 0.65 ? 0.22 : 0.88;
      audio.emit("gate", 0.85, sim.elapsedSec);
      syncUi();
    });
  });
  if (btnHeat) btnHeat.addEventListener("click", () => { sim.showHeatmap = !sim.showHeatmap; syncUi(); });
  if (btnDrones) btnDrones.addEventListener("click", () => { audio.unlock(); triggerDroneOverdrive(); });
  if (btnAuto) btnAuto.addEventListener("click", () => { audio.unlock(); sim.autopilot = !sim.autopilot; syncUi(); });
  if (btnAudio) btnAudio.addEventListener("click", () => { audio.unlock(); audio.muted = !audio.muted; syncUi(); });

  let dragging = false, lastX = 0, lastY = 0;
  stageCanvas.addEventListener("pointerdown", (e) => {
    audio.unlock();
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
  });
  window.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    sim.autopilot = false;
    sim.camAz -= (e.clientX - lastX) * 0.007;
    sim.camEl = clamp(sim.camEl + (e.clientY - lastY) * 0.006, 0.14, 1.15);
    lastX = e.clientX;
    lastY = e.clientY;
    syncUi();
  });
  window.addEventListener("pointerup", () => { dragging = false; });

  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown"].includes(e.code)) e.preventDefault();
    if (e.code === "Digit1") { sim.autopilot = false; sim.gateTargets[0] = sim.gateTargets[0] > 0.6 ? 0.22 : 0.88; syncUi(); }
    else if (e.code === "Digit2") { sim.autopilot = false; sim.gateTargets[1] = sim.gateTargets[1] > 0.6 ? 0.22 : 0.88; syncUi(); }
    else if (e.code === "Digit3") { sim.autopilot = false; sim.gateTargets[2] = sim.gateTargets[2] > 0.6 ? 0.22 : 0.88; syncUi(); }
    else if (e.code === "Digit4") { sim.autopilot = false; sim.gateTargets[3] = sim.gateTargets[3] > 0.6 ? 0.22 : 0.88; syncUi(); }
    else if (e.code === "ArrowUp") {
      sim.autopilot = false;
      sim.gateTargets = sim.gateTargets.map((g) => clamp(g + 0.1, 0.05, 1.0));
      syncUi();
    } else if (e.code === "ArrowDown") {
      sim.autopilot = false;
      sim.gateTargets = sim.gateTargets.map((g) => clamp(g - 0.1, 0.05, 1.0));
      syncUi();
    } else if (e.code === "KeyH") { sim.showHeatmap = !sim.showHeatmap; syncUi(); }
    else if (e.code === "Space") triggerDroneOverdrive();
    else if (e.code === "KeyP") { sim.autopilot = !sim.autopilot; syncUi(); }
    else if (e.code === "KeyM") { audio.muted = !audio.muted; syncUi(); }
    else if (e.code === "KeyR") resetSimulation(sim.seed);
  });

  function buildTeleionState() {
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      harbor_output_mw: Number(sim.totalMw.toFixed(1)),
      harbor_demand_mw: cell.hydraulics.harborDemandMw,
      harbor_reserve_pct: Number(sim.harborReservePct.toFixed(1)),
      peak_hydrostatic_stress_mpa: Number(sim.peakStressMpa.toFixed(2)),
      harbor_water_level_m: Number(sim.harborLevelM.toFixed(2)),
      wall_integrity_pct: Number(sim.wallIntegrityPct.toFixed(1)),
      rogue_surges_weathered: sim.rogueSurgesWeathered,
      sluice_openings: sim.gateOpen.map((g) => Number(g.toFixed(2))),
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
      harbor_output_mw: st.harbor_output_mw,
      peak_hydrostatic_stress_mpa: st.peak_hydrostatic_stress_mpa,
      harbor_water_level_m: st.harbor_water_level_m,
      wall_integrity_pct: st.wall_integrity_pct,
      entities: 8 + sim.drones.length + sim.spray.length,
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

bootTidalSeawall3D().catch((err) => {
  console.error("[TIDAL SEAWALL 3D] Boot failed:", err);
});
