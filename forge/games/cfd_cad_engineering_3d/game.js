/**
 * AERO-FORGE 3D: Wind Tunnel & Structural FEA Lab (cfd_cad_engineering_3d)
 * Pure WebGL2 (GLSL 300 es) 60 FPS 3D parametric CAD, real-time CFD streamline
 * flow ribbons & vortex wake particles, von Mises / thermal stress heatmap shader,
 * structural overload fracture & kinetic blow-off test, automatic CAD topology
 * reinforcement & pass verification, WebAudio supersonic turbine harmonics,
 * and deterministic AI Lab Autopilot.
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

// 4x4 Column-Major Matrix Helpers for WebGL2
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

class ProceduralAudioLedger {
  constructor(cfg) {
    this.cfg = cfg;
    this.events = [];
    this.lastByType = new Map();
    this.ctx = null;
    this.noiseBuffer = null;
    this.turbineOsc1 = null;
    this.turbineOsc2 = null;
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
      const sr = this.ctx.sampleRate;
      const len = Math.floor(sr * 0.4);
      this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
      const ch = this.noiseBuffer.getChannelData(0);
      let s = 4099;
      for (let i = 0; i < len; i++) {
        s = (s * 16807) % 2147483647;
        ch[i] = (s / 1073741823.5) - 1;
      }
      // Continuous subtle WebAudio turbine harmonic hum
      this.turbineOsc1 = this.ctx.createOscillator();
      this.turbineOsc2 = this.ctx.createOscillator();
      this.turbineGain = this.ctx.createGain();
      this.turbineOsc1.type = "triangle";
      this.turbineOsc2.type = "sine";
      this.turbineOsc1.frequency.value = this.cfg.turbineBaseHz;
      this.turbineOsc2.frequency.value = this.cfg.turbineBaseHz * 1.5;
      this.turbineGain.gain.value = 0.0;
      this.turbineOsc1.connect(this.turbineGain);
      this.turbineOsc2.connect(this.turbineGain);
      this.turbineGain.connect(this.ctx.destination);
      this.turbineOsc1.start();
      this.turbineOsc2.start();
    } catch {
      this.ctx = null;
    }
  }
  updateTurbineHarmonics(mach) {
    if (!this.ctx || !this.turbineGain || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const targetGain = this.muted ? 0.0 : clamp(0.015 + mach * 0.014, 0.0, 0.075);
    const f1 = this.cfg.turbineBaseHz + mach * this.cfg.turbineMachHzScale;
    this.turbineOsc1.frequency.setTargetAtTime(f1, now, 0.06);
    this.turbineOsc2.frequency.setTargetAtTime(f1 * 1.498, now, 0.06);
    this.turbineGain.gain.setTargetAtTime(targetGain, now, 0.08);
  }
  emit(type, intensity, elapsedSec) {
    const t = Number((elapsedSec || 0).toFixed(4));
    const norm = clamp(intensity !== undefined ? intensity : 0.85, 0.05, 1.0);
    const prev = this.lastByType.get(type);
    if (prev !== undefined && t - prev < this.cfg.minEventIntervalSec) return;
    this.lastByType.set(type, t);
    if (this.events.length >= this.cfg.eventCapacity) {
      this.events.shift();
    }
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
      osc.type = patch.wave || "triangle";
      osc.frequency.setValueAtTime(Math.max(20, patch.freqStart), now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, patch.freqEnd), now + dur);
      g.gain.setValueAtTime(Math.max(0.0001, gainVal), now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.01);

      if (patch.noise > 0.01 && this.noiseBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const ng = this.ctx.createGain();
        ng.gain.setValueAtTime(Math.max(0.0001, gainVal * patch.noise), now);
        ng.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.9);
        src.connect(ng);
        ng.connect(this.ctx.destination);
        src.start(now);
        src.stop(now + dur);
      }
    } catch {
      // Headless safe fallback
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

// Procedural 3D Parametric CAD Element Builder
// Each CAD element is an oriented 3D beam/strut/plate with local vertices, normals, wireframe edges,
// stress leverage metadata, and optional fracture/reinforcement behavior.
class CadMeshBuilder {
  constructor() {
    this.elements = [];
  }

  addStrut(p0, p1, radiusA, radiusB, sides, opts = {}) {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-5) return;
    const ux = dx / len, uy = dy / len, uz = dz / len;
    let refX = 0, refY = 1, refZ = 0;
    if (Math.abs(uy) > 0.92) { refX = 1; refY = 0; refZ = 0; }
    let vx = uy * refZ - uz * refY;
    let vy = uz * refX - ux * refZ;
    let vz = ux * refY - uy * refX;
    const vlen = Math.hypot(vx, vy, vz) || 1;
    vx /= vlen; vy /= vlen; vz /= vlen;
    const wx = uy * vz - uz * vy;
    const wy = uz * vx - ux * vz;
    const wz = ux * vy - uy * vx;

    const tris = [];
    const lines = [];
    const ring0 = [];
    const ring1 = [];
    for (let i = 0; i < sides; i++) {
      const ang = (i / sides) * Math.PI * 2;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const nx = vx * ca + wx * sa;
      const ny = vy * ca + wy * sa;
      const nz = vz * ca + wz * sa;
      ring0.push({
        p: [p0[0] + nx * radiusA, p0[1] + ny * radiusA, p0[2] + nz * radiusA],
        n: [nx, ny, nz]
      });
      ring1.push({
        p: [p1[0] + nx * radiusB, p1[1] + ny * radiusB, p1[2] + nz * radiusB],
        n: [nx, ny, nz]
      });
    }

    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const a0 = ring0[i], b0 = ring0[j];
      const a1 = ring1[i], b1 = ring1[j];
      tris.push(a0, b0, b1, a0, b1, a1);
      lines.push(a0.p, a1.p, a0.p, b0.p, a1.p, b1.p);
      // End caps
      tris.push(
        { p: p0, n: [-ux, -uy, -uz] },
        { p: b0.p, n: [-ux, -uy, -uz] },
        { p: a0.p, n: [-ux, -uy, -uz] }
      );
      tris.push(
        { p: p1, n: [ux, uy, uz] },
        { p: a1.p, n: [ux, uy, uz] },
        { p: b1.p, n: [ux, uy, uz] }
      );
    }

    const cx = 0.5 * (p0[0] + p1[0]);
    const cy = 0.5 * (p0[1] + p1[1]);
    const cz = 0.5 * (p0[2] + p1[2]);

    this.elements.push({
      center: [cx, cy, cz],
      tris,
      lines,
      stressWeight: opts.stressWeight !== undefined ? opts.stressWeight : 1.0,
      thermalWeight: opts.thermalWeight !== undefined ? opts.thermalWeight : 1.0,
      isReinforcement: Boolean(opts.isReinforcement),
      canFracture: Boolean(opts.canFracture),
      spinAxis: opts.spinAxis || null,
      spinOrigin: opts.spinOrigin || [0, 0, 0],
      spinSpeed: opts.spinSpeed || 0,
      fractured: false,
      offset: [0, 0, 0],
      vel: [0, 0, 0],
      rot: [0, 0, 0],
      angVel: [0, 0, 0]
    });
  }

  addQuadPlate(p0, p1, p2, p3, thickness, opts = {}) {
    // Compute face normal
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p3[0] - p0[0], e2y = p3[1] - p0[1], e2z = p3[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const h = thickness * 0.5;

    const top = [p0, p1, p2, p3].map((p) => [p[0] + nx * h, p[1] + ny * h, p[2] + nz * h]);
    const bot = [p0, p1, p2, p3].map((p) => [p[0] - nx * h, p[1] - ny * h, p[2] - nz * h]);
    const tris = [];
    const lines = [];

    // Top & bottom
    const nTop = [nx, ny, nz], nBot = [-nx, -ny, -nz];
    tris.push(
      { p: top[0], n: nTop }, { p: top[1], n: nTop }, { p: top[2], n: nTop },
      { p: top[0], n: nTop }, { p: top[2], n: nTop }, { p: top[3], n: nTop },
      { p: bot[0], n: nBot }, { p: bot[2], n: nBot }, { p: bot[1], n: nBot },
      { p: bot[0], n: nBot }, { p: bot[3], n: nBot }, { p: bot[2], n: nBot }
    );
    // 4 sides
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      const sx = top[j][0] - top[i][0], sy = top[j][1] - top[i][1], sz = top[j][2] - top[i][2];
      let snx = sy * nz - sz * ny, sny = sz * nx - sx * nz, snz = sx * ny - sy * nx;
      const sl = Math.hypot(snx, sny, snz) || 1;
      snx /= sl; sny /= sl; snz /= sl;
      const sn = [snx, sny, snz];
      tris.push(
        { p: bot[i], n: sn }, { p: top[i], n: sn }, { p: top[j], n: sn },
        { p: bot[i], n: sn }, { p: top[j], n: sn }, { p: bot[j], n: sn }
      );
      lines.push(top[i], top[j], bot[i], bot[j], top[i], bot[i]);
    }

    const cx = 0.25 * (p0[0] + p1[0] + p2[0] + p3[0]);
    const cy = 0.25 * (p0[1] + p1[1] + p2[1] + p3[1]);
    const cz = 0.25 * (p0[2] + p1[2] + p2[2] + p3[2]);

    this.elements.push({
      center: [cx, cy, cz],
      tris,
      lines,
      stressWeight: opts.stressWeight !== undefined ? opts.stressWeight : 1.0,
      thermalWeight: opts.thermalWeight !== undefined ? opts.thermalWeight : 1.0,
      isReinforcement: Boolean(opts.isReinforcement),
      canFracture: Boolean(opts.canFracture),
      spinAxis: opts.spinAxis || null,
      spinOrigin: opts.spinOrigin || [0, 0, 0],
      spinSpeed: opts.spinSpeed || 0,
      fractured: false,
      offset: [0, 0, 0],
      vel: [0, 0, 0],
      rot: [0, 0, 0],
      angVel: [0, 0, 0]
    });
  }
}

function buildRigGeometry(rigIndex) {
  const b = new CadMeshBuilder();

  if (rigIndex === 0) {
    // RIG 1: TWIN-SPIRE TRUSS BRIDGE (Span along Z, wind along +X)
    const towerZ = [-1.45, 1.45];
    for (const tz of towerZ) {
      // Twin A-frame suspension tower legs
      b.addStrut([-0.52, -2.15, tz - 0.24], [-0.18, 1.95, tz - 0.08], 0.12, 0.075, 6, { stressWeight: 0.92 });
      b.addStrut([0.52, -2.15, tz - 0.24], [0.18, 1.95, tz - 0.08], 0.12, 0.075, 6, { stressWeight: 0.88 });
      b.addStrut([-0.52, -2.15, tz + 0.24], [-0.18, 1.95, tz + 0.08], 0.12, 0.075, 6, { stressWeight: 0.92 });
      b.addStrut([0.52, -2.15, tz + 0.24], [0.18, 1.95, tz + 0.08], 0.12, 0.075, 6, { stressWeight: 0.88 });
      // Tower spire finial & cross-portals
      b.addStrut([0, 1.95, tz], [0, 2.55, tz], 0.09, 0.02, 6, { stressWeight: 1.15 });
      for (const py of [-1.2, -0.25, 0.75, 1.65]) {
        const w = lerp(0.48, 0.2, (py + 2.15) / 4.1);
        b.addStrut([-w, py, tz - 0.16], [w, py, tz - 0.16], 0.055, 0.055, 5, { stressWeight: 1.05 });
        b.addStrut([-w, py, tz + 0.16], [w, py, tz + 0.16], 0.055, 0.055, 5, { stressWeight: 1.05 });
      }
      // Concrete-titanium pier base
      b.addStrut([0, -2.24, tz], [0, -1.85, tz], 0.62, 0.54, 8, { stressWeight: 0.45 });
    }

    // Aerodynamic Orthotropic Deck Box-Girder Segments + Warren Truss Lattice
    const segs = 10;
    const zMin = -2.85, zMax = 2.85;
    const deckY = -0.32;
    for (let i = 0; i < segs; i++) {
      const z0 = lerp(zMin, zMax, i / segs);
      const z1 = lerp(zMin, zMax, (i + 1) / segs);
      const midSpanFactor = 1.0 - Math.abs((i + 0.5) / segs - 0.5) * 1.4;
      const sw = 0.82 + 0.58 * midSpanFactor;
      const isCenterWindward = i >= 3 && i <= 6;

      // Main deck roadway plate
      b.addQuadPlate(
        [-0.58, deckY, z0], [0.58, deckY, z0],
        [0.58, deckY, z1], [-0.58, deckY, z1],
        0.07,
        { stressWeight: sw, thermalWeight: 1.1 }
      );
      // Windward aerodynamic nose fairing (sacrificial fracture panels at mid-span!)
      b.addQuadPlate(
        [-0.82, deckY - 0.14, z0], [-0.56, deckY + 0.05, z0],
        [-0.56, deckY + 0.05, z1], [-0.82, deckY - 0.14, z1],
        0.045,
        { stressWeight: sw * 1.24, canFracture: isCenterWindward }
      );
      // Lower truss chords & diagonal Warren struts
      b.addStrut([-0.52, deckY - 0.42, z0], [-0.52, deckY - 0.42, z1], 0.042, 0.042, 5, { stressWeight: sw * 1.1 });
      b.addStrut([0.52, deckY - 0.42, z0], [0.52, deckY - 0.42, z1], 0.042, 0.042, 5, { stressWeight: sw * 1.02 });
      b.addStrut([-0.52, deckY, z0], [-0.52, deckY - 0.42, z1], 0.036, 0.036, 5, {
        stressWeight: sw * 1.26,
        canFracture: i === 4 || i === 5
      });
      b.addStrut([0.52, deckY - 0.42, z0], [0.52, deckY, z1], 0.036, 0.036, 5, { stressWeight: sw * 1.05 });

      // Catenary suspension cables & vertical hangers
      const cat0 = 0.05 + 1.85 * Math.pow((Math.abs(z0) - 0.0) / 1.55, 2) * (Math.abs(z0) <= 1.45 ? 0.52 : 0.35);
      const cat1 = 0.05 + 1.85 * Math.pow((Math.abs(z1) - 0.0) / 1.55, 2) * (Math.abs(z1) <= 1.45 ? 0.52 : 0.35);
      const cy0 = clamp(deckY + 0.42 + (Math.abs(z0) < 1.45 ? 1.55 * Math.pow(z0 / 1.45, 2) : 1.55 * Math.pow((2.95 - Math.abs(z0)) / 1.5, 1.3)), deckY + 0.35, 1.96);
      const cy1 = clamp(deckY + 0.42 + (Math.abs(z1) < 1.45 ? 1.55 * Math.pow(z1 / 1.45, 2) : 1.55 * Math.pow((2.95 - Math.abs(z1)) / 1.5, 1.3)), deckY + 0.35, 1.96);
      void cat0; void cat1;
      for (const cxSide of [-0.46, 0.46]) {
        b.addStrut([cxSide, cy0, z0], [cxSide, cy1, z1], 0.035, 0.035, 5, { stressWeight: 1.12 });
        b.addStrut([cxSide, deckY, z0], [cxSide, cy0, z0], 0.022, 0.022, 4, { stressWeight: 1.08 });
      }
    }

    // AUTO-CAD TOPOLOGY REINFORCEMENT ASSEMBLY (Titanium arch ribs, diagonal stay cables & wind-fairing spine)
    for (let i = 0; i < 6; i++) {
      const z0 = lerp(-1.45, 1.45, i / 6);
      const z1 = lerp(-1.45, 1.45, (i + 1) / 6);
      const a0 = -0.32 + 0.95 * Math.cos(((z0) / 1.55) * Math.PI * 0.5);
      const a1 = -0.32 + 0.95 * Math.cos(((z1) / 1.55) * Math.PI * 0.5);
      b.addStrut([-0.68, a0, z0], [-0.68, a1, z1], 0.06, 0.06, 6, { isReinforcement: true, stressWeight: 0.72 });
      b.addStrut([0.68, a0, z0], [0.68, a1, z1], 0.06, 0.06, 6, { isReinforcement: true, stressWeight: 0.68 });
      b.addStrut([-0.68, a0, z0], [0.68, a1, z1], 0.042, 0.042, 5, { isReinforcement: true, stressWeight: 0.75 });
      b.addStrut([-0.68, a0, z0], [-0.54, deckY - 0.38, z0], 0.045, 0.045, 5, { isReinforcement: true, stressWeight: 0.7 });
    }
    for (const tz of towerZ) {
      for (const targetZ of [-0.55, 0.0, 0.55]) {
        b.addStrut([-0.22, 1.88, tz], [-0.56, deckY, targetZ], 0.032, 0.032, 5, { isReinforcement: true, stressWeight: 0.78 });
        b.addStrut([0.22, 1.88, tz], [0.56, deckY, targetZ], 0.032, 0.032, 5, { isReinforcement: true, stressWeight: 0.74 });
      }
    }
  } else if (rigIndex === 1) {
    // RIG 2: SWEPT-DELTA TURBINE WING (Hypersonic cranked-delta wing + spinning under-wing turbofan nacelle)
    // Central fuselage spine
    b.addStrut([-2.15, 0.08, 0], [2.25, 0.02, 0], 0.16, 0.38, 10, { stressWeight: 0.85, thermalWeight: 1.15 });
    b.addStrut([-2.75, 0.04, 0], [-2.15, 0.08, 0], 0.02, 0.16, 8, { stressWeight: 1.32, thermalWeight: 1.45 });

    // Port & Starboard swept delta wing panels & internal NACA spar ribs
    for (const side of [-1, 1]) {
      const spanSteps = 6;
      for (let s = 0; s < spanSteps; s++) {
        const f0 = s / spanSteps;
        const f1 = (s + 1) / spanSteps;
        const z0 = side * lerp(0.32, 2.75, f0);
        const z1 = side * lerp(0.32, 2.75, f1);
        const leX0 = lerp(-1.85, 1.15, f0);
        const leX1 = lerp(-1.85, 1.15, f1);
        const teX0 = lerp(2.05, 2.28, f0);
        const teX1 = lerp(2.05, 2.28, f1);
        const y0 = lerp(0.06, -0.14, f0);
        const y1 = lerp(0.06, -0.14, f1);
        const midX0 = lerp(leX0, teX0, 0.42);
        const midX1 = lerp(leX1, teX1, 0.42);
        const camber0 = lerp(0.16, 0.05, f0);
        const camber1 = lerp(0.16, 0.05, f1);
        const wingStress = 0.84 + 0.62 * f1;
        const outerTip = s >= 4;

        // Forward leading-edge thermal compression ramp
        b.addQuadPlate(
          [leX0, y0, z0], [midX0, y0 + camber0, z0],
          [midX1, y1 + camber1, z1], [leX1, y1, z1],
          0.055,
          { stressWeight: wingStress * 1.18, thermalWeight: 1.4, canFracture: outerTip }
        );
        // Aft control surface / trailing deck
        b.addQuadPlate(
          [midX0, y0 + camber0, z0], [teX0, y0 - 0.02, z0],
          [teX1, y1 - 0.02, z1], [midX1, y1 + camber1, z1],
          0.048,
          { stressWeight: wingStress * 0.96, canFracture: s === 5 }
        );
        // Internal structural chord rib & leading-edge spar tube
        b.addStrut([leX0, y0, z0], [leX1, y1, z1], 0.058, 0.042, 6, {
          stressWeight: wingStress * 1.25,
          thermalWeight: 1.5,
          canFracture: s === 5
        });
        b.addStrut([leX1, y1, z1], [teX1, y1 - 0.02, z1], 0.036, 0.032, 5, { stressWeight: wingStress });
      }

      // Canted twin vertical tail stabilizers
      b.addQuadPlate(
        [1.05, 0.22, side * 0.52], [2.15, 0.18, side * 0.52],
        [2.35, 1.18, side * 0.88], [1.62, 1.22, side * 0.88],
        0.045,
        { stressWeight: 1.12, thermalWeight: 1.1 }
      );
    }

    // Under-wing High-Bypass Supersonic Turbofan Nacelle + Spinning Compressor Rotor Blades
    const nacY = -0.58;
    const ringSegs = 12;
    for (let i = 0; i < ringSegs; i++) {
      const a0 = (i / ringSegs) * Math.PI * 2;
      const a1 = ((i + 1) / ringSegs) * Math.PI * 2;
      const rIn = 0.46, rOut = 0.52;
      b.addQuadPlate(
        [-0.75, nacY + Math.sin(a0) * rIn, Math.cos(a0) * rIn],
        [0.95, nacY + Math.sin(a0) * rOut, Math.cos(a0) * rOut],
        [0.95, nacY + Math.sin(a1) * rOut, Math.cos(a1) * rOut],
        [-0.75, nacY + Math.sin(a1) * rIn, Math.cos(a1) * rIn],
        0.042,
        { stressWeight: 1.05, thermalWeight: 1.35 }
      );
    }
    // Spinning titanium compressor blades inside nacelle
    const bladeCount = 8;
    for (let i = 0; i < bladeCount; i++) {
      const ang = (i / bladeCount) * Math.PI * 2;
      const tipY = nacY + Math.sin(ang) * 0.43;
      const tipZ = Math.cos(ang) * 0.43;
      b.addStrut([-0.62, nacY, 0], [-0.54, tipY, tipZ], 0.055, 0.035, 4, {
        stressWeight: 1.22,
        thermalWeight: 1.3,
        spinAxis: "x",
        spinOrigin: [-0.58, nacY, 0],
        spinSpeed: 16.0
      });
    }
    // Test tunnel sting mount pylon
    b.addStrut([0.45, -2.22, 0], [0.15, -0.95, 0], 0.24, 0.15, 8, { stressWeight: 0.62 });

    // AUTO-CAD REINFORCEMENT: Exoskeletal titanium wing-box spar lattice + wingtip strake gussets
    for (const side of [-1, 1]) {
      b.addStrut([-1.65, 0.18, side * 0.35], [1.22, 0.02, side * 2.68], 0.068, 0.05, 6, {
        isReinforcement: true,
        stressWeight: 0.74
      });
      b.addStrut([0.25, 0.26, side * 0.32], [1.75, -0.02, side * 2.62], 0.062, 0.046, 6, {
        isReinforcement: true,
        stressWeight: 0.7
      });
      // Wingtip supersonic compression winglet
      b.addQuadPlate(
        [1.1, -0.14, side * 2.74], [2.25, -0.14, side * 2.74],
        [2.38, 0.56, side * 2.92], [1.58, 0.58, side * 2.92],
        0.052,
        { isReinforcement: true, stressWeight: 0.76 }
      );
      // Dorsal fuselage-to-wing load-transfer brace
      b.addStrut([0.0, 0.44, 0], [0.85, 0.08, side * 1.65], 0.054, 0.044, 6, {
        isReinforcement: true,
        stressWeight: 0.68
      });
    }
  } else {
    // RIG 3: ORBITAL HEX REACTOR FRAME (Geodesic hexagonal tokamak containment frame + spinning magnetic pinch rotor)
    const hexSides = 6;
    const outerR = 1.92;
    const innerR = 0.86;

    // Front & Aft Hexagonal Containment Torus Rings + Axial Tie-Beams
    for (let i = 0; i < hexSides; i++) {
      const a0 = (i / hexSides) * Math.PI * 2 + Math.PI / 6;
      const a1 = ((i + 1) / hexSides) * Math.PI * 2 + Math.PI / 6;
      const y0 = Math.sin(a0) * outerR, z0 = Math.cos(a0) * outerR;
      const y1 = Math.sin(a1) * outerR, z1 = Math.cos(a1) * outerR;

      // Forward windward hex ring (high dynamic & thermal stress!)
      b.addStrut([-0.88, y0, z0], [-0.88, y1, z1], 0.105, 0.105, 6, {
        stressWeight: 1.24,
        thermalWeight: 1.38
      });
      // Aft hex ring
      b.addStrut([0.92, y0, z0], [0.92, y1, z1], 0.105, 0.105, 6, {
        stressWeight: 0.96,
        thermalWeight: 1.15
      });
      // Axial longerons & X-truss shear panels (sacrificial outer heat-shield tiles!)
      b.addStrut([-0.88, y0, z0], [0.92, y0, z0], 0.088, 0.088, 6, { stressWeight: 1.12 });
      b.addStrut([-0.88, y0, z0], [0.92, y1, z1], 0.048, 0.048, 5, {
        stressWeight: 1.28,
        canFracture: i === 1 || i === 4
      });
      // Outer ablative thermal shield plates on exposed flanks
      const ym = 0.5 * (y0 + y1), zm = 0.5 * (z0 + z1);
      if (i === 0 || i === 2 || i === 3 || i === 5) {
        b.addQuadPlate(
          [-0.82, y0 * 1.04, z0 * 1.04], [0.82, y0 * 1.04, z0 * 1.04],
          [0.82, y1 * 1.04, z1 * 1.04], [-0.82, y1 * 1.04, z1 * 1.04],
          0.042,
          { stressWeight: 1.34, thermalWeight: 1.48, canFracture: true }
        );
      }
      void ym; void zm;

      // 6 Radial Cryo-Coolant Manifolds connecting outer hex to central tokamak plasma core
      const iy0 = Math.sin(a0) * innerR, iz0 = Math.cos(a0) * innerR;
      b.addStrut([-0.35, iy0, iz0], [-0.72, y0, z0], 0.072, 0.058, 6, {
        stressWeight: 1.18,
        thermalWeight: 1.35
      });
      b.addStrut([0.35, iy0, iz0], [0.72, y0, z0], 0.072, 0.058, 6, {
        stressWeight: 1.04,
        thermalWeight: 1.22
      });
    }

    // Central Tokamak Plasma Core Vessel + Spinning Magnetic Pinch Ring
    b.addStrut([-1.25, 0, 0], [1.32, 0, 0], 0.52, 0.46, 12, {
      stressWeight: 1.15,
      thermalWeight: 1.55
    });
    for (let i = 0; i < 8; i++) {
      const a0 = (i / 8) * Math.PI * 2;
      const a1 = ((i + 1) / 8) * Math.PI * 2;
      const pr = 1.12;
      b.addStrut(
        [0.0, Math.sin(a0) * pr, Math.cos(a0) * pr],
        [0.0, Math.sin(a1) * pr, Math.cos(a1) * pr],
        0.058,
        0.058,
        5,
        {
          stressWeight: 1.16,
          thermalWeight: 1.3,
          spinAxis: "x",
          spinOrigin: [0, 0, 0],
          spinSpeed: 5.5
        }
      );
    }

    // Dual floor pedestal gimbals
    b.addStrut([-0.45, -2.22, -1.05], [-0.35, -1.55, -0.88], 0.16, 0.12, 6, { stressWeight: 0.65 });
    b.addStrut([0.45, -2.22, 1.05], [0.35, -1.55, 0.88], 0.16, 0.12, 6, { stressWeight: 0.65 });

    // AUTO-CAD REINFORCEMENT: Geodesic forward bow shock ring + 6 conical thrust-vectoring braces
    const bowR = 1.32;
    for (let i = 0; i < hexSides; i++) {
      const a0 = (i / hexSides) * Math.PI * 2 + Math.PI / 6;
      const a1 = ((i + 1) / hexSides) * Math.PI * 2 + Math.PI / 6;
      const by0 = Math.sin(a0) * bowR, bz0 = Math.cos(a0) * bowR;
      const by1 = Math.sin(a1) * bowR, bz1 = Math.cos(a1) * bowR;
      const oy0 = Math.sin(a0) * (outerR * 1.05), oz0 = Math.cos(a0) * (outerR * 1.05);
      const oy1 = Math.sin(a1) * (outerR * 1.05), oz1 = Math.cos(a1) * (outerR * 1.05);

      b.addStrut([-1.58, by0, bz0], [-1.58, by1, bz1], 0.075, 0.075, 6, {
        isReinforcement: true,
        stressWeight: 0.72
      });
      b.addStrut([-1.58, by0, bz0], [-0.88, oy0, oz0], 0.068, 0.068, 6, {
        isReinforcement: true,
        stressWeight: 0.75
      });
      b.addStrut([-0.88, oy0, oz0], [0.92, oy0, oz0], 0.072, 0.072, 6, {
        isReinforcement: true,
        stressWeight: 0.68
      });
      b.addStrut([0.92, oy0, oz0], [-0.88, oy1, oz1], 0.056, 0.056, 5, {
        isReinforcement: true,
        stressWeight: 0.7
      });
    }
  }

  return b.elements;
}

// Rotate point around X/Y/Z Euler or single axis
function transformPoint(p, center, offset, rot, spinAxis, spinOrigin, spinAngle) {
  let x = p[0], y = p[1], z = p[2];
  if (spinAxis === "x" && spinAngle !== 0) {
    const dy = y - spinOrigin[1], dz = z - spinOrigin[2];
    const c = Math.cos(spinAngle), s = Math.sin(spinAngle);
    y = spinOrigin[1] + dy * c - dz * s;
    z = spinOrigin[2] + dy * s + dz * c;
  }
  if (rot[0] !== 0 || rot[1] !== 0 || rot[2] !== 0) {
    let lx = x - center[0], ly = y - center[1], lz = z - center[2];
    const cx = Math.cos(rot[0]), sx = Math.sin(rot[0]);
    const cy = Math.cos(rot[1]), sy = Math.sin(rot[1]);
    let ty = ly * cx - lz * sx, tz = ly * sx + lz * cx;
    ly = ty; lz = tz;
    let tx = lx * cy + lz * sy;
    lz = -lx * sy + lz * cy;
    lx = tx;
    x = center[0] + lx;
    y = center[1] + ly;
    z = center[2] + lz;
  }
  return [x + offset[0], y + offset[1], z + offset[2]];
}

function transformNormal(n, rot, spinAxis, spinAngle) {
  let x = n[0], y = n[1], z = n[2];
  if (spinAxis === "x" && spinAngle !== 0) {
    const c = Math.cos(spinAngle), s = Math.sin(spinAngle);
    const ny = y * c - z * s, nz = y * s + z * c;
    y = ny; z = nz;
  }
  if (rot[0] !== 0 || rot[1] !== 0) {
    const cx = Math.cos(rot[0]), sx = Math.sin(rot[0]);
    const cy = Math.cos(rot[1]), sy = Math.sin(rot[1]);
    const ty = y * cx - z * sx, tz = y * sx + z * cx;
    y = ty; z = tz;
    const tx = x * cy + z * sy;
    z = -x * sy + z * cy;
    x = tx;
  }
  return [x, y, z];
}

// WebGL2 Shaders (GLSL 300 es)
const CAD_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in float a_stress;
layout(location = 3) in float a_reinforce;

uniform mat4 u_viewProj;
out vec3 v_worldPos;
out vec3 v_normal;
out float v_stress;
out float v_reinforce;

void main() {
  v_worldPos = a_pos;
  v_normal = a_normal;
  v_stress = a_stress;
  v_reinforce = a_reinforce;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
}
`;

const CAD_FS = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_normal;
in float v_stress;
in float v_reinforce;

uniform vec3 u_camPos;
uniform float u_alpha;
uniform float u_time;

out vec4 fragColor;

// 6-stop Aerospace FEA von Mises / Thermal Stress Heatmap:
// Cool Cobalt -> Cyan-Teal -> Emerald -> Solar Amber -> Crimson -> White-Hot Yield
vec3 feaHeatmap(float s) {
  float t = clamp(s, 0.0, 1.08);
  vec3 c0 = vec3(0.08, 0.30, 0.88); // 0.00 Cobalt
  vec3 c1 = vec3(0.06, 0.78, 0.94); // 0.24 Cyan
  vec3 c2 = vec3(0.11, 0.88, 0.48); // 0.48 Emerald
  vec3 c3 = vec3(1.00, 0.71, 0.12); // 0.72 Amber
  vec3 c4 = vec3(1.00, 0.21, 0.13); // 0.90 Crimson
  vec3 c5 = vec3(1.00, 0.97, 0.86); // 1.02 White-hot

  if (t < 0.24) return mix(c0, c1, t / 0.24);
  if (t < 0.48) return mix(c1, c2, (t - 0.24) / 0.24);
  if (t < 0.72) return mix(c2, c3, (t - 0.48) / 0.24);
  if (t < 0.90) return mix(c3, c4, (t - 0.72) / 0.18);
  return mix(c4, c5, clamp((t - 0.90) / 0.14, 0.0, 1.0));
}

void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);

  // Three-point engineering test-chamber lighting
  vec3 L1 = normalize(vec3(-0.48, 0.78, 0.40));
  vec3 L2 = normalize(vec3(0.65, 0.32, -0.68));
  float ndl1 = max(dot(N, L1), 0.0);
  float ndl2 = max(dot(N, L2), 0.0);

  vec3 baseHeat = feaHeatmap(v_stress);

  // Reinforcement titanium-gold-cyan sheen highlight
  if (v_reinforce > 0.5) {
    vec3 reinfTint = mix(vec3(0.22, 0.92, 1.0), vec3(1.0, 0.82, 0.34), 0.38);
    baseHeat = mix(baseHeat, reinfTint, 0.45);
  }

  // Subtle FEA stress isoline contours
  float iso = abs(fract(v_stress * 10.0) - 0.5) * 2.0;
  float isoLine = 1.0 - smoothstep(0.0, 0.11, iso);

  vec3 H1 = normalize(L1 + V);
  float spec = pow(max(dot(N, H1), 0.0), 36.0) * 0.55;
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  vec3 lit = baseHeat * (0.36 + 0.62 * ndl1 + 0.26 * ndl2);
  lit += vec3(0.85, 0.95, 1.0) * spec;
  lit += mix(baseHeat, vec3(0.45, 0.94, 1.0), 0.55) * fresnel * 0.38;
  lit += vec3(0.95, 0.98, 1.0) * isoLine * 0.09;

  // Thermal emissive bloom on critical load zones (> 0.78)
  float hot = smoothstep(0.76, 1.02, v_stress);
  float pulse = 0.92 + 0.08 * sin(u_time * 16.0);
  lit += vec3(1.0, 0.52, 0.18) * hot * 0.58 * pulse;

  fragColor = vec4(lit, u_alpha);
}
`;

const FLOW_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec4 a_color;

uniform mat4 u_viewProj;
uniform float u_pointSize;
out vec4 v_color;

void main() {
  v_color = a_color;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
  gl_PointSize = u_pointSize / max(1.2, gl_Position.w * 0.16);
}
`;

const FLOW_FS = `#version 300 es
precision highp float;
in vec4 v_color;
uniform int u_isPoint;
out vec4 fragColor;

void main() {
  if (u_isPoint == 1) {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(uv, uv);
    if (r2 > 1.0) discard;
    float glow = exp(-r2 * 2.6);
    fragColor = vec4(v_color.rgb * (0.8 + 0.6 * glow), v_color.a * glow);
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

class AeroForgeRenderer {
  constructor(canvas, cell) {
    this.canvas = canvas;
    this.cell = cell;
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

    this.cadProg = compileProgram(gl, CAD_VS, CAD_FS);
    this.flowProg = compileProgram(gl, FLOW_VS, FLOW_FS);

    this.uCad = {
      viewProj: gl.getUniformLocation(this.cadProg, "u_viewProj"),
      camPos: gl.getUniformLocation(this.cadProg, "u_camPos"),
      alpha: gl.getUniformLocation(this.cadProg, "u_alpha"),
      time: gl.getUniformLocation(this.cadProg, "u_time")
    };
    this.uFlow = {
      viewProj: gl.getUniformLocation(this.flowProg, "u_viewProj"),
      pointSize: gl.getUniformLocation(this.flowProg, "u_pointSize"),
      isPoint: gl.getUniformLocation(this.flowProg, "u_isPoint")
    };

    // Static Wind Tunnel Test Chamber Lines VAO
    this.chamberVao = gl.createVertexArray();
    this.chamberBuf = gl.createBuffer();
    this.chamberVertCount = 0;
    this._buildChamberLines();

    // Dynamic CAD Solid Triangle Mesh VAO (stride 8 floats: pos3, norm3, stress1, reinforce1)
    this.cadVao = gl.createVertexArray();
    this.cadBuf = gl.createBuffer();
    gl.bindVertexArray(this.cadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 32, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 32, 28);

    // Dynamic Flow Ribbon / Wireframe / Vortex Particle VAO (stride 7 floats: pos3, rgba4)
    this.flowVao = gl.createVertexArray();
    this.flowBuf = gl.createBuffer();
    gl.bindVertexArray(this.flowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.flowBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);

    // Preallocate scratch typed arrays
    this.cadScratch = new Float32Array(220000);
    this.wireScratch = new Float32Array(160000);
    this.ribbonScratch = new Float32Array(180000);
    this.particleScratch = new Float32Array(20000);
  }

  _buildChamberLines() {
    const ch = this.cell.chamber;
    const data = [];
    const pushLine = (x0, y0, z0, x1, y1, z1, r, g, b, a) => {
      data.push(x0, y0, z0, r, g, b, a, x1, y1, z1, r, g, b, a);
    };

    // Calibration floor CAD blueprint grid
    const y = ch.floorY;
    const step = ch.gridSpacing;
    for (let x = -ch.halfLengthX; x <= ch.halfLengthX + 0.01; x += step) {
      const major = Math.abs(Math.round(x / step) % 4) === 0;
      const a = major ? 0.36 : 0.16;
      pushLine(x, y, -ch.halfWidthZ, x, y, ch.halfWidthZ, 0.18, 0.68, 0.96, a);
    }
    for (let z = -ch.halfWidthZ; z <= ch.halfWidthZ + 0.01; z += step) {
      const major = Math.abs(Math.round(z / step) % 3) === 0;
      const a = major ? 0.36 : 0.16;
      pushLine(-ch.halfLengthX, y, z, ch.halfLengthX, y, z, 0.18, 0.68, 0.96, a);
    }

    // Wind tunnel test-section arch ribs & overhead LED guide rails
    for (let i = 0; i < ch.archCount; i++) {
      const ax = lerp(-ch.halfLengthX + 1.1, ch.halfLengthX - 1.1, i / Math.max(1, ch.archCount - 1));
      const segs = 16;
      for (let s = 0; s < segs; s++) {
        const a0 = lerp(0, Math.PI, s / segs);
        const a1 = lerp(0, Math.PI, (s + 1) / segs);
        const z0 = Math.cos(a0) * ch.halfWidthZ;
        const y0 = lerp(ch.floorY, ch.ceilingY, Math.sin(a0));
        const z1 = Math.cos(a1) * ch.halfWidthZ;
        const y1 = lerp(ch.floorY, ch.ceilingY, Math.sin(a1));
        pushLine(ax, y0, z0, ax, y1, z1, 0.22, 0.56, 0.88, 0.24);
      }
    }

    // Supersonic intake honeycomb turbine nozzle ring at -X
    const ix = -ch.halfLengthX + 0.6;
    const rSegs = 28;
    for (let s = 0; s < rSegs; s++) {
      const a0 = (s / rSegs) * Math.PI * 2;
      const a1 = ((s + 1) / rSegs) * Math.PI * 2;
      const cy = 0.55;
      pushLine(
        ix, cy + Math.sin(a0) * ch.intakeRadius, Math.cos(a0) * ch.intakeRadius,
        ix, cy + Math.sin(a1) * ch.intakeRadius, Math.cos(a1) * ch.intakeRadius,
        0.25, 0.88, 1.0, 0.45
      );
      if (s % 2 === 0) {
        pushLine(
          ix, cy, 0,
          ix, cy + Math.sin(a0) * ch.intakeRadius, Math.cos(a0) * ch.intakeRadius,
          0.18, 0.65, 0.92, 0.22
        );
      }
    }

    const arr = new Float32Array(data);
    this.chamberVertCount = arr.length / 7;
    const gl = this.gl;
    gl.bindVertexArray(this.chamberVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.chamberBuf);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
  }

  render(state, checkGlError) {
    const gl = this.gl;
    let draws = 0;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    // Rich lit aerospace wind-tunnel navy background (never pitch black!)
    gl.clearColor(0.042, 0.082, 0.155, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    // 1. Chamber Blueprint Grid & Arch Ribs
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.flowProg);
    gl.uniformMatrix4fv(this.uFlow.viewProj, false, state.viewProj);
    gl.uniform1f(this.uFlow.pointSize, 1.0);
    gl.uniform1i(this.uFlow.isPoint, 0);
    gl.bindVertexArray(this.chamberVao);
    gl.drawArrays(gl.LINES, 0, this.chamberVertCount);
    draws++;

    // 2. 3D Parametric CAD Solid Mesh with FEA von Mises / Thermal Stress Shader
    if (state.cadVertCount > 0) {
      gl.useProgram(this.cadProg);
      gl.uniformMatrix4fv(this.uCad.viewProj, false, state.viewProj);
      gl.uniform3fv(this.uCad.camPos, state.camPos);
      gl.uniform1f(this.uCad.alpha, state.xray ? 0.56 : 1.0);
      gl.uniform1f(this.uCad.time, state.elapsedSec);

      if (state.xray) {
        gl.depthMask(false);
      } else {
        gl.depthMask(true);
      }
      gl.bindVertexArray(this.cadVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cadBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.cadScratch.subarray(0, state.cadVertCount * 8), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, state.cadVertCount);
      gl.depthMask(true);
      draws++;
    }

    // 3. CAD X-Ray / Structural Edge Wireframe Overlay
    if (state.wireVertCount > 0) {
      gl.useProgram(this.flowProg);
      gl.uniformMatrix4fv(this.uFlow.viewProj, false, state.viewProj);
      gl.uniform1i(this.uFlow.isPoint, 0);
      gl.bindVertexArray(this.flowVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.flowBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.wireScratch.subarray(0, state.wireVertCount * 7), gl.DYNAMIC_DRAW);
      if (state.xray) gl.disable(gl.DEPTH_TEST);
      gl.drawArrays(gl.LINES, 0, state.wireVertCount);
      if (state.xray) gl.enable(gl.DEPTH_TEST);
      draws++;
    }

    // 4. Additive 3D CFD Streamline Ribbons & Helical Vortex / Fracture Sparks
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    gl.useProgram(this.flowProg);
    gl.uniformMatrix4fv(this.uFlow.viewProj, false, state.viewProj);

    if (state.ribbonVertCount > 0) {
      gl.uniform1i(this.uFlow.isPoint, 0);
      gl.bindVertexArray(this.flowVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.flowBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.ribbonScratch.subarray(0, state.ribbonVertCount * 7), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, state.ribbonVertCount);
      draws++;
    }

    if (state.particleVertCount > 0) {
      gl.uniform1i(this.uFlow.isPoint, 1);
      gl.uniform1f(this.uFlow.pointSize, 13.0);
      gl.bindVertexArray(this.flowVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.flowBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.particleScratch.subarray(0, state.particleVertCount * 7), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.POINTS, 0, state.particleVertCount);
      draws++;
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    this.lastDrawCalls = draws;

    if (checkGlError) {
      const err = gl.getError();
      if (err !== gl.NO_ERROR) this.webglErrorCount++;
    }
  }
}

async function bootAeroForge() {
  const resp = await fetch("./cartridge.json");
  const cartDoc = await resp.json();
  const cell = resolveGridCell(cartDoc, cartDoc.activeCell);

  const params = new URLSearchParams(window.location.search);
  const seedParam = Number(params.get("seed"));
  const initialSeed = Number.isFinite(seedParam) && seedParam > 0 ? (seedParam >>> 0) : cell.timing.defaultSeed;
  const autoParam = params.get("autopilot") === "1" || params.get("auto") === "1";

  const glCanvas = document.getElementById("gl-canvas");
  const stageCanvas = document.getElementById("stage-canvas");
  glCanvas.width = cell.display.canvasWidth;
  glCanvas.height = cell.display.canvasHeight;
  stageCanvas.width = cell.display.canvasWidth;
  stageCanvas.height = cell.display.canvasHeight;
  const stageCtx = stageCanvas.getContext("2d");

  const renderer = new AeroForgeRenderer(glCanvas, cell);
  const audio = new ProceduralAudioLedger(cell.audio);
  const rng = new SeededRng(initialSeed);

  // Pre-build all 3 parametric CAD rigs
  const rigTemplates = cell.rigs.map((_, idx) => buildRigGeometry(idx));

  const sim = {
    seed: initialSeed,
    autopilot: autoParam,
    frame: 0,
    elapsedSec: 0,
    stageTimeSec: 0,
    fps: 60.0,
    score: 0,
    certifiedStages: 0,
    rigIndex: 0,
    elements: [],
    mach: cell.cfd.defaultMach,
    aoaDeg: cell.cfd.defaultAoaDeg,
    thermalK: cell.fea.defaultThermalK,
    peakStressMpa: cell.fea.nominalStressMpa,
    safetyFactor: 2.4,
    reinforced: false,
    reinforceBlend: 0.0,
    fracturedTriggered: false,
    fractureTimerSec: 0.0,
    stageVerifiedAwarded: false,
    xray: Boolean(cell.fea.xrayOverlayDefault),
    status: "NOMINAL_FLOW",
    bannerText: "AERO-FORGE 3D WIND TUNNEL READY",
    bannerTimer: 2.2,
    camAzimuth: cell.camera.autoAzimuthBaseRad,
    camElev: 0.24,
    camShake: 0.0,
    dragging: false,
    lastMouseX: 0,
    lastMouseY: 0,
    streamSeeds: [],
    vortexParticles: [],
    sparks: []
  };

  function cloneRigElements(idx) {
    return rigTemplates[idx].map((el) => ({
      ...el,
      fractured: false,
      offset: [0, 0, 0],
      vel: [0, 0, 0],
      rot: [0, 0, 0],
      angVel: [0, 0, 0],
      currentStressNorm: 0.25
    }));
  }

  function initFlowField() {
    sim.streamSeeds.length = 0;
    const count = cell.cfd.streamlineCount;
    const rows = 7;
    const cols = Math.ceil(count / rows);
    for (let i = 0; i < count; i++) {
      const r = i % rows;
      const c = Math.floor(i / rows);
      const y = lerp(-1.55, 1.85, (r + 0.5) / rows) + rng.range(-0.08, 0.08);
      const z = lerp(-2.95, 2.95, (c + 0.5) / cols) + rng.range(-0.1, 0.1);
      const phase = rng.range(0, 1);
      sim.streamSeeds.push({ y0: y, z0: z, phase });
    }

    sim.vortexParticles.length = 0;
    for (let i = 0; i < cell.cfd.vortexParticleCount; i++) {
      sim.vortexParticles.push({
        x: rng.range(-7.5, 7.5),
        y: rng.range(-1.6, 1.9),
        z: rng.range(-3.1, 3.1),
        seed: rng.range(0, 6.283)
      });
    }
    sim.sparks.length = 0;
  }

  function loadRig(idx, announce = true) {
    sim.rigIndex = ((idx % cell.rigs.length) + cell.rigs.length) % cell.rigs.length;
    sim.elements = cloneRigElements(sim.rigIndex);
    sim.reinforced = false;
    sim.reinforceBlend = 0.0;
    sim.fracturedTriggered = false;
    sim.fractureTimerSec = 0.0;
    sim.stageVerifiedAwarded = false;
    sim.stageTimeSec = 0.0;
    sim.status = "NOMINAL_FLOW";
    if (announce) {
      sim.bannerText = cell.rigs[sim.rigIndex].label;
      sim.bannerTimer = 2.0;
      audio.emit("gate", 0.88, sim.elapsedSec);
    }
    syncUiControls();
  }

  function resetSimulation(newSeed) {
    sim.seed = (newSeed !== undefined ? Number(newSeed) : sim.seed) >>> 0 || cell.timing.defaultSeed;
    rng.reset(sim.seed);
    sim.frame = 0;
    sim.elapsedSec = 0;
    sim.score = 0;
    sim.certifiedStages = 0;
    sim.mach = cell.cfd.defaultMach;
    sim.aoaDeg = cell.cfd.defaultAoaDeg;
    sim.thermalK = cell.fea.defaultThermalK;
    sim.xray = Boolean(cell.fea.xrayOverlayDefault);
    sim.camAzimuth = cell.camera.autoAzimuthBaseRad;
    sim.camElev = 0.24;
    sim.camShake = 0.0;
    audio.reset();
    initFlowField();
    loadRig(0, false);
    sim.bannerText = sim.autopilot ? "AI LAB PILOT: 3-STAGE CFD + FEA CERTIFICATION" : "MANUAL WIND TUNNEL & FEA MODE";
    sim.bannerTimer = 2.4;
    audio.emit("boost", 0.9, 0.01);
  }

  // Zero-allocation scratch object for analytical 3D CFD evaluation
  const _flowOut = { x: 0, y: 0, z: 0, speedRatio: 1.0 };

  // Analytical 3D Aerodynamic Flow Deflection + Circulation Lift + Karman Helical Tip Vortex
  function evaluateFlowPoint(x, y0, z0, rigSpec, sinAoa, mach, timeSec) {
    const rObs = rigSpec.obstacleRadius;
    const halfSpanZ = rigSpec.obstacleHalfSpanZ;
    const zNear = clamp(z0, -halfSpanZ, halfSpanZ);
    const dy = y0 - 0.05;
    const dz = z0 - zNear;
    const distSq = x * x * 0.72 + dy * dy * 1.15 + dz * dz * 1.15 + 0.95;

    // Smooth bounded potential-flow deflection so streamlines hug the 3D CAD contour cleanly
    const rawInf = (rObs * rObs * cell.cfd.deflectionStrength) / distSq;
    const influence = rawInf / (1.0 + rawInf * 0.85);
    const signY = dy >= 0 ? 1 : -1;
    let defY = (dy + signY * 0.22) * influence * 0.72 + sinAoa * influence * 0.65;
    let defZ = dz * influence * 0.62 + (z0 >= 0 ? 1 : -1) * influence * 0.12;

    let swirlSpeedBoost = 0.0;
    if (x > -0.25) {
      const wake = smoothstep(-0.25, 2.4, x);
      const tipDist = Math.hypot(y0 - 0.05, Math.abs(z0) - halfSpanZ * 0.86);
      const vortexCore = Math.exp(-tipDist * tipDist * 0.95) * wake;
      const swirlAngle = x * 1.55 - timeSec * rigSpec.vortexShedFreq + (z0 >= 0 ? 0 : Math.PI);
      const amp = vortexCore * cell.cfd.vortexSwirlStrength * (0.11 + 0.055 * mach);
      defY += Math.sin(swirlAngle) * amp;
      defZ += Math.cos(swirlAngle) * amp * (z0 >= 0 ? 1 : -1);
      swirlSpeedBoost = vortexCore * 0.52;
    }

    _flowOut.x = x;
    _flowOut.y = clamp(y0 + defY, cell.chamber.floorY + 0.14, cell.chamber.ceilingY - 0.25);
    _flowOut.z = z0 + defZ;
    _flowOut.speedRatio = clamp(1.0 + influence * 0.52 + swirlSpeedBoost, 0.58, 1.95);
    return _flowOut;
  }

  function triggerStructuralFracture() {
    if (sim.fracturedTriggered || sim.reinforced) return;
    sim.fracturedTriggered = true;
    sim.fractureTimerSec = 0.0;
    sim.status = "CRITICAL_FRACTURE";
    sim.camShake = 0.34;
    sim.bannerText = "CRITICAL VON MISES YIELD EXCEEDED - STRUCTURAL FRACTURE!";
    sim.bannerTimer = 2.0;
    audio.emit("explosion", 1.0, sim.elapsedSec);
    audio.emit("shockwave", 0.95, sim.elapsedSec + 0.02);

    for (const el of sim.elements) {
      if (el.canFracture) {
        el.fractured = true;
        el.vel = [
          4.2 + sim.mach * 1.85 + rng.range(0, 1.8),
          rng.range(0.4, 2.2),
          (el.center[2] >= 0 ? 1 : -1) * rng.range(0.8, 2.5)
        ];
        el.angVel = [rng.range(-6, 6), rng.range(-6, 6), rng.range(-5, 5)];

        // Spawn glowing white-amber thermal fracture sparks at fractured node
        for (let s = 0; s < 18; s++) {
          if (sim.sparks.length >= cell.cfd.sparkParticleCapacity) sim.sparks.shift();
          sim.sparks.push({
            x: el.center[0] + rng.range(-0.25, 0.25),
            y: el.center[1] + rng.range(-0.25, 0.25),
            z: el.center[2] + rng.range(-0.25, 0.25),
            vx: 3.5 + sim.mach * 2.1 + rng.range(-0.8, 2.4),
            vy: rng.range(-1.8, 2.8),
            vz: rng.range(-2.2, 2.2),
            life: 1.0,
            decay: rng.range(0.9, 1.65)
          });
        }
      }
    }
  }

  function engageCadReinforcement() {
    if (sim.reinforced) return;
    // Restore fractured sacrificial panels with high-gauge CAD assemblies & weld titanium reinforcement braces
    for (const el of sim.elements) {
      el.fractured = false;
      el.offset = [0, 0, 0];
      el.vel = [0, 0, 0];
      el.rot = [0, 0, 0];
      el.angVel = [0, 0, 0];
    }
    sim.reinforced = true;
    sim.fracturedTriggered = false;
    sim.status = "CAD_REINFORCING";
    sim.bannerText = "AUTO-CAD TOPOLOGY REINFORCEMENT WELDED";
    sim.bannerTimer = 1.9;
    audio.emit("pickup", 0.95, sim.elapsedSec);
    syncUiControls();
  }

  function stepAutopilot(dt) {
    const ap = cell.autopilot;
    sim.stageTimeSec += dt;
    const u = sim.stageTimeSec / ap.stageCycleSec;

    // Orbit camera smoothly to showcase 3D CAD depth, CFD streamlines, and FEA contours
    sim.camAzimuth =
      cell.camera.autoAzimuthBaseRad +
      Math.sin(sim.elapsedSec * cell.camera.autoAzimuthFreq) * cell.camera.autoAzimuthAmpRad;
    sim.camElev = 0.24 + Math.sin(sim.elapsedSec * cell.camera.autoElevFreq) * cell.camera.autoElevAmpRad;

    if (u < ap.phaseSweepEndRatio) {
      // Phase 1: Aero-Thermal Sweep
      const p = u / ap.phaseSweepEndRatio;
      sim.mach = lerp(ap.sweepMachStart, ap.sweepMachEnd, p);
      sim.thermalK = lerp(ap.sweepThermalStartK, 1080.0, p);
      sim.aoaDeg = lerp(-4.0, 14.5, p);
      sim.xray = false;
    } else if (u < ap.phaseOverloadEndRatio) {
      // Phase 2: Critical Mach + Thermal Overload Fracture Test
      const p = (u - ap.phaseSweepEndRatio) / (ap.phaseOverloadEndRatio - ap.phaseSweepEndRatio);
      sim.mach = lerp(ap.sweepMachEnd, ap.overloadMachPeak, smoothstep(0, 0.55, p));
      sim.thermalK = lerp(1080.0, ap.overloadThermalPeakK, smoothstep(0, 0.55, p));
      sim.aoaDeg = 15.5 + Math.sin(p * Math.PI) * 4.5;
      sim.xray = p > 0.58;
    } else if (u < ap.phaseReinforceEndRatio) {
      // Phase 3: Automatic CAD Reinforcement & High-Mach Pass Verification
      if (!sim.reinforced) engageCadReinforcement();
      const p = (u - ap.phaseOverloadEndRatio) / (ap.phaseReinforceEndRatio - ap.phaseOverloadEndRatio);
      sim.mach = lerp(ap.overloadMachPeak, ap.verifiedMachHold, smoothstep(0, 0.4, p));
      sim.thermalK = lerp(ap.overloadThermalPeakK, ap.verifiedThermalHoldK, smoothstep(0, 0.45, p));
      sim.aoaDeg = lerp(14.0, 8.5, p);
      sim.xray = p < 0.28;
    } else if (u < 1.0) {
      // Phase 4: Certified Hold before switching to next Parametric CAD Rig
      sim.mach = ap.verifiedMachHold;
      sim.thermalK = ap.verifiedThermalHoldK;
      sim.aoaDeg = 8.0;
      sim.xray = false;
    } else {
      loadRig(sim.rigIndex + 1, true);
    }
    if (sim.frame % 10 === 0) syncUiControls();
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    if (sim.bannerTimer > 0) sim.bannerTimer = Math.max(0, sim.bannerTimer - dt);
    if (sim.camShake > 0) sim.camShake = Math.max(0, sim.camShake - dt * cell.camera.shakeDecay * 0.12);

    if (sim.autopilot) {
      stepAutopilot(dt);
    } else if (sim.fracturedTriggered && !sim.reinforced) {
      // Even in manual mode, auto-reinforce after fractureHoldSec so structural pass loop completes cleanly
      sim.fractureTimerSec += dt;
      if (sim.fractureTimerSec >= cell.fea.fractureHoldSec) {
        engageCadReinforcement();
      }
    }

    if (sim.reinforced && sim.reinforceBlend < 1.0) {
      sim.reinforceBlend = Math.min(1.0, sim.reinforceBlend + dt * cell.fea.reinforceWeldRate);
    }

    audio.updateTurbineHarmonics(sim.mach);

    // Periodic CFD supersonic pulse audio events for procedural 48 kHz soundtrack alignment
    if (sim.frame % 48 === 0) {
      audio.emit(sim.mach > 2.4 ? "boost" : "fire", clamp(sim.mach / 3.4, 0.35, 0.95), sim.elapsedSec);
    }

    const rigSpec = cell.rigs[sim.rigIndex];
    const aoaFactor = 1.0 + Math.abs(sim.aoaDeg) * 0.022;
    const aeroPressureMpa = 88.0 * Math.pow(sim.mach, 1.82) * rigSpec.aeroDragFactor * aoaFactor;
    const thermalStressMpa = Math.max(0, sim.thermalK - 300.0) * 0.215;
    const reinforceScale = lerp(1.0, cell.fea.reinforceReductionFactor, sim.reinforceBlend);

    let maxMpa = 0;
    for (const el of sim.elements) {
      if (el.isReinforcement && !sim.reinforced) continue;
      if (el.fractured) {
        el.offset[0] += el.vel[0] * dt;
        el.offset[1] += el.vel[1] * dt;
        el.offset[2] += el.vel[2] * dt;
        el.vel[0] += sim.mach * 3.2 * dt;
        el.vel[1] -= 2.4 * dt;
        el.rot[0] += el.angVel[0] * dt;
        el.rot[1] += el.angVel[1] * dt;
        el.rot[2] += el.angVel[2] * dt;
        el.currentStressNorm = 0.98;
        continue;
      }

      const flutter = 1.0 + Math.sin(sim.elapsedSec * cell.fea.flutterFreqHz * 6.283 + el.center[2] * 2.1) * cell.fea.flutterAmp;
      const elemMpa = (aeroPressureMpa * el.stressWeight + thermalStressMpa * el.thermalWeight) * reinforceScale * flutter;
      if (elemMpa > maxMpa) maxMpa = elemMpa;
      el.currentStressNorm = clamp(elemMpa / cell.fea.yieldThresholdMpa, 0.03, 1.08);
    }

    sim.peakStressMpa = maxMpa;
    sim.safetyFactor = cell.fea.yieldThresholdMpa / Math.max(40.0, maxMpa);

    // Check critical von Mises yield threshold -> fracture test!
    if (!sim.reinforced && !sim.fracturedTriggered && sim.peakStressMpa >= cell.fea.yieldThresholdMpa) {
      triggerStructuralFracture();
    }

    // Check post-reinforcement PASS VERIFICATION under high load!
    if (sim.reinforced && sim.reinforceBlend >= 0.92 && sim.safetyFactor >= 1.25) {
      sim.status = "FEA_PASS_VERIFIED";
      if (!sim.stageVerifiedAwarded) {
        sim.stageVerifiedAwarded = true;
        sim.certifiedStages++;
        sim.score += cell.autopilot.stagePassBonusScore;
        sim.bannerText = `${rigSpec.shortName}: FEA PASS VERIFIED (SF ${sim.safetyFactor.toFixed(2)})`;
        sim.bannerTimer = 2.1;
        audio.emit("wave_clear", 1.0, sim.elapsedSec);
      }
    } else if (!sim.fracturedTriggered && !sim.reinforced) {
      sim.status = sim.peakStressMpa > cell.fea.yieldThresholdMpa * 0.78 ? "HIGH_THERMAL_LOAD" : "NOMINAL_FLOW";
    }

    sim.score += dt * cell.autopilot.continuousScoreRate * (0.5 + 0.4 * sim.mach);

    // Advect 3D vortex wake particles
    const flowVel = sim.mach * cell.cfd.flowSpeedScale;
    for (const vp of sim.vortexParticles) {
      vp.x += flowVel * dt;
      if (vp.x > 8.6) {
        vp.x = -8.6 + (vp.x - 8.6);
      }
    }

    // Advect fracture thermal sparks
    for (let i = sim.sparks.length - 1; i >= 0; i--) {
      const sp = sim.sparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;
      sp.vy -= 3.2 * dt;
      sp.life -= sp.decay * dt;
      if (sp.life <= 0) sim.sparks.splice(i, 1);
    }
  }

  function buildRenderBuffers() {
    const W = stageCanvas.width;
    const H = stageCanvas.height;
    const camR = cell.camera.orbitRadius;
    const shakeX = sim.camShake > 0 ? Math.sin(sim.elapsedSec * 57.0) * sim.camShake : 0;
    const shakeY = sim.camShake > 0 ? Math.cos(sim.elapsedSec * 63.0) * sim.camShake : 0;

    const camPos = new Float32Array([
      -Math.sin(sim.camAzimuth) * Math.cos(sim.camElev) * camR + shakeX,
      cell.camera.orbitHeight + Math.sin(sim.camElev) * 3.1 + shakeY,
      Math.cos(sim.camAzimuth) * Math.cos(sim.camElev) * camR
    ]);
    const proj = mat4Perspective((cell.display.fovDeg * Math.PI) / 180, W / H, cell.display.nearClip, cell.display.farClip);
    const view = mat4LookAt(camPos, [0.15, cell.camera.targetY, 0], [0, 1, 0]);
    const viewProj = mat4Mul(proj, view);

    // 1. Pack CAD Triangles & Wireframe Lines (zero allocations per vertex)
    let cPtr = 0;
    let wPtr = 0;
    const cadArr = renderer.cadScratch;
    const wireArr = renderer.wireScratch;
    const aoaRad = (sim.aoaDeg * Math.PI) / 180;
    const sinAoa = Math.sin(aoaRad);
    const pitchTilt = sim.rigIndex === 1 ? -aoaRad * 0.55 : -aoaRad * 0.22;

    for (let eIdx = 0; eIdx < sim.elements.length; eIdx++) {
      const el = sim.elements[eIdx];
      if (el.isReinforcement && !sim.reinforced) continue;
      const scaleBlend = el.isReinforcement ? sim.reinforceBlend : 1.0;
      if (scaleBlend <= 0.02) continue;

      const hasSpin = el.spinAxis === "x";
      const spinAngle = hasSpin ? sim.elapsedSec * el.spinSpeed * (0.6 + 0.5 * sim.mach) : 0;
      const cosSp = hasSpin ? Math.cos(spinAngle) : 1;
      const sinSp = hasSpin ? Math.sin(spinAngle) : 0;
      const spOy = el.spinOrigin[1], spOz = el.spinOrigin[2];

      const rx = el.rot[0];
      const ry = el.rot[1];
      const rz = el.rot[2] + (el.fractured ? 0 : pitchTilt);
      const hasRot = rx !== 0 || ry !== 0 || rz !== 0;
      const cxR = hasRot ? Math.cos(rx) : 1, sxR = hasRot ? Math.sin(rx) : 0;
      const cyR = hasRot ? Math.cos(ry) : 1, syR = hasRot ? Math.sin(ry) : 0;
      const czR = hasRot ? Math.cos(rz) : 1, szR = hasRot ? Math.sin(rz) : 0;

      const stress = el.currentStressNorm;
      const reinfFlag = el.isReinforcement ? 1.0 : 0.0;
      const vibY = !el.fractured ? Math.sin(sim.elapsedSec * 38.0 + el.center[2] * 3.0) * 0.008 * sim.mach : 0;
      const ox = el.offset[0], oy = el.offset[1] + vibY, oz = el.offset[2];

      const tris = el.tris;
      for (let tIdx = 0; tIdx < tris.length; tIdx++) {
        if (cPtr + 8 >= cadArr.length) break;
        const v = tris[tIdx];
        let px = v.p[0], py = v.p[1], pz = v.p[2];
        let nx = v.n[0], ny = v.n[1], nz = v.n[2];

        if (hasSpin) {
          const dy = py - spOy, dz = pz - spOz;
          py = spOy + dy * cosSp - dz * sinSp;
          pz = spOz + dy * sinSp + dz * cosSp;
          const tny = ny * cosSp - nz * sinSp;
          nz = ny * sinSp + nz * cosSp;
          ny = tny;
        }
        if (hasRot) {
          // Z pitch/roll first, then X, then Y
          let tx = px * czR - py * szR, ty = px * szR + py * czR;
          px = tx; py = ty;
          let ty2 = py * cxR - pz * sxR, tz2 = py * sxR + pz * cxR;
          py = ty2; pz = tz2;
          let tx2 = px * cyR + pz * syR;
          pz = -px * syR + pz * cyR;
          px = tx2;

          let ntx = nx * czR - ny * szR, nty = nx * szR + ny * czR;
          nx = ntx; ny = nty;
          let nty2 = ny * cxR - nz * sxR, ntz2 = ny * sxR + nz * cxR;
          ny = nty2; nz = ntz2;
          let ntx2 = nx * cyR + nz * syR;
          nz = -nx * syR + nz * cyR;
          nx = ntx2;
        }

        cadArr[cPtr++] = px + ox;
        cadArr[cPtr++] = py + oy;
        cadArr[cPtr++] = pz + oz;
        cadArr[cPtr++] = nx;
        cadArr[cPtr++] = ny;
        cadArr[cPtr++] = nz;
        cadArr[cPtr++] = stress;
        cadArr[cPtr++] = reinfFlag;
      }

      if (sim.xray || el.isReinforcement) {
        const wr = el.isReinforcement ? 0.35 : 0.26;
        const wg = el.isReinforcement ? 0.96 : 0.88;
        const wb = 1.0;
        const wa = sim.xray ? 0.62 : 0.44 * sim.reinforceBlend;
        const lines = el.lines;
        for (let lIdx = 0; lIdx < lines.length; lIdx++) {
          if (wPtr + 7 >= wireArr.length) break;
          const lp = lines[lIdx];
          let px = lp[0], py = lp[1], pz = lp[2];
          if (hasSpin) {
            const dy = py - spOy, dz = pz - spOz;
            py = spOy + dy * cosSp - dz * sinSp;
            pz = spOz + dy * sinSp + dz * cosSp;
          }
          if (hasRot) {
            let tx = px * czR - py * szR, ty = px * szR + py * czR;
            px = tx; py = ty;
            let ty2 = py * cxR - pz * sxR, tz2 = py * sxR + pz * cxR;
            py = ty2; pz = tz2;
            let tx2 = px * cyR + pz * syR;
            pz = -px * syR + pz * cyR;
            px = tx2;
          }
          wireArr[wPtr++] = px + ox;
          wireArr[wPtr++] = py + oy;
          wireArr[wPtr++] = pz + oz;
          wireArr[wPtr++] = wr;
          wireArr[wPtr++] = wg;
          wireArr[wPtr++] = wb;
          wireArr[wPtr++] = wa;
        }
      }
    }

    // 2. Pack 3D GPU CFD Streamline Ribbons (zero inner allocations)
    let rPtr = 0;
    const ribArr = renderer.ribbonScratch;
    const rigSpec = cell.rigs[sim.rigIndex];
    const segs = cell.cfd.streamlineSegments;
    const halfW = cell.cfd.ribbonHalfWidth;
    const pulseTravel = sim.elapsedSec * sim.mach * 1.9;
    const camX = camPos[0], camY = camPos[1], camZ = camPos[2];

    for (let sIdx = 0; sIdx < sim.streamSeeds.length; sIdx++) {
      const seed = sim.streamSeeds[sIdx];
      let prevX = 0, prevY = 0, prevZ = 0;
      for (let k = 0; k <= segs; k++) {
        const u = k / segs;
        const x = lerp(-7.8, 7.8, u);
        const pt = evaluateFlowPoint(x, seed.y0, seed.z0, rigSpec, sinAoa, sim.mach, sim.elapsedSec);
        const curX = pt.x, curY = pt.y, curZ = pt.z, curSr = pt.speedRatio;

        if (k > 0 && rPtr + 42 < ribArr.length) {
          const tx = curX - prevX, ty = curY - prevY, tz = curZ - prevZ;
          const vx = camX - curX, vy = camY - curY, vz = camZ - curZ;
          let bx = ty * vz - tz * vy;
          let by = tz * vx - tx * vz;
          let bz = tx * vy - ty * vx;
          const bl = Math.hypot(bx, by, bz) || 1;
          const invB = halfW / bl;
          bx *= invB; by *= invB; bz *= invB;

          const sWave = 0.5 + 0.5 * Math.sin((u * 3.5 - pulseTravel + seed.phase) * Math.PI * 2);
          const wave = sWave * sWave * sWave;
          const endFade = Math.sin(u * Math.PI);
          const sr = clamp((curSr - 0.88) * 1.2 + (sim.mach - 1.0) * 0.18, 0, 1);

          const cr = lerp(0.12, 1.0, sr);
          const cg = lerp(0.88, 0.74, sr * 0.65);
          const cb = lerp(1.0, 0.34, sr * 0.75);
          const ca = endFade * (0.20 + 0.44 * wave);

          const x0a = prevX - bx, y0a = prevY - by, z0a = prevZ - bz;
          const x0b = prevX + bx, y0b = prevY + by, z0b = prevZ + bz;
          const x1a = curX - bx, y1a = curY - by, z1a = curZ - bz;
          const x1b = curX + bx, y1b = curY + by, z1b = curZ + bz;

          ribArr[rPtr++] = x0a; ribArr[rPtr++] = y0a; ribArr[rPtr++] = z0a;
          ribArr[rPtr++] = cr; ribArr[rPtr++] = cg; ribArr[rPtr++] = cb; ribArr[rPtr++] = ca;
          ribArr[rPtr++] = x0b; ribArr[rPtr++] = y0b; ribArr[rPtr++] = z0b;
          ribArr[rPtr++] = cr; ribArr[rPtr++] = cg; ribArr[rPtr++] = cb; ribArr[rPtr++] = ca;
          ribArr[rPtr++] = x1b; ribArr[rPtr++] = y1b; ribArr[rPtr++] = z1b;
          ribArr[rPtr++] = cr; ribArr[rPtr++] = cg; ribArr[rPtr++] = cb; ribArr[rPtr++] = ca;

          ribArr[rPtr++] = x0a; ribArr[rPtr++] = y0a; ribArr[rPtr++] = z0a;
          ribArr[rPtr++] = cr; ribArr[rPtr++] = cg; ribArr[rPtr++] = cb; ribArr[rPtr++] = ca;
          ribArr[rPtr++] = x1b; ribArr[rPtr++] = y1b; ribArr[rPtr++] = z1b;
          ribArr[rPtr++] = cr; ribArr[rPtr++] = cg; ribArr[rPtr++] = cb; ribArr[rPtr++] = ca;
          ribArr[rPtr++] = x1a; ribArr[rPtr++] = y1a; ribArr[rPtr++] = z1a;
          ribArr[rPtr++] = cr; ribArr[rPtr++] = cg; ribArr[rPtr++] = cb; ribArr[rPtr++] = ca;
        }
        prevX = curX; prevY = curY; prevZ = curZ;
      }
    }

    // 3. Pack Vortex Wake Tracer Particles + Fracture Thermal Sparks
    let pPtr = 0;
    const partArr = renderer.particleScratch;
    for (let i = 0; i < sim.vortexParticles.length; i++) {
      if (pPtr + 7 >= partArr.length) break;
      const vp = sim.vortexParticles[i];
      const pt = evaluateFlowPoint(vp.x, vp.y, vp.z, rigSpec, sinAoa, sim.mach, sim.elapsedSec);
      const sr = clamp((pt.speedRatio - 0.9) * 1.3, 0, 1);
      partArr[pPtr++] = pt.x;
      partArr[pPtr++] = pt.y;
      partArr[pPtr++] = pt.z;
      partArr[pPtr++] = lerp(0.28, 1.0, sr);
      partArr[pPtr++] = lerp(0.92, 0.78, sr);
      partArr[pPtr++] = 1.0;
      partArr[pPtr++] = 0.65;
    }
    for (const sp of sim.sparks) {
      if (pPtr + 7 >= partArr.length) break;
      partArr[pPtr++] = sp.x;
      partArr[pPtr++] = sp.y;
      partArr[pPtr++] = sp.z;
      partArr[pPtr++] = 1.0;
      partArr[pPtr++] = lerp(0.35, 0.92, sp.life);
      partArr[pPtr++] = lerp(0.1, 0.55, sp.life);
      partArr[pPtr++] = clamp(sp.life, 0, 1);
    }

    return {
      viewProj,
      camPos,
      xray: sim.xray,
      elapsedSec: sim.elapsedSec,
      cadVertCount: cPtr / 8,
      wireVertCount: wPtr / 7,
      ribbonVertCount: rPtr / 7,
      particleVertCount: pPtr / 7
    };
  }

  function drawEngineeringHud(ctx) {
    const W = stageCanvas.width;
    const H = stageCanvas.height;
    const hd = cell.hud;
    const rigSpec = cell.rigs[sim.rigIndex];

    // Top Telemetry Header Bar
    ctx.fillStyle = "rgba(6, 14, 28, 0.84)";
    ctx.fillRect(0, 0, W, hd.topBarHeight);
    ctx.fillStyle = "rgba(56, 232, 255, 0.35)";
    ctx.fillRect(0, hd.topBarHeight - 1, W, 1);

    ctx.font = "900 15px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#eef8ff";
    ctx.fillText("AERO-FORGE 3D // SUPERSONIC CFD & FEA LAB", hd.marginX, 23);

    ctx.font = "700 12px Consolas, 'Courier New', monospace";
    ctx.fillStyle = hd.accentCyan;
    ctx.fillText(rigSpec.label + (sim.reinforced ? " [REINFORCED]" : ""), hd.marginX, 44);

    // Top Metrics Pods
    const metrics = [
      { lbl: "MACH FLOW", val: `M ${sim.mach.toFixed(2)}`, col: hd.accentCyan },
      { lbl: "ANGLE OF ATTACK", val: `${sim.aoaDeg >= 0 ? "+" : ""}${sim.aoaDeg.toFixed(1)} deg`, col: "#d6ecff" },
      { lbl: "THERMAL LOAD", val: `${Math.round(sim.thermalK)} K`, col: sim.thermalK > 1300 ? hd.accentGold : "#d6ecff" },
      {
        lbl: "PEAK VON MISES",
        val: `${Math.round(sim.peakStressMpa)} MPa`,
        col: sim.peakStressMpa >= cell.fea.yieldThresholdMpa ? hd.accentCrimson : sim.peakStressMpa > 640 ? hd.accentGold : hd.accentEmerald
      },
      {
        lbl: "SAFETY FACTOR",
        val: `${sim.safetyFactor.toFixed(2)}x`,
        col: sim.safetyFactor < 1.0 ? hd.accentCrimson : sim.safetyFactor < 1.35 ? hd.accentGold : hd.accentEmerald
      },
      { lbl: "CERT SCORE", val: Math.round(sim.score).toLocaleString(), col: hd.accentGold }
    ];

    let mx = 465;
    for (const m of metrics) {
      ctx.font = "700 10px Consolas, 'Courier New', monospace";
      ctx.fillStyle = "rgba(155, 192, 228, 0.85)";
      ctx.fillText(m.lbl, mx, 20);
      ctx.font = "800 15px Consolas, 'Courier New', monospace";
      ctx.fillStyle = m.col;
      ctx.fillText(m.val, mx, 42);
      mx += 132;
    }

    // Right-Edge FEA von Mises Stress Colorbar Legend
    const cbX = W - 52;
    const cbY = 82;
    const cbW = 16;
    const cbH = 490;
    ctx.fillStyle = "rgba(6, 14, 28, 0.80)";
    ctx.fillRect(cbX - 18, cbY - 22, 62, cbH + 44);
    ctx.strokeStyle = "rgba(56, 232, 255, 0.30)";
    ctx.strokeRect(cbX - 18, cbY - 22, 62, cbH + 44);

    const grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
    grad.addColorStop(0.0, "#144ce0");
    grad.addColorStop(0.24, "#10c7f0");
    grad.addColorStop(0.48, "#1ce07a");
    grad.addColorStop(0.72, "#ffb51f");
    grad.addColorStop(0.90, "#ff3522");
    grad.addColorStop(1.0, "#fff7db");
    ctx.fillStyle = grad;
    ctx.fillRect(cbX, cbY, cbW, cbH);

    ctx.font = "700 9px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#cde4ff";
    ctx.fillText("MPa", cbX - 3, cbY - 7);

    // Yield limit horizontal marker on colorbar
    const yieldFrac = clamp(cell.fea.yieldThresholdMpa / cell.fea.maxDisplayMpa, 0, 1);
    const yieldY = cbY + cbH * (1 - yieldFrac);
    ctx.fillStyle = "#ff4838";
    ctx.fillRect(cbX - 4, yieldY - 1, cbW + 10, 2);
    ctx.fillText("880", cbX + cbW + 3, yieldY + 3);

    // Live Peak Stress Indicator Triangle on Colorbar
    const curFrac = clamp(sim.peakStressMpa / cell.fea.maxDisplayMpa, 0, 1);
    const curY = cbY + cbH * (1 - curFrac);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(cbX - 2, curY);
    ctx.lineTo(cbX - 11, curY - 5);
    ctx.lineTo(cbX - 11, curY + 5);
    ctx.closePath();
    ctx.fill();

    // Status Banner Notification (Top-Center below header, non-obscuring)
    if (sim.bannerTimer > 0) {
      const alpha = clamp(sim.bannerTimer * 1.2, 0, 1);
      const isCrit = sim.status === "CRITICAL_FRACTURE";
      const isPass = sim.status === "FEA_PASS_VERIFIED";
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = "800 13px Consolas, 'Courier New', monospace";
      const tw = ctx.measureText(sim.bannerText).width + 34;
      const bx = (W - tw) * 0.5;
      const by = 68;
      ctx.fillStyle = isCrit ? "rgba(68, 12, 16, 0.90)" : isPass ? "rgba(8, 48, 36, 0.90)" : "rgba(8, 22, 44, 0.88)";
      ctx.fillRect(bx, by, tw, 30);
      ctx.strokeStyle = isCrit ? hd.accentCrimson : isPass ? hd.accentEmerald : hd.accentCyan;
      ctx.strokeRect(bx, by, tw, 30);
      ctx.fillStyle = isCrit ? "#ffd4cf" : isPass ? "#aefce0" : "#dcf6ff";
      ctx.fillText(sim.bannerText, bx + 17, by + 20);
      ctx.restore();
    }

    // Bottom-Right Live Status & Streamlines Pod (leaves left 800px clear for interactive DOM dock!)
    const podX = 812;
    const podY = H - 46;
    const podW = W - podX - 14;
    ctx.fillStyle = "rgba(8, 17, 34, 0.86)";
    ctx.fillRect(podX, podY, podW, 38);
    ctx.strokeStyle = "rgba(56, 232, 255, 0.30)";
    ctx.strokeRect(podX, podY, podW, 38);

    const statusCol =
      sim.status === "CRITICAL_FRACTURE"
        ? hd.accentCrimson
        : sim.status === "FEA_PASS_VERIFIED"
        ? hd.accentEmerald
        : sim.status === "CAD_REINFORCING"
        ? hd.accentGold
        : hd.accentCyan;

    ctx.font = "800 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = statusCol;
    ctx.fillText(`STATUS: ${sim.status}`, podX + 12, podY + 16);
    ctx.fillStyle = "#b9d8f4";
    ctx.fillText(
      `CFD RIBBONS: ${cell.cfd.streamlineCount} | FPS: ${Math.round(sim.fps)} | ${sim.autopilot ? "AUTOPILOT ON" : "MANUAL LAB"}`,
      podX + 12,
      podY + 31
    );
  }

  // Interactive DOM Controls Wiring
  const slMach = document.getElementById("sl-mach");
  const slAoa = document.getElementById("sl-aoa");
  const slTherm = document.getElementById("sl-therm");
  const btnRig = document.getElementById("btn-rig");
  const btnXray = document.getElementById("btn-xray");
  const btnReinforce = document.getElementById("btn-reinforce");
  const btnAuto = document.getElementById("btn-auto");
  const btnAudio = document.getElementById("btn-audio");

  function syncUiControls() {
    if (slMach) slMach.value = String(sim.mach.toFixed(2));
    if (slAoa) slAoa.value = String(sim.aoaDeg.toFixed(1));
    if (slTherm) slTherm.value = String(Math.round(sim.thermalK));
    if (btnRig) btnRig.textContent = `RIG ${sim.rigIndex + 1}/3 [C]`;
    if (btnXray) btnXray.classList.toggle("active", sim.xray);
    if (btnReinforce) {
      btnReinforce.textContent = sim.reinforced ? "REINFORCED" : "REINFORCE CAD [SPACE]";
      btnReinforce.classList.toggle("active", sim.reinforced);
    }
    if (btnAuto) btnAuto.classList.toggle("active", sim.autopilot);
    if (btnAudio) btnAudio.classList.toggle("active", !audio.muted);
  }

  if (slMach) {
    slMach.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.mach = clamp(Number(slMach.value), cell.cfd.minMach, cell.cfd.maxMach);
      syncUiControls();
    });
  }
  if (slAoa) {
    slAoa.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.aoaDeg = clamp(Number(slAoa.value), cell.cfd.minAoaDeg, cell.cfd.maxAoaDeg);
      syncUiControls();
    });
  }
  if (slTherm) {
    slTherm.addEventListener("input", () => {
      audio.unlock();
      sim.autopilot = false;
      sim.thermalK = clamp(Number(slTherm.value), cell.fea.minThermalK, cell.fea.maxThermalK);
      syncUiControls();
    });
  }
  if (btnRig) {
    btnRig.addEventListener("click", () => {
      audio.unlock();
      loadRig(sim.rigIndex + 1, true);
    });
  }
  if (btnXray) {
    btnXray.addEventListener("click", () => {
      audio.unlock();
      sim.xray = !sim.xray;
      syncUiControls();
    });
  }
  if (btnReinforce) {
    btnReinforce.addEventListener("click", () => {
      audio.unlock();
      if (sim.reinforced) {
        loadRig(sim.rigIndex, true);
      } else {
        engageCadReinforcement();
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

  // Orbit Camera Mouse Drag on Stage Canvas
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
    sim.camElev = clamp(sim.camElev + dy * 0.005, -0.18, 0.78);
  });
  window.addEventListener("pointerup", () => {
    sim.dragging = false;
  });

  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === "Digit1") { sim.autopilot = false; loadRig(0, true); }
    else if (e.code === "Digit2") { sim.autopilot = false; loadRig(1, true); }
    else if (e.code === "Digit3") { sim.autopilot = false; loadRig(2, true); }
    else if (e.code === "KeyC") { loadRig(sim.rigIndex + 1, true); }
    else if (e.code === "KeyX") { sim.xray = !sim.xray; syncUiControls(); }
    else if (e.code === "Space") { engageCadReinforcement(); }
    else if (e.code === "KeyP") { sim.autopilot = !sim.autopilot; syncUiControls(); }
    else if (e.code === "KeyM") { audio.muted = !audio.muted; syncUiControls(); }
    else if (e.code === "KeyR") { resetSimulation(sim.seed); }
    else if (e.code === "ArrowUp" || e.code === "KeyW") {
      sim.autopilot = false;
      sim.mach = clamp(sim.mach + 0.15, cell.cfd.minMach, cell.cfd.maxMach);
      syncUiControls();
    } else if (e.code === "ArrowDown" || e.code === "KeyS") {
      sim.autopilot = false;
      sim.mach = clamp(sim.mach - 0.15, cell.cfd.minMach, cell.cfd.maxMach);
      syncUiControls();
    } else if (e.code === "ArrowRight" || e.code === "KeyD") {
      sim.autopilot = false;
      sim.aoaDeg = clamp(sim.aoaDeg + 1.5, cell.cfd.minAoaDeg, cell.cfd.maxAoaDeg);
      syncUiControls();
    } else if (e.code === "ArrowLeft" || e.code === "KeyA") {
      sim.autopilot = false;
      sim.aoaDeg = clamp(sim.aoaDeg - 1.5, cell.cfd.minAoaDeg, cell.cfd.maxAoaDeg);
      syncUiControls();
    } else if (e.code === "KeyT") {
      sim.autopilot = false;
      sim.thermalK = clamp(sim.thermalK + 80, cell.fea.minThermalK, cell.fea.maxThermalK);
      syncUiControls();
    } else if (e.code === "KeyG") {
      sim.autopilot = false;
      sim.thermalK = clamp(sim.thermalK - 80, cell.fea.minThermalK, cell.fea.maxThermalK);
      syncUiControls();
    }
  });

  function renderCompositeFrame(checkGlErr = false) {
    const renderState = buildRenderBuffers();
    renderer.render(renderState, checkGlErr);
    stageCtx.drawImage(glCanvas, 0, 0, stageCanvas.width, stageCanvas.height);
    drawEngineeringHud(stageCtx);
  }

  function buildTeleionState() {
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      mach: Number(sim.mach.toFixed(2)),
      peak_stress_mpa: Number(sim.peakStressMpa.toFixed(1)),
      streamlines_active: cell.cfd.streamlineCount,
      rig_mode: cell.rigs[sim.rigIndex].id,
      status: sim.status,
      safety_factor: Number(sim.safetyFactor.toFixed(2)),
      angle_of_attack_deg: Number(sim.aoaDeg.toFixed(1)),
      thermal_kelvin: Math.round(sim.thermalK),
      reinforced: sim.reinforced,
      xray_wireframe: sim.xray,
      certified_stages: sim.certifiedStages,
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
      mach: st.mach,
      peak_stress_mpa: st.peak_stress_mpa,
      streamlines_active: st.streamlines_active,
      rig_mode: st.rig_mode,
      safety_factor: st.safety_factor,
      certifiedStages: sim.certifiedStages,
      entities: sim.elements.length + cell.cfd.streamlineCount,
      drawCalls: renderer.lastDrawCalls,
      webglErrors: renderer.webglErrorCount,
      status: sim.status,
      seed: sim.seed
    };
  }

  // Deterministic step & live state hooks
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

bootAeroForge().catch((err) => {
  console.error("[AERO-FORGE 3D] Boot failed:", err);
});
