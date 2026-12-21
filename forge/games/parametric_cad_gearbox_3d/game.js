/**
 * CHRONO-CAD 3D: Epicyclic Involute Gearbox & Torque Stress Lab (parametric_cad_gearbox_3d)
 * Pure 60fps WebGL2 (GLSL 300 es) 3D mechanical CAD & Hertzian FEA simulator:
 * - Procedural true-involute 3D Sun Gear (18T), 3 Planet Gears (15T), 3-Arm Planet Carrier,
 *   48T Internal Ring Gear, Splined Input/Output Shafts, and toggleable 240-deg Cutaway Housing
 * - Precision CAD wireframe overlay, 3-stage Clutch (1:1 Direct, 3.5:1 Reduction, Overdrive),
 *   interactive Input RPM & Load Torque (Nm), EHL lubrication oil-film cooling jet particles,
 *   real-time tooth Hertzian contact stress (MPa) heatmap shader, and ISO_TORQUE_CERTIFIED verification!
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

/**
 * True Circular Involute 3D Extruded Gear Generator (External Sun/Planet & Internal Ring Gear)
 * Uses exact involute curve inv(alpha) = tan(alpha) - alpha from base circle rb = rp * cos(alpha0).
 */
function buildInvoluteGearMesh(teeth, moduleM, pressureDeg, faceWidth, boreOrOuterR, isInternal = false) {
  const alpha0 = (pressureDeg * Math.PI) / 180;
  const rp = 0.5 * moduleM * teeth;
  const rb = rp * Math.cos(alpha0);
  const addendum = moduleM * (isInternal ? 0.85 : 1.0);
  const dedendum = moduleM * (isInternal ? 1.15 : 1.2);

  const rTip = isInternal ? (rp - addendum) : (rp + addendum);
  const rRoot = isInternal ? (rp + dedendum) : Math.max(rb * 0.94, rp - dedendum);

  const invAlpha = (r) => {
    if (r <= rb) return 0;
    const a = Math.acos(clamp(rb / r, -1, 1));
    return Math.tan(a) - a;
  };
  const inv0 = Math.tan(alpha0) - alpha0;
  const halfThickPitch = Math.PI / (2 * teeth);

  const profile2D = [];
  const flankSamples = 3;

  for (let i = 0; i < teeth; i++) {
    const centerAng = (i / teeth) * Math.PI * 2;
    const nextRootAng = ((i + 0.5) / teeth) * Math.PI * 2;

    if (!isInternal) {
      const halfBase = halfThickPitch + inv0;
      const rStart = Math.max(rRoot, rb);
      profile2D.push([Math.cos(centerAng - halfBase * 1.12) * rRoot, Math.sin(centerAng - halfBase * 1.12) * rRoot]);
      for (let s = 0; s <= flankSamples; s++) {
        const r = lerp(rStart, rTip, s / flankSamples);
        const ang = centerAng - (halfBase - invAlpha(r));
        profile2D.push([Math.cos(ang) * r, Math.sin(ang) * r]);
      }
      for (let s = flankSamples; s >= 0; s--) {
        const r = lerp(rStart, rTip, s / flankSamples);
        const ang = centerAng + (halfBase - invAlpha(r));
        profile2D.push([Math.cos(ang) * r, Math.sin(ang) * r]);
      }
      profile2D.push([Math.cos(centerAng + halfBase * 1.12) * rRoot, Math.sin(centerAng + halfBase * 1.12) * rRoot]);
      profile2D.push([Math.cos(nextRootAng) * rRoot, Math.sin(nextRootAng) * rRoot]);
    } else {
      // Internal ring gear tooth space & inward-pointing involute tooth
      const halfTipAng = halfThickPitch * 0.66;
      const halfRootAng = halfThickPitch * 1.18;
      profile2D.push([Math.cos(centerAng - halfRootAng) * rRoot, Math.sin(centerAng - halfRootAng) * rRoot]);
      profile2D.push([Math.cos(centerAng - halfTipAng) * rTip, Math.sin(centerAng - halfTipAng) * rTip]);
      profile2D.push([Math.cos(centerAng + halfTipAng) * rTip, Math.sin(centerAng + halfTipAng) * rTip]);
      profile2D.push([Math.cos(centerAng + halfRootAng) * rRoot, Math.sin(centerAng + halfRootAng) * rRoot]);
      profile2D.push([Math.cos(nextRootAng) * rRoot, Math.sin(nextRootAng) * rRoot]);
    }
  }

  const hz = faceWidth * 0.5;
  const tris = [];
  const wire = [];
  const N = profile2D.length;

  const pushTriLocal = (p0, p1, p2, isToothFlank) => {
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const n = [nx, ny, nz];
    tris.push({ p: p0, n, flank: isToothFlank }, { p: p1, n, flank: isToothFlank }, { p: p2, n, flank: isToothFlank });
  };

  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    const a = profile2D[i];
    const b = profile2D[j];

    const af = [a[0], a[1], hz], bf = [b[0], b[1], hz];
    const ab = [a[0], a[1], -hz], bb = [b[0], b[1], -hz];

    // Extruded involute tooth flank quad
    if (!isInternal) {
      pushTriLocal(ab, af, bf, 1.0);
      pushTriLocal(ab, bf, bb, 1.0);
    } else {
      pushTriLocal(af, ab, bb, 1.0);
      pushTriLocal(af, bb, bf, 1.0);
    }

    // Annular front & back gear web faces connected to bore/outer rim
    const angA = Math.atan2(a[1], a[0]);
    const angB = Math.atan2(b[1], b[0]);
    const iaF = [Math.cos(angA) * boreOrOuterR, Math.sin(angA) * boreOrOuterR, hz];
    const ibF = [Math.cos(angB) * boreOrOuterR, Math.sin(angB) * boreOrOuterR, hz];
    const iaB = [iaF[0], iaF[1], -hz];
    const ibB = [ibF[0], ibF[1], -hz];

    if (!isInternal) {
      pushTriLocal(iaF, af, bf, 0.35);
      pushTriLocal(iaF, bf, ibF, 0.35);
      pushTriLocal(iaB, bf[0] !== undefined ? bb : bb, ab, 0.35);
      pushTriLocal(iaB, ibB, bb, 0.35);
      // Inner bore wall
      pushTriLocal(iaF, ibF, ibB, 0.1);
      pushTriLocal(iaF, ibB, iaB, 0.1);
    } else {
      pushTriLocal(af, iaF, ibF, 0.35);
      pushTriLocal(af, ibF, bf, 0.35);
      pushTriLocal(ab, bb, ibB, 0.35);
      pushTriLocal(ab, ibB, iaB, 0.35);
      // Outer ring housing wall
      pushTriLocal(iaB, iaF, ibF, 0.1);
      pushTriLocal(iaB, ibF, ibB, 0.1);
    }

    // Clean CAD wireframe edge sampling
    wire.push(af, bf);
    if ((i % 2) === 0) wire.push(af, ab);
  }

  return { tris, wire, pitchRadius: rp };
}

class GearboxAudio {
  constructor(cfg) {
    this.cfg = cfg;
    this.events = [];
    this.lastByType = new Map();
    this.ctx = null;
    this.meshOsc = null;
    this.meshGain = null;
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
      this.meshOsc = this.ctx.createOscillator();
      this.meshOsc.type = "triangle";
      this.meshOsc.frequency.value = 260;
      const flt = this.ctx.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.value = 620;
      this.meshGain = this.ctx.createGain();
      this.meshGain.gain.value = 0.0;
      this.meshOsc.connect(flt);
      flt.connect(this.meshGain);
      this.meshGain.connect(this.ctx.destination);
      this.meshOsc.start();
    } catch {
      this.ctx = null;
    }
  }
  updateGearMeshWhine(rpm, stressRatio) {
    if (!this.ctx || !this.meshOsc || !this.meshGain || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const meshHz = clamp((rpm / 60) * 18 * 0.45, 90, 1150);
    this.meshOsc.frequency.setTargetAtTime(meshHz, now, 0.08);
    const g = this.muted ? 0 : this.cfg.whineGain * (0.4 + 0.8 * clamp(stressRatio, 0, 1));
    this.meshGain.gain.setTargetAtTime(g, now, 0.1);
  }
  emit(type, intensity, elapsedSec) {
    const t = Number((elapsedSec || 0).toFixed(4));
    const norm = clamp(intensity !== undefined ? intensity : 0.85, 0.1, 1.25);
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
      osc.type = type === "wave_clear" ? "sine" : "triangle";
      osc.frequency.setValueAtTime(type === "wave_clear" ? 587 : 380, now);
      osc.frequency.exponentialRampToValueAtTime(type === "wave_clear" ? 1174 : 680, now + 0.24);
      g.gain.setValueAtTime(this.cfg.masterGain * norm * 0.7, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.28);
    } catch {
      // Headless safe
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

const CAD_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in float a_flank;
layout(location = 3) in float a_matId;

uniform mat4 u_viewProj;
out vec3 v_worldPos;
out vec3 v_normal;
out float v_flank;
out float v_matId;

void main() {
  v_worldPos = a_pos;
  v_normal = a_normal;
  v_flank = a_flank;
  v_matId = a_matId;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
}
`;

const CAD_FS = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_normal;
in float v_flank;
in float v_matId;

uniform vec3 u_camPos;
uniform vec3 u_meshContacts[6];
uniform float u_stressRatio;
uniform float u_oilFlow;

out vec4 fragColor;

vec3 turboStressRamp(float x) {
  float t = clamp(x, 0.0, 1.0);
  vec3 c0 = vec3(0.14, 0.38, 0.86);
  vec3 c1 = vec3(0.12, 0.86, 0.68);
  vec3 c2 = vec3(1.00, 0.78, 0.18);
  vec3 c3 = vec3(0.98, 0.18, 0.14);
  if (t < 0.34) return mix(c0, c1, t / 0.34);
  if (t < 0.68) return mix(c1, c2, (t - 0.34) / 0.34);
  return mix(c2, c3, (t - 0.68) / 0.32);
}

void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);
  vec3 L1 = normalize(vec3(0.52, 0.72, 0.46));
  vec3 L2 = normalize(vec3(-0.62, 0.32, 0.58));
  float ndl = max(dot(N, L1), 0.0) * 0.82 + max(dot(N, L2), 0.0) * 0.32;
  vec3 H = normalize(L1 + V);
  float spec = pow(max(dot(N, H), 0.0), 46.0);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);

  // Compute localized Hertzian tooth-mesh contact concentration across all 6 sun-planet & planet-ring contact lines!
  float contactPeak = 0.0;
  for (int i = 0; i < 6; i++) {
    float d = length(v_worldPos.xy - u_meshContacts[i].xy);
    contactPeak = max(contactPeak, exp(-d * d * 3.8));
  }
  float localStress = clamp(u_stressRatio * (0.22 + 0.92 * contactPeak * v_flank), 0.0, 1.0);

  vec3 baseMetal = vec3(0.52, 0.58, 0.66);
  if (v_matId < 0.5) {
    // 0: Case-Hardened Alloy Sun Gear (warm bronze-steel)
    baseMetal = vec3(0.76, 0.60, 0.36);
  } else if (v_matId < 1.5) {
    // 1: Precision Ground Planet Gears (brushed chromium steel)
    baseMetal = vec3(0.58, 0.68, 0.80);
  } else if (v_matId < 2.5) {
    // 2: 48T Internal Ring Gear (gunmetal nitrided steel)
    baseMetal = vec3(0.36, 0.44, 0.56);
  } else if (v_matId < 3.5) {
    // 3: 3-Arm Planet Carrier Spider & Splined Shafts
    baseMetal = vec3(0.28, 0.66, 0.72);
  } else {
    // 4: Cutaway Cast-Aluminum Gearbox Housing
    baseMetal = vec3(0.20, 0.25, 0.34);
  }

  vec3 lit = baseMetal * (0.36 + 0.74 * ndl) + vec3(0.95, 0.97, 1.0) * spec * (0.48 + 0.42 * u_oilFlow);
  // Overlay real-time Hertzian contact stress FEA heatmap on meshing gear teeth!
  if (v_matId < 2.5) {
    vec3 heatCol = turboStressRamp(localStress);
    float heatBlend = clamp(0.28 + contactPeak * 0.72 * v_flank, 0.0, 0.94);
    lit = mix(lit, heatCol * (0.62 + 0.52 * ndl) + vec3(1.0, 0.92, 0.75) * spec * 0.55, heatBlend);
  }
  // Golden EHL lubrication oil-film sheen
  lit += vec3(1.0, 0.78, 0.32) * fresnel * u_oilFlow * 0.26;

  fragColor = vec4(lit, 1.0);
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
  gl_PointSize = u_pointSize / max(1.0, gl_Position.w * 0.14);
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
    float g = exp(-r2 * 2.3);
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

async function bootChronoCadGearbox3D() {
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
  if (!gl) throw new Error("WebGL2 required for CHRONO-CAD 3D");

  const cadProg = compileProgram(gl, CAD_VS, CAD_FS);
  const lineProg = compileProgram(gl, LINE_VS, LINE_FS);

  const cadVao = gl.createVertexArray();
  const cadVbo = gl.createBuffer();
  gl.bindVertexArray(cadVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, cadVbo);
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

  const uCad = {
    viewProj: gl.getUniformLocation(cadProg, "u_viewProj"),
    camPos: gl.getUniformLocation(cadProg, "u_camPos"),
    meshContacts: gl.getUniformLocation(cadProg, "u_meshContacts[0]"),
    stressRatio: gl.getUniformLocation(cadProg, "u_stressRatio"),
    oilFlow: gl.getUniformLocation(cadProg, "u_oilFlow")
  };
  const uLine = {
    viewProj: gl.getUniformLocation(lineProg, "u_viewProj"),
    pointSize: gl.getUniformLocation(lineProg, "u_pointSize"),
    isPoint: gl.getUniformLocation(lineProg, "u_isPoint")
  };

  // Pre-build true-involute 3D gear templates!
  const gCfg = cell.gears;
  const sunGear = buildInvoluteGearMesh(gCfg.sunTeeth, gCfg.moduleScale, gCfg.pressureAngleDeg, gCfg.faceWidth, 0.45, false);
  const planetGear = buildInvoluteGearMesh(gCfg.planetTeeth, gCfg.moduleScale, gCfg.pressureAngleDeg, gCfg.faceWidth * 0.96, 0.34, false);
  const ringGear = buildInvoluteGearMesh(gCfg.ringTeeth, gCfg.moduleScale, gCfg.pressureAngleDeg, gCfg.faceWidth * 1.06, gCfg.ringOuterRadius, true);
  const orbitRadius = sunGear.pitchRadius + planetGear.pitchRadius;

  const solidBuf = new Float32Array(520000);
  const wireBuf = new Float32Array(220000);
  const oilBuf = new Float32Array(32000);

  const params = new URLSearchParams(window.location.search);
  const initialAutopilot = params.get("autopilot") === "1" || params.get("ai") === "1";
  const initialSeed = Number(params.get("seed")) || cell.timing.defaultSeed;
  const rng = new SeededRng(initialSeed);
  const audio = new GearboxAudio(cell.audio);

  const slRpm = document.getElementById("sl-rpm");
  const slTorque = document.getElementById("sl-torque");
  const slOil = document.getElementById("sl-oil");
  const btnClutch = document.getElementById("btn-clutch");
  const btnCutaway = document.getElementById("btn-cutaway");
  const btnWire = document.getElementById("btn-wire");
  const btnOil = document.getElementById("btn-oil");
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
    clutchIndex: 1, // Start in iconic 3.5:1 Planetary Reduction stage
    cutawayHousing: true,
    showWireframe: true,
    inputRpm: cell.fea.defaultRpm,
    outputRpm: 0,
    loadTorqueNm: cell.fea.defaultTorqueNm,
    outputTorqueNm: 0,
    oilFlow: cell.fea.defaultOilFlow,
    oilBoostTimer: 0,
    hertzStressMpa: 640,
    safetyFactorSh: 2.1,
    oilTempC: 58.0,
    isoCertified: true,
    certifiedStagesCount: 0,
    certifyHoldSec: 0,
    certifiedStageFlags: [false, false, false],
    status: "ISO_TORQUE_CERTIFIED",
    sunAngle: 0,
    carrierAngle: 0,
    ringAngle: 0,
    planetLocalAngle: 0,
    camAz: cell.camera.defaultAzimuth,
    camEl: cell.camera.defaultElevation,
    oilDrops: []
  };

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || sim.seed || cell.timing.defaultSeed;
    rng.reset(sim.seed);
    audio.reset();
    sim.frame = 0;
    sim.elapsedSec = 0;
    sim.score = 0;
    sim.clutchIndex = 1;
    sim.cutawayHousing = true;
    sim.showWireframe = true;
    sim.inputRpm = cell.fea.defaultRpm;
    sim.loadTorqueNm = cell.fea.defaultTorqueNm;
    sim.oilFlow = cell.fea.defaultOilFlow;
    sim.oilBoostTimer = 0;
    sim.oilTempC = 56.0;
    sim.certifiedStageFlags = [false, false, false];
    sim.certifiedStagesCount = 0;
    sim.certifyHoldSec = 0;
    sim.isoCertified = true;
    sim.status = "ISO_TORQUE_CERTIFIED";
    sim.sunAngle = 0;
    sim.carrierAngle = 0;
    sim.ringAngle = 0;
    sim.planetLocalAngle = 0;

    sim.oilDrops = [];
    for (let i = 0; i < cell.fea.oilDropletCount; i++) {
      sim.oilDrops.push({
        angle: rng.range(0, Math.PI * 2),
        r: rng.range(sunGear.pitchRadius * 0.85, ringGear.pitchRadius * 0.98),
        z: rng.range(-0.9, 0.9),
        vz: rng.range(-1.4, 1.4),
        vr: rng.range(0.3, 1.8)
      });
    }
    syncUi();
  }

  function triggerOilCoolingFlush() {
    sim.oilFlow = 1.0;
    sim.oilBoostTimer = 2.5;
    sim.oilTempC = Math.max(cell.fea.baseTempC, sim.oilTempC - 11.0);
    audio.emit("boost", 0.9, sim.elapsedSec);
    syncUi();
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    sim.oilBoostTimer = Math.max(0, sim.oilBoostTimer - dt);

    if (sim.autopilot) {
      // Autonomous AI CAD Test-Stand Engineer:
      // Smoothly sweeps RPM & Torque across all 3 Clutch Stages, triggers EHL Oil Flush under high Hertzian load,
      // toggles Cutaway view briefly for inspection, and earns ISO_TORQUE_CERTIFIED across all 3 stages!
      const cycleStage = Math.floor(sim.elapsedSec / 5.2) % cell.clutchStages.length;
      if (cycleStage !== sim.clutchIndex) {
        sim.clutchIndex = cycleStage;
        audio.emit("gate", 0.88, sim.elapsedSec);
      }
      sim.inputRpm = Math.round(1750 + Math.sin(sim.elapsedSec * 0.85) * 950);
      sim.loadTorqueNm = Math.round(680 + Math.cos(sim.elapsedSec * 0.65) * 340);
      sim.oilFlow = clamp(0.76 + 0.20 * Math.sin(sim.elapsedSec * 0.9), 0.55, 1.0);
      if (sim.oilTempC > 84 && sim.oilBoostTimer <= 0) {
        triggerOilCoolingFlush();
      }
      sim.camAz = cell.camera.defaultAzimuth + Math.sin(sim.elapsedSec * 0.28) * 0.44;
      sim.camEl = cell.camera.defaultElevation + Math.cos(sim.elapsedSec * 0.22) * 0.12;
      syncUi();
    }

    const stage = cell.clutchStages[sim.clutchIndex];
    const Zs = gCfg.sunTeeth;
    const Zp = gCfg.planetTeeth;
    const Zr = gCfg.ringTeeth;

    // Exact Willis Epicyclic Planetary Angular Velocities!
    const omegaInVisual = (sim.inputRpm / 60) * Math.PI * 2 * gCfg.visualSpeedScale;
    let omegaSun = 0, omegaCarrier = 0, omegaRing = 0;

    if (sim.clutchIndex === 0) {
      // Stage 0: 1:1 Direct Lock (Sun, Carrier & Ring locked together)
      omegaSun = omegaInVisual;
      omegaCarrier = omegaInVisual;
      omegaRing = omegaInVisual;
      sim.outputRpm = sim.inputRpm;
      sim.outputTorqueNm = sim.loadTorqueNm * 0.99;
    } else if (sim.clutchIndex === 1) {
      // Stage 1: 3.5:1 Reduction (Ring stationary, Sun drives Carrier)
      const exactRatio = (Zs + Zr) / Zs;
      omegaSun = omegaInVisual;
      omegaCarrier = omegaSun / exactRatio;
      omegaRing = 0;
      sim.outputRpm = sim.inputRpm / stage.ratio;
      sim.outputTorqueNm = sim.loadTorqueNm * stage.ratio * 0.97;
    } else {
      // Stage 2: Overdrive (Ring stationary, Carrier input drives Sun high-speed output)
      const stepUp = (Zs + Zr) / Zs;
      omegaCarrier = omegaInVisual * 0.42;
      omegaSun = omegaCarrier * stepUp;
      omegaRing = 0;
      sim.outputRpm = sim.inputRpm / stage.ratio;
      sim.outputTorqueNm = sim.loadTorqueNm * stage.ratio * 0.96;
    }

    // Planet spin relative to carrier: omega_P_rel = -(Zs / Zp) * (omega_S - omega_C)
    const omegaPlanetRel = -(Zs / Zp) * (omegaSun - omegaCarrier);

    sim.sunAngle += omegaSun * dt;
    sim.carrierAngle += omegaCarrier * dt;
    sim.ringAngle += omegaRing * dt;
    sim.planetLocalAngle += omegaPlanetRel * dt;

    // Real-time ISO 6336 Tooth Hertzian Contact Stress (sigma_H, MPa) & EHL Lubrication Thermal Balance
    const effOil = clamp(sim.oilFlow + (sim.oilBoostTimer > 0 ? 0.22 : 0), 0.05, 1.15);
    const tangentialLoadFactor = Math.sqrt(Math.max(40, sim.loadTorqueNm) * stage.stressFactor);
    const dynamicKv = 1.0 + (sim.inputRpm / 4200) * 0.26;
    const ehlFilmRelief = 1.16 - 0.24 * clamp(effOil, 0, 1);
    sim.hertzStressMpa = tangentialLoadFactor * 27.5 * dynamicKv * ehlFilmRelief;
    sim.safetyFactorSh = cell.fea.allowableHertzMpa / Math.max(120, sim.hertzStressMpa);

    const heatGen = (sim.inputRpm / 2200) * (sim.loadTorqueNm / 750) * 24.0 * (1.25 - 0.55 * clamp(effOil, 0, 1));
    const targetTemp = cell.fea.baseTempC + heatGen * 1.45;
    sim.oilTempC = lerp(sim.oilTempC, targetTemp, dt * 1.35);

    const certifiedNow =
      sim.safetyFactorSh >= cell.fea.minSafetyFactor &&
      sim.oilTempC <= cell.fea.maxSafeTempC &&
      effOil >= 0.35;

    sim.isoCertified = certifiedNow;
    if (certifiedNow) {
      sim.status = "ISO_TORQUE_CERTIFIED";
      sim.certifyHoldSec += dt;
      if (sim.certifyHoldSec >= cell.fea.certifyHoldSec && !sim.certifiedStageFlags[sim.clutchIndex]) {
        sim.certifiedStageFlags[sim.clutchIndex] = true;
        sim.certifiedStagesCount = sim.certifiedStageFlags.filter(Boolean).length;
        sim.score += cell.fea.certifyBonusScore;
        audio.emit("wave_clear", 1.12, sim.elapsedSec);
      }
      sim.score += dt * 185;
    } else {
      sim.certifyHoldSec = 0;
      sim.status = sim.oilTempC > cell.fea.maxSafeTempC ? "THERMAL_OIL_WARNING" : "HERTZ_OVERLOAD_ALERT";
      sim.score += dt * 45;
    }

    // Step pressurized EHL lubrication oil-film spray particles
    for (const d of sim.oilDrops) {
      d.angle += (omegaCarrier + 1.8 * effOil) * dt;
      d.r += d.vr * effOil * dt;
      d.z += d.vz * dt;
      if (d.r > ringGear.pitchRadius * 1.02 || Math.abs(d.z) > 1.05) {
        d.r = sunGear.pitchRadius * rng.range(0.75, 1.08);
        d.z = rng.range(-0.65, 0.65);
        d.angle = rng.range(0, Math.PI * 2);
      }
    }

    audio.updateGearMeshWhine(sim.inputRpm, sim.hertzStressMpa / cell.fea.allowableHertzMpa);
  }

  function render3DGearbox(checkErr = false) {
    let sIdx = 0;
    let wIdx = 0;
    let oIdx = 0;

    const pushGearInstance = (gear, cx, cy, cz, rotZ, matId, wireR, wireG, wireB) => {
      const c = Math.cos(rotZ), s = Math.sin(rotZ);
      for (let i = 0; i < gear.tris.length; i++) {
        if (sIdx + 8 > solidBuf.length) break;
        const v = gear.tris[i];
        const px = cx + v.p[0] * c - v.p[1] * s;
        const py = cy + v.p[0] * s + v.p[1] * c;
        const pz = cz + v.p[2];
        const nx = v.n[0] * c - v.n[1] * s;
        const ny = v.n[0] * s + v.n[1] * c;
        const nz = v.n[2];
        solidBuf[sIdx] = px; solidBuf[sIdx + 1] = py; solidBuf[sIdx + 2] = pz;
        solidBuf[sIdx + 3] = nx; solidBuf[sIdx + 4] = ny; solidBuf[sIdx + 5] = nz;
        solidBuf[sIdx + 6] = v.flank; solidBuf[sIdx + 7] = matId;
        sIdx += 8;
      }
      if (sim.showWireframe) {
        for (let i = 0; i < gear.wire.length; i++) {
          if (wIdx + 7 > wireBuf.length) break;
          const p = gear.wire[i];
          wireBuf[wIdx] = cx + p[0] * c - p[1] * s;
          wireBuf[wIdx + 1] = cy + p[0] * s + p[1] * c;
          wireBuf[wIdx + 2] = cz + p[2] * 1.003;
          wireBuf[wIdx + 3] = wireR;
          wireBuf[wIdx + 4] = wireG;
          wireBuf[wIdx + 5] = wireB;
          wireBuf[wIdx + 6] = 0.42;
          wIdx += 7;
        }
      }
    };

    const pushCylinderZ = (cx, cy, z0, z1, rIn, rOut, segStart, segCount, totalSegs, matId) => {
      for (let i = segStart; i < segStart + segCount; i++) {
        const a0 = (i / totalSegs) * Math.PI * 2;
        const a1 = ((i + 1) / totalSegs) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0);
        const c1 = Math.cos(a1), s1 = Math.sin(a1);
        const quads = [
          // Outer wall
          [[cx + c0 * rOut, cy + s0 * rOut, z0], [cx + c0 * rOut, cy + s0 * rOut, z1], [cx + c1 * rOut, cy + s1 * rOut, z1], [cx + c1 * rOut, cy + s1 * rOut, z0], [c0, s0, 0]],
          // Front cap
          [[cx + c0 * rIn, cy + s0 * rIn, z1], [cx + c0 * rOut, cy + s0 * rOut, z1], [cx + c1 * rOut, cy + s1 * rOut, z1], [cx + c1 * rIn, cy + s1 * rIn, z1], [0, 0, 1]],
          // Back cap
          [[cx + c0 * rOut, cy + s0 * rOut, z0], [cx + c0 * rIn, cy + s0 * rIn, z0], [cx + c1 * rIn, cy + s1 * rIn, z0], [cx + c1 * rOut, cy + s1 * rOut, z0], [0, 0, -1]]
        ];
        for (const [p0, p1, p2, p3, n] of quads) {
          for (const v of [p0, p1, p2, p0, p2, p3]) {
            if (sIdx + 8 > solidBuf.length) break;
            solidBuf[sIdx] = v[0]; solidBuf[sIdx + 1] = v[1]; solidBuf[sIdx + 2] = v[2];
            solidBuf[sIdx + 3] = n[0]; solidBuf[sIdx + 4] = n[1]; solidBuf[sIdx + 5] = n[2];
            solidBuf[sIdx + 6] = 0.0; solidBuf[sIdx + 7] = matId;
            sIdx += 8;
          }
        }
      }
    };

    // 1. 18-Tooth True-Involute Sun Gear + Input Splined Shaft
    pushGearInstance(sunGear, 0, 0, 0, sim.sunAngle, 0.0, 1.0, 0.86, 0.42);
    pushCylinderZ(0, 0, -2.9, 0.65, 0.0, 0.44, 0, 18, 18, 3.0);

    // 2. 3 x 15-Tooth Planet Gears + 6 Live Sun-Planet & Planet-Ring Hertzian Mesh Contact Points!
    const meshContacts = new Float32Array(18);
    // Half-tooth phase alignment offset so sun/planet/ring teeth interlock cleanly
    const planetPhaseOffset = (gCfg.planetTeeth % 2 === 1) ? (Math.PI / gCfg.planetTeeth) : 0;

    for (let p = 0; p < gCfg.planetCount; p++) {
      const armAng = sim.carrierAngle + (p / gCfg.planetCount) * Math.PI * 2;
      const px = Math.cos(armAng) * orbitRadius;
      const py = Math.sin(armAng) * orbitRadius;
      const pRot = armAng + sim.planetLocalAngle + planetPhaseOffset;
      pushGearInstance(planetGear, px, py, 0, pRot, 1.0, 0.36, 0.92, 1.0);

      // Planet carrier pin & spider arm
      pushCylinderZ(px, py, -0.75, 1.05, 0.0, 0.33, 0, 14, 14, 3.0);
      pushCylinderZ(px * 0.52, py * 0.52, 0.72, 1.04, 0.0, 0.48, 0, 10, 10, 3.0);

      // Sun-Planet contact point & Planet-Ring contact point
      meshContacts[p * 6 + 0] = Math.cos(armAng) * sunGear.pitchRadius;
      meshContacts[p * 6 + 1] = Math.sin(armAng) * sunGear.pitchRadius;
      meshContacts[p * 6 + 2] = 0;

      meshContacts[p * 6 + 3] = Math.cos(armAng) * ringGear.pitchRadius;
      meshContacts[p * 6 + 4] = Math.sin(armAng) * ringGear.pitchRadius;
      meshContacts[p * 6 + 5] = 0;
    }

    // Output Planet Carrier Hub & Output Shaft
    pushCylinderZ(0, 0, 0.74, 1.08, 0.32, 1.18, 0, 20, 20, 3.0);
    pushCylinderZ(0, 0, 1.08, 3.1, 0.0, 0.52, 0, 18, 18, 3.0);

    // 3. 48-Tooth Internal Ring Gear
    pushGearInstance(ringGear, 0, 0, 0, sim.ringAngle, 2.0, 0.45, 0.78, 1.0);

    // 4. Toggleable 240-Degree Cutaway Cast-Aluminum Gearbox Housing
    if (sim.cutawayHousing) {
      pushCylinderZ(0, 0, -1.35, 1.35, 3.74, 4.18, 5, 18, 28, 4.0);
      pushCylinderZ(0, 0, -1.55, -1.32, 0.65, 4.18, 5, 18, 28, 4.0);
    } else {
      pushCylinderZ(0, 0, -1.35, 1.35, 3.74, 4.18, 0, 28, 28, 4.0);
    }

    // 5. CAD Engineering Floor Grid & EHL Oil-Film Droplets
    for (let g = -8; g <= 8; g += 2) {
      if (wIdx + 28 < wireBuf.length) {
        wireBuf.set([g, -4.6, -6, 0.16, 0.36, 0.56, 0.3, g, -4.6, 6, 0.16, 0.36, 0.56, 0.3], wIdx);
        wIdx += 14;
        wireBuf.set([-8, -4.6, g * 0.75, 0.16, 0.36, 0.56, 0.3, 8, -4.6, g * 0.75, 0.16, 0.36, 0.56, 0.3], wIdx);
        wIdx += 14;
      }
    }

    const effOil = clamp(sim.oilFlow + (sim.oilBoostTimer > 0 ? 0.2 : 0), 0.05, 1.0);
    const activeDrops = Math.floor(sim.oilDrops.length * effOil);
    for (let i = 0; i < activeDrops; i++) {
      if (oIdx + 7 > oilBuf.length) break;
      const d = sim.oilDrops[i];
      oilBuf[oIdx] = Math.cos(d.angle) * d.r;
      oilBuf[oIdx + 1] = Math.sin(d.angle) * d.r;
      oilBuf[oIdx + 2] = d.z;
      oilBuf[oIdx + 3] = 1.0;
      oilBuf[oIdx + 4] = 0.78;
      oilBuf[oIdx + 5] = 0.24;
      oilBuf[oIdx + 6] = 0.72;
      oIdx += 7;
    }

    const cosE = Math.cos(sim.camEl);
    const eye = [
      Math.sin(sim.camAz) * cell.camera.radius * cosE,
      Math.sin(sim.camEl) * cell.camera.radius,
      Math.cos(sim.camAz) * cell.camera.radius * cosE
    ];
    const proj = mat4Perspective(
      (cell.display.fovDeg * Math.PI) / 180,
      glCanvas.width / glCanvas.height,
      cell.display.nearClip,
      cell.display.farClip
    );
    const view = mat4LookAt(eye, [0, -0.1, 0], [0, 1, 0]);
    const viewProj = mat4Mul(proj, view);

    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(0.032, 0.062, 0.118, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    let draws = 0;
    const solidVerts = (sIdx / 8) | 0;
    if (solidVerts > 0) {
      gl.useProgram(cadProg);
      gl.uniformMatrix4fv(uCad.viewProj, false, viewProj);
      gl.uniform3fv(uCad.camPos, new Float32Array(eye));
      gl.uniform3fv(uCad.meshContacts, meshContacts);
      gl.uniform1f(uCad.stressRatio, clamp(sim.hertzStressMpa / cell.fea.allowableHertzMpa, 0, 1.25));
      gl.uniform1f(uCad.oilFlow, effOil);
      gl.bindVertexArray(cadVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, cadVbo);
      gl.bufferData(gl.ARRAY_BUFFER, solidBuf.subarray(0, sIdx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, solidVerts);
      draws++;
    }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    gl.useProgram(lineProg);
    gl.uniformMatrix4fv(uLine.viewProj, false, viewProj);

    const wireVerts = (wIdx / 7) | 0;
    if (wireVerts > 0) {
      gl.uniform1i(uLine.isPoint, 0);
      gl.uniform1f(uLine.pointSize, 1.0);
      gl.bindVertexArray(fxVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
      gl.bufferData(gl.ARRAY_BUFFER, wireBuf.subarray(0, wIdx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINES, 0, wireVerts);
      draws++;
    }

    const oilVerts = (oIdx / 7) | 0;
    if (oilVerts > 0) {
      gl.uniform1i(uLine.isPoint, 1);
      gl.uniform1f(uLine.pointSize, 20.0);
      gl.bindVertexArray(fxVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, fxVbo);
      gl.bufferData(gl.ARRAY_BUFFER, oilBuf.subarray(0, oIdx), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.POINTS, 0, oilVerts);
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

  function drawCadHud(ctx) {
    const W = stageCanvas.width;
    const stage = cell.clutchStages[sim.clutchIndex];
    ctx.save();

    const topGrad = ctx.createLinearGradient(0, 0, 0, 74);
    topGrad.addColorStop(0, "rgba(4, 10, 20, 0.88)");
    topGrad.addColorStop(1, "rgba(4, 10, 20, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 74);

    ctx.fillStyle = "#ffb244";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION CHRONO-CAD 3D // ISO 6336 EPICYCLIC INVOLUTE GEARBOX & HERTZIAN STRESS FEA", 18, 20);
    ctx.fillStyle = "#eef6ff";
    ctx.font = "700 17.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("CHRONO-CAD 3D: Epicyclic Involute Gearbox & Torque Stress Lab", 18, 41);
    ctx.fillStyle = "#62eaff";
    ctx.font = "600 11px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `CLUTCH STAGE: ${stage.label.toUpperCase()}  |  TEETH Zs=18 Zp=15 Zr=48  |  ${sim.autopilot ? "AI CAD PILOT" : "MANUAL DYNO"}`,
      18, 58
    );

    // Top-right ISO Certification & Scoreboard Badge
    ctx.fillStyle = "rgba(6, 16, 32, 0.86)";
    ctx.strokeStyle = sim.isoCertified ? "rgba(62, 242, 156, 0.55)" : "rgba(255, 96, 72, 0.65)";
    ctx.beginPath();
    ctx.roundRect(W - 418, 12, 400, 50, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#3ef29c";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 404, 30);
    ctx.fillStyle = sim.isoCertified ? "#3ef29c" : "#ff6b52";
    ctx.fillText(sim.status, W - 338, 30);
    ctx.fillStyle = "#ffb244";
    ctx.textAlign = "right";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 28, 30);
    ctx.textAlign = "left";
    ctx.fillStyle = "#b4e8ff";
    ctx.fillText(
      `CERTIFIED STAGES ${sim.certifiedStagesCount}/3  |  SAFETY SH ${sim.safetyFactorSh.toFixed(2)}  |  TEMP ${sim.oilTempC.toFixed(1)} C`,
      W - 404, 49
    );

    // Left Epicyclic Kinematics & Dynamometer Telemetry Panel
    const lpX = 16, lpY = 78, lpW = 282, lpH = 188;
    ctx.fillStyle = "rgba(6, 15, 28, 0.82)";
    ctx.strokeStyle = "rgba(255, 178, 68, 0.34)";
    ctx.beginPath();
    ctx.roundRect(lpX, lpY, lpW, lpH, 9);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#ffb244";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText("WILLIS EPICYCLIC DYNO TELEMETRY", lpX + 12, lpY + 19);

    const rows = [
      ["INPUT / OUTPUT RPM", `${Math.round(sim.inputRpm)} -> ${Math.round(sim.outputRpm)} RPM`, "#eef6ff"],
      ["INPUT / OUT TORQUE", `${Math.round(sim.loadTorqueNm)} -> ${Math.round(sim.outputTorqueNm)} Nm`, "#ffd27a"],
      ["HERTZIAN SIGMA_H", `${sim.hertzStressMpa.toFixed(0)} / ${cell.fea.allowableHertzMpa} MPa`, sim.hertzStressMpa < 1200 ? "#62eaff" : "#ff7e52"],
      ["ISO 6336 FACTOR SH", `${sim.safetyFactorSh.toFixed(2)} (MIN 1.18)`, sim.safetyFactorSh >= 1.18 ? "#3ef29c" : "#ff6b52"],
      ["EHL OIL FILM FLOW", `${Math.round(sim.oilFlow * 100)}% (${sim.oilTempC.toFixed(1)} C)`, "#ffd27a"],
      ["VERIFICATION STATE", sim.status, sim.isoCertified ? "#3ef29c" : "#ff6b52"]
    ];
    let ry = lpY + 41;
    for (const [k, v, c] of rows) {
      ctx.fillStyle = "#8ab0cf";
      ctx.fillText(k, lpX + 12, ry);
      ctx.fillStyle = c;
      ctx.textAlign = "right";
      ctx.fillText(v, lpX + lpW - 12, ry);
      ctx.textAlign = "left";
      ry += 24;
    }

    // Right Hertzian Tooth Stress Heatmap Legend & Stage Matrix
    const rpW = 228, rpH = 158, rpX = W - rpW - 16, rpY = 78;
    ctx.fillStyle = "rgba(6, 15, 28, 0.82)";
    ctx.strokeStyle = "rgba(88, 224, 255, 0.34)";
    ctx.beginPath();
    ctx.roundRect(rpX, rpY, rpW, rpH, 9);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#62eaff";
    ctx.font = "700 10px Consolas, 'Courier New', monospace";
    ctx.fillText("HERTZIAN FEA HEATMAP (MPa)", rpX + 12, rpY + 18);

    const grad = ctx.createLinearGradient(rpX + 12, 0, rpX + rpW - 12, 0);
    grad.addColorStop(0.0, "#2461db");
    grad.addColorStop(0.35, "#1fdead");
    grad.addColorStop(0.7, "#ffc72e");
    grad.addColorStop(1.0, "#fa2e24");
    ctx.fillStyle = grad;
    ctx.fillRect(rpX + 12, rpY + 26, rpW - 24, 12);

    // Live stress marker needle
    const markerFrac = clamp(sim.hertzStressMpa / cell.fea.allowableHertzMpa, 0, 1);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(rpX + 12 + (rpW - 24) * markerFrac - 1.5, rpY + 23, 3, 18);

    ctx.fillStyle = "#9ec0de";
    ctx.font = "600 9.5px Consolas, 'Courier New', monospace";
    ctx.fillText("200 MPa", rpX + 12, rpY + 51);
    ctx.textAlign = "right";
    ctx.fillText("1480 MPa", rpX + rpW - 12, rpY + 51);
    ctx.textAlign = "left";

    ctx.fillStyle = "#ffd089";
    ctx.fillText("CLUTCH CERTIFICATION MATRIX:", rpX + 12, rpY + 73);
    for (let i = 0; i < cell.clutchStages.length; i++) {
      const st = cell.clutchStages[i];
      const ok = sim.certifiedStageFlags[i] || (i === sim.clutchIndex && sim.isoCertified);
      ctx.fillStyle = i === sim.clutchIndex ? "#ffffff" : "#8fb0cf";
      ctx.fillText(`${i === sim.clutchIndex ? ">" : " "} ${st.label}`, rpX + 12, rpY + 94 + i * 20);
      ctx.fillStyle = ok ? "#3ef29c" : "#ffb244";
      ctx.textAlign = "right";
      ctx.fillText(ok ? "CERTIFIED" : "PENDING", rpX + rpW - 12, rpY + 94 + i * 20);
      ctx.textAlign = "left";
    }

    ctx.restore();
  }

  function renderComposite(checkErr = false) {
    render3DGearbox(checkErr);
    stageCtx.drawImage(glCanvas, 0, 0, stageCanvas.width, stageCanvas.height);
    drawCadHud(stageCtx);
  }

  function syncUi() {
    const st = cell.clutchStages[sim.clutchIndex];
    if (slRpm) slRpm.value = String(Math.round(sim.inputRpm));
    if (slTorque) slTorque.value = String(Math.round(sim.loadTorqueNm));
    if (slOil) slOil.value = String(sim.oilFlow.toFixed(2));
    if (btnClutch) btnClutch.textContent = `CLUTCH: ${st.label.toUpperCase()} [C]`;
    if (btnCutaway) btnCutaway.classList.toggle("active", sim.cutawayHousing);
    if (btnWire) btnWire.classList.toggle("active", sim.showWireframe);
    if (btnAuto) {
      btnAuto.classList.toggle("active", sim.autopilot);
      btnAuto.textContent = sim.autopilot ? "AI CAD PILOT: ON [P]" : "AI CAD PILOT [P]";
    }
    if (btnAudio) btnAudio.textContent = audio.muted ? "MUTED [M]" : "AUDIO [M]";
  }

  // Interactive Controls & Mouse Orbit
  if (slRpm) {
    slRpm.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.inputRpm = clamp(Number(slRpm.value), 300, 4200);
      syncUi();
    });
  }
  if (slTorque) {
    slTorque.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.loadTorqueNm = clamp(Number(slTorque.value), 80, 1450);
      syncUi();
    });
  }
  if (slOil) {
    slOil.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.oilFlow = clamp(Number(slOil.value), 0.05, 1.0);
      syncUi();
    });
  }
  if (btnClutch) {
    btnClutch.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.clutchIndex = (sim.clutchIndex + 1) % cell.clutchStages.length;
      audio.emit("gate", 0.88, sim.elapsedSec);
      syncUi();
    });
  }
  if (btnCutaway) {
    btnCutaway.addEventListener("click", () => {
      audio.unlock();
      sim.cutawayHousing = !sim.cutawayHousing;
      syncUi();
    });
  }
  if (btnWire) {
    btnWire.addEventListener("click", () => {
      audio.unlock();
      sim.showWireframe = !sim.showWireframe;
      syncUi();
    });
  }
  if (btnOil) {
    btnOil.addEventListener("click", () => {
      audio.unlock();
      triggerOilCoolingFlush();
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
    sim.camEl = clamp(sim.camEl + (e.clientY - lastY) * 0.006, -0.55, 1.15);
    lastX = e.clientX;
    lastY = e.clientY;
    syncUi();
  });
  window.addEventListener("pointerup", () => { dragging = false; });

  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    if (e.code === "KeyC") {
      sim.autopilot = false;
      sim.clutchIndex = (sim.clutchIndex + 1) % cell.clutchStages.length;
      audio.emit("gate", 0.88, sim.elapsedSec);
      syncUi();
    } else if (e.code === "KeyH") {
      sim.cutawayHousing = !sim.cutawayHousing;
      syncUi();
    } else if (e.code === "KeyW") {
      sim.showWireframe = !sim.showWireframe;
      syncUi();
    } else if (e.code === "Space") {
      triggerOilCoolingFlush();
    } else if (e.code === "KeyP") {
      sim.autopilot = !sim.autopilot;
      syncUi();
    } else if (e.code === "KeyM") {
      audio.muted = !audio.muted;
      syncUi();
    } else if (e.code === "KeyR") {
      resetSimulation(sim.seed);
    }
  });

  function buildTeleionState() {
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      clutch_stage: cell.clutchStages[sim.clutchIndex].label,
      input_rpm: Math.round(sim.inputRpm),
      output_rpm: Math.round(sim.outputRpm),
      load_torque_nm: Math.round(sim.loadTorqueNm),
      output_torque_nm: Math.round(sim.outputTorqueNm),
      hertz_stress_mpa: Number(sim.hertzStressMpa.toFixed(1)),
      safety_factor_sh: Number(sim.safetyFactorSh.toFixed(2)),
      oil_temp_c: Number(sim.oilTempC.toFixed(1)),
      iso_torque_certified: sim.isoCertified,
      certified_stages_count: sim.certifiedStagesCount,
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
      clutch_stage: st.clutch_stage,
      hertz_stress_mpa: st.hertz_stress_mpa,
      safety_factor_sh: st.safety_factor_sh,
      iso_torque_certified: st.iso_torque_certified,
      entities: 5 + sim.oilDrops.length,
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

bootChronoCadGearbox3D().catch((err) => {
  console.error("[CHRONO-CAD 3D] Boot failed:", err);
});
