/**
 * UNWOUND SANCTUM 3D: Gravity-Flip Bell Vault & Acoustic Sentinel (gravity_bell_sanctum_3d)
 * Pure 60fps WebGL2 (GLSL 300 es) 3D architectural gravity-puzzle survival arena:
 * - Flip 3D gravity vector across 4 cardinal vault planes (Floor -Y, East Wall +X, Ceiling +Y, West Wall -X)
 *   with smooth camera roll up-vector slerp interpolation
 * - Strike 6 suspended bronze resonance bells emitting expanding 3D cyan/gold acoustic wave rings
 * - Stun the stalking Porcelain-Mask Sentinel, illuminate hidden astral runes etched into the 4 vault planes,
 *   and unlock the glowing Astral Choir Gate!
 * - WebAudio inharmonic bronze bell modal synthesis + smart AI Gravity Navigator autopilot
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
  let xlen = Math.hypot(xx, xy, xz);
  if (xlen < 1e-4) {
    xx = 1; xy = 0; xz = 0;
  } else {
    xx /= xlen; xy /= xlen; xz /= xlen;
  }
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
 * 4 Cardinal Vault Gravity Planes:
 * 0: FLOOR (-Y)   -> down = [0, -1, 0], up = [0, 1, 0], tangentRight = [1, 0, 0]
 * 1: EAST WALL +X -> down = [1, 0, 0],  up = [-1, 0, 0], tangentRight = [0, 1, 0]
 * 2: CEILING (+Y) -> down = [0, 1, 0],  up = [0, -1, 0], tangentRight = [-1, 0, 0]
 * 3: WEST WALL -X -> down = [-1, 0, 0], up = [1, 0, 0],  tangentRight = [0, -1, 0]
 */
const GRAVITY_PLANES = [
  { id: 0, label: "FLOOR (-Y)", down: [0, -1, 0], up: [0, 1, 0], right: [1, 0, 0], color: "#58eeff" },
  { id: 1, label: "EAST WALL (+X)", down: [1, 0, 0], up: [-1, 0, 0], right: [0, 1, 0], color: "#ffc458" },
  { id: 2, label: "CEILING (+Y)", down: [0, 1, 0], up: [0, -1, 0], right: [-1, 0, 0], color: "#b68cff" },
  { id: 3, label: "WEST WALL (-X)", down: [-1, 0, 0], up: [1, 0, 0], right: [0, -1, 0], color: "#4effb0" }
];

class BronzeModalAudio {
  constructor(cfg, resCfg) {
    this.cfg = cfg;
    this.resCfg = resCfg;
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
  emit(type, intensity, elapsedSec, bellIndex = 0) {
    const t = Number((elapsedSec || 0).toFixed(4));
    const norm = clamp(intensity !== undefined ? intensity : 0.9, 0.1, 1.35);
    const prev = this.lastByType.get(type);
    if (prev !== undefined && t - prev < this.cfg.minEventIntervalSec) return;
    this.lastByType.set(type, t);
    if (this.events.length >= this.cfg.eventCapacity) this.events.shift();
    this.events.push({ t, type, intensity: Number(norm.toFixed(3)) });
    this._playModalVoice(type, norm, bellIndex);
  }
  _playModalVoice(type, intensity, bellIndex) {
    if (this.muted || !this.ctx || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const gainBase = this.cfg.masterGain * clamp(intensity, 0.1, 1.3);
    try {
      if (type === "gate" || type === "wave_clear" || type === "shockwave") {
        // Bronze Bell Modal Synthesis (5 inharmonic partials)
        const freqs = this.resCfg.bellModalFreqsHz;
        const f0 = freqs[bellIndex % freqs.length] * (type === "wave_clear" ? 1.25 : 1.0);
        const partials = this.resCfg.bellModalPartials;
        for (let i = 0; i < partials.length; i++) {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = i === 0 ? "sine" : "triangle";
          osc.frequency.setValueAtTime(f0 * partials[i], now);
          const decay = 1.15 / (1 + i * 0.48);
          g.gain.setValueAtTime((gainBase * 0.44) / (1 + i * 0.55), now);
          g.gain.exponentialRampToValueAtTime(0.0001, now + decay);
          osc.connect(g);
          g.connect(this.ctx.destination);
          osc.start(now);
          osc.stop(now + decay + 0.03);
        }
      } else if (type === "boost") {
        // Gravity plane inversion whoosh
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(190, now);
        osc.frequency.exponentialRampToValueAtTime(620, now + 0.24);
        g.gain.setValueAtTime(gainBase * 0.55, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.28);
      } else {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(420, now);
        osc.frequency.exponentialRampToValueAtTime(140, now + 0.2);
        g.gain.setValueAtTime(gainBase * 0.5, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.24);
      }
    } catch {
      // Headless safe
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

const SANCTUM_VS = `#version 300 es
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

const SANCTUM_FS = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_normal;
in vec3 v_color;
in float v_matId;

uniform vec3 u_camPos;
uniform vec3 u_playerPos;
uniform vec3 u_sentinelPos;
uniform vec4 u_ringData[4]; // xyz = center, w = currentRadius
uniform float u_runeIllum;
uniform float u_choirOpen;
uniform float u_time;

out vec4 fragColor;

void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_camPos - v_worldPos);

  // Warm bronze cathedral chandelier + player harmonic lantern + choir gate radiance
  vec3 L1 = normalize(vec3(0.32, 0.84, 0.44));
  vec3 L2 = normalize(vec3(-0.48, -0.62, 0.62));
  vec3 toPlayer = u_playerPos - v_worldPos;
  float distPlayer = length(toPlayer);
  vec3 Lp = toPlayer / max(distPlayer, 0.001);
  float attenP = 1.0 / (1.0 + 0.045 * distPlayer * distPlayer);

  float ndl = max(dot(N, L1), 0.0) * 0.65 + max(dot(N, L2), 0.0) * 0.35 + max(dot(N, Lp), 0.0) * attenP * 0.95;
  vec3 H = normalize(Lp + V);
  float shininess = (v_matId > 0.5 && v_matId < 2.5) ? 64.0 : 28.0;
  float spec = pow(max(dot(N, H), 0.0), shininess);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.6);

  vec3 base = v_color;

  // Acoustic wave ring caustic band across vault stone & ribs
  float acousticWaveGlow = 0.0;
  for (int i = 0; i < 4; i++) {
    float r = u_ringData[i].w;
    if (r > 0.05) {
      float d = abs(length(v_worldPos - u_ringData[i].xyz) - r);
      acousticWaveGlow += exp(-d * d * 2.2);
    }
  }

  // Hidden Astral Runes etched into the 4 vault planes (matId == 0.0)
  float runeMask = 0.0;
  if (v_matId < 0.5) {
    float gx = abs(fract(v_worldPos.x * 0.45) - 0.5);
    float gy = abs(fract(v_worldPos.y * 0.45) - 0.5);
    float gz = abs(fract(v_worldPos.z * 0.35) - 0.5);
    float circle = abs(length(vec2(gx, gz) - vec2(0.25)) - 0.16);
    float circleWall = abs(length(vec2(gy, gz) - vec2(0.25)) - 0.16);
    float glyph = smoothstep(0.032, 0.008, min(circle, circleWall));
    float lattice = smoothstep(0.025, 0.005, min(min(gx, gy), gz));
    runeMask = clamp(glyph * 0.85 + lattice * 0.45, 0.0, 1.0);
  }

  vec3 lit = base * (0.42 + 0.78 * ndl);

  // Bronze Bell & Gilded Rib Specular Sheen (matId 1 = Bronze Bell, 2 = Choir Gate, 3 = Porcelain Sentinel)
  if (v_matId > 0.5 && v_matId < 1.5) {
    lit += vec3(1.0, 0.86, 0.48) * spec * 0.92 + vec3(0.35, 0.92, 1.0) * fresnel * 0.38;
  } else if (v_matId > 1.5 && v_matId < 2.5) {
    float pulse = 0.65 + 0.35 * sin(u_time * 4.2);
    lit += mix(vec3(0.25, 0.75, 1.0), vec3(1.0, 0.85, 0.38), u_choirOpen) * (0.48 + 0.55 * u_choirOpen * pulse);
  } else if (v_matId > 2.5 && v_matId < 3.5) {
    // Porcelain-Mask Sentinel high-gloss glaze + crimson/cyan fresnel
    lit += vec3(0.96, 0.98, 1.0) * spec * 0.85 + v_color * fresnel * 0.55;
  } else {
    lit += vec3(0.75, 0.88, 1.0) * spec * 0.28;
  }

  // Add illuminated hidden astral runes & acoustic wave front
  float runePower = clamp(u_runeIllum * 0.85 + acousticWaveGlow * 1.15, 0.0, 1.35);
  vec3 runeCol = mix(vec3(0.22, 0.90, 1.0), vec3(1.0, 0.80, 0.32), 0.45 + 0.45 * sin(v_worldPos.z * 0.4 + u_time * 2.0));
  lit += runeCol * runeMask * runePower * 0.82;
  lit += vec3(0.35, 0.95, 1.0) * clamp(acousticWaveGlow, 0.0, 1.2) * 0.52;

  // Distance atmospheric perspective toward deep astral choir
  float fog = clamp(length(u_camPos - v_worldPos) / 56.0, 0.0, 0.52);
  lit = mix(lit, vec3(0.08, 0.13, 0.26), fog);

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
  gl_PointSize = u_pointSize / max(1.0, gl_Position.w * 0.16);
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

class DynamicMeshBuilder {
  constructor(maxFloats) {
    this.buf = new Float32Array(maxFloats);
    this.idx = 0;
  }
  reset() {
    this.idx = 0;
  }
  pushTri(p0, p1, p2, col, matId, forcedNormal = null) {
    if (this.idx + 30 > this.buf.length) return;
    let nx, ny, nz;
    if (forcedNormal) {
      nx = forcedNormal[0]; ny = forcedNormal[1]; nz = forcedNormal[2];
    } else {
      const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
      const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
      nx = e1y * e2z - e1z * e2y;
      ny = e1z * e2x - e1x * e2z;
      nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
    }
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
  pushQuad(p0, p1, p2, p3, col, matId, forcedNormal = null) {
    this.pushTri(p0, p1, p2, col, matId, forcedNormal);
    this.pushTri(p0, p2, p3, col, matId, forcedNormal);
  }
  pushBox(cx, cy, cz, hx, hy, hz, col, matId) {
    const x0 = cx - hx, x1 = cx + hx;
    const y0 = cy - hy, y1 = cy + hy;
    const z0 = cz - hz, z1 = cz + hz;
    this.pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col, matId, [0, 0, 1]);
    this.pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], col, matId, [0, 0, -1]);
    this.pushQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], col, matId, [0, 1, 0]);
    this.pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], col, matId, [0, -1, 0]);
    this.pushQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], col, matId, [1, 0, 0]);
    this.pushQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col, matId, [-1, 0, 0]);
  }
  pushOrientedBell(cx, cy, cz, upVec, scale, harmonized, pulsePhase) {
    // Build a 3D flared bronze resonance bell aligned with its local upVec
    const ux = upVec[0], uy = upVec[1], uz = upVec[2];
    // Orthonormal basis around upVec
    let tx = Math.abs(ux) < 0.8 ? 1 : 0;
    let ty = Math.abs(ux) < 0.8 ? 0 : 1;
    let tz = 0;
    const dot = tx * ux + ty * uy + tz * uz;
    tx -= dot * ux; ty -= dot * uy; tz -= dot * uz;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const bx = uy * tz - uz * ty;
    const by = uz * tx - ux * tz;
    const bz = ux * ty - uy * tx;

    const toWorld = (r, ang, h) => {
      const ca = Math.cos(ang) * r;
      const sa = Math.sin(ang) * r;
      return [
        cx + tx * ca + bx * sa + ux * h,
        cy + ty * ca + by * sa + uy * h,
        cz + tz * ca + bz * sa + uz * h
      ];
    };

    const bronzeCol = harmonized
      ? [0.98, 0.82, 0.36]
      : [0.74, 0.52, 0.24];
    const rimCol = harmonized
      ? [0.36, 0.95, 1.0]
      : [0.92, 0.72, 0.35];

    const segs = 12;
    const rings = [
      { h: 1.45 * scale, r: 0.18 * scale },
      { h: 1.15 * scale, r: 0.55 * scale },
      { h: 0.52 * scale, r: 0.72 * scale },
      { h: 0.0 * scale, r: 1.08 * scale }
    ];

    for (let k = 0; k < rings.length - 1; k++) {
      const rA = rings[k], rB = rings[k + 1];
      const col = k === rings.length - 2 ? rimCol : bronzeCol;
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;
        const p00 = toWorld(rA.r, a0, rA.h);
        const p10 = toWorld(rA.r, a1, rA.h);
        const p11 = toWorld(rB.r, a1, rB.h);
        const p01 = toWorld(rB.r, a0, rB.h);
        this.pushQuad(p00, p01, p11, p10, col, 1.0);
      }
    }
    // Glowing inner harmonic clapper crystal
    const swing = Math.sin(pulsePhase) * 0.22 * scale;
    const clapPos = [
      cx + tx * swing + ux * (0.12 * scale),
      cy + ty * swing + uy * (0.12 * scale),
      cz + tz * swing + uz * (0.12 * scale)
    ];
    this.pushBox(
      clapPos[0], clapPos[1], clapPos[2],
      0.22 * scale, 0.22 * scale, 0.22 * scale,
      harmonized ? [0.35, 0.98, 1.0] : [1.0, 0.72, 0.28],
      2.0
    );
  }
}

async function bootUnwoundSanctum3D() {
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
  if (!gl) throw new Error("WebGL2 required for UNWOUND SANCTUM 3D");

  const sanctumProg = compileProgram(gl, SANCTUM_VS, SANCTUM_FS);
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

  const uSanctum = {
    viewProj: gl.getUniformLocation(sanctumProg, "u_viewProj"),
    camPos: gl.getUniformLocation(sanctumProg, "u_camPos"),
    playerPos: gl.getUniformLocation(sanctumProg, "u_playerPos"),
    sentinelPos: gl.getUniformLocation(sanctumProg, "u_sentinelPos"),
    ringData: gl.getUniformLocation(sanctumProg, "u_ringData[0]"),
    runeIllum: gl.getUniformLocation(sanctumProg, "u_runeIllum"),
    choirOpen: gl.getUniformLocation(sanctumProg, "u_choirOpen"),
    time: gl.getUniformLocation(sanctumProg, "u_time")
  };
  const uFx = {
    viewProj: gl.getUniformLocation(fxProg, "u_viewProj"),
    pointSize: gl.getUniformLocation(fxProg, "u_pointSize"),
    isPoint: gl.getUniformLocation(fxProg, "u_isPoint")
  };

  // Pre-bake static vault architecture mesh so 60fps rendering is blazingly fast
  const staticBuilder = new DynamicMeshBuilder(260000);
  const dynBuilder = new DynamicMeshBuilder(160000);
  const lineBuf = new Float32Array(120000);
  const pointBuf = new Float32Array(42000);

  const E = cell.vault.halfExtentXY;
  const LZ = cell.vault.halfLengthZ;

  function buildStaticVaultArchitecture() {
    staticBuilder.reset();
    // 4 Vault Cardinal Walls with rich sapphire-indigo & gilded stone contrast
    const floorCol = [0.16, 0.22, 0.36];
    const ceilCol = [0.19, 0.17, 0.35];
    const eastCol = [0.26, 0.21, 0.32];
    const westCol = [0.15, 0.27, 0.34];

    const tilesU = 8;
    const tilesZ = 14;
    for (let iz = 0; iz < tilesZ; iz++) {
      const z0 = lerp(-LZ, LZ, iz / tilesZ);
      const z1 = lerp(-LZ, LZ, (iz + 1) / tilesZ);
      for (let iu = 0; iu < tilesU; iu++) {
        const u0 = lerp(-E, E, iu / tilesU);
        const u1 = lerp(-E, E, (iu + 1) / tilesU);
        const checker = ((iz + iu) % 2 === 0) ? 1.08 : 0.90;
        const cFloor = [floorCol[0] * checker, floorCol[1] * checker, floorCol[2] * checker];
        const cCeil = [ceilCol[0] * checker, ceilCol[1] * checker, ceilCol[2] * checker];
        const cEast = [eastCol[0] * checker, eastCol[1] * checker, eastCol[2] * checker];
        const cWest = [westCol[0] * checker, westCol[1] * checker, westCol[2] * checker];

        // Floor (y = -E, normal +Y)
        staticBuilder.pushQuad([u0, -E, z1], [u1, -E, z1], [u1, -E, z0], [u0, -E, z0], cFloor, 0.0, [0, 1, 0]);
        // Ceiling (y = +E, normal -Y)
        staticBuilder.pushQuad([u0, E, z0], [u1, E, z0], [u1, E, z1], [u0, E, z1], cCeil, 0.0, [0, -1, 0]);
        // East wall (x = +E, normal -X)
        staticBuilder.pushQuad([E, u0, z1], [E, u0, z0], [E, u1, z0], [E, u1, z1], cEast, 0.0, [-1, 0, 0]);
        // West wall (x = -E, normal +X)
        staticBuilder.pushQuad([-E, u0, z0], [-E, u0, z1], [-E, u1, z1], [-E, u1, z0], cWest, 0.0, [1, 0, 0]);
      }
    }

    // Back sanctuary wall & Choir Gate wall framing
    const endCol = [0.18, 0.23, 0.38];
    staticBuilder.pushQuad([-E, -E, -LZ], [E, -E, -LZ], [E, E, -LZ], [-E, E, -LZ], endCol, 0.0, [0, 0, 1]);
    staticBuilder.pushQuad([E, -E, LZ], [-E, -E, LZ], [-E, E, LZ], [E, E, LZ], endCol, 0.0, [0, 0, -1]);

    // Monumental Gilded Bronze Gothic Rib Arches spanning all 4 planes
    const ribCol = [0.58, 0.45, 0.25];
    const trimCol = [0.85, 0.68, 0.34];
    const ribCount = cell.vault.archRibCount;
    for (let i = 0; i < ribCount; i++) {
      const z = lerp(-LZ + 2.2, LZ - 2.2, i / (ribCount - 1));
      // 4 wall pilasters per rib bay
      staticBuilder.pushBox(0, -E + 0.22, z, E - 0.3, 0.22, 0.32, ribCol, 1.0);
      staticBuilder.pushBox(0, E - 0.22, z, E - 0.3, 0.22, 0.32, ribCol, 1.0);
      staticBuilder.pushBox(E - 0.22, 0, z, 0.22, E - 0.3, 0.32, ribCol, 1.0);
      staticBuilder.pushBox(-E + 0.22, 0, z, 0.22, E - 0.3, 0.32, ribCol, 1.0);
      // Corner chamfered bronze capitals
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          staticBuilder.pushBox(sx * (E - 0.65), sy * (E - 0.65), z, 0.65, 0.65, 0.45, trimCol, 1.0);
        }
      }
    }
  }
  buildStaticVaultArchitecture();

  const params = new URLSearchParams(window.location.search);
  const initialAutopilot = params.get("autopilot") === "1" || params.get("ai") === "1";
  const initialSeed = Number(params.get("seed")) || cell.timing.defaultSeed;
  const rng = new SeededRng(initialSeed);
  const audio = new BronzeModalAudio(cell.audio, cell.resonance);

  const btnPlanes = [
    document.getElementById("btn-g0"),
    document.getElementById("btn-g1"),
    document.getElementById("btn-g2"),
    document.getElementById("btn-g3")
  ];
  const btnStrike = document.getElementById("btn-strike");
  const btnAuto = document.getElementById("btn-auto");
  const btnAudio = document.getElementById("btn-audio");
  const keys = new Set();

  const sim = {
    seed: initialSeed,
    autopilot: initialAutopilot,
    frame: 0,
    elapsedSec: 0,
    fps: 60,
    score: 0,
    webglErrors: 0,
    drawCalls: 0,
    vaultCycle: 1,
    planeIndex: 0,
    flipCooldown: 0,
    strikeCooldown: 0,
    camUp: [0, 1, 0],
    camEye: [0, -4, 14],
    runeIllum: 0.35,
    bellsHarmonized: 0,
    bellsStruckTotal: 0,
    sentinelStuns: 0,
    choirGatesUnlocked: 0,
    choirGateOpen: false,
    integrity: cell.sentinel.playerMaxIntegrity,
    status: "HARMONIZE 6 BRONZE BELLS ACROSS 4 VAULT PLANES",
    player: {
      x: 0,
      y: -E + cell.physics.playerRadius,
      z: 12.0,
      vx: 0,
      vy: 0,
      vz: 0,
      grounded: true
    },
    sentinel: {
      x: 0,
      y: 1.5,
      z: -6.5,
      vx: 0,
      vy: 0,
      vz: 0,
      stunTimer: 0,
      haloAngle: 0
    },
    bells: [],
    acousticRings: [],
    sparks: [],
    motes: []
  };

  function createVaultBells() {
    // 6 Suspended Bronze Resonance Bells distributed across all 4 cardinal gravity planes!
    const bellOffset = E - 1.55;
    const specs = [
      { id: 0, name: "NAVE BELL I", plane: 0, x: -4.2, y: -bellOffset, z: 7.2 },
      { id: 1, name: "EAST GALLERY II", plane: 1, x: bellOffset, y: -2.2, z: 2.8 },
      { id: 2, name: "CROWN VAULT III", plane: 2, x: 3.6, y: bellOffset, z: -0.8 },
      { id: 3, name: "WEST GALLERY IV", plane: 3, x: -bellOffset, y: 2.4, z: -4.8 },
      { id: 4, name: "CROWN VAULT V", plane: 2, x: -3.4, y: bellOffset, z: -9.6 },
      { id: 5, name: "CHOIR ALTAR VI", plane: 0, x: 3.8, y: -bellOffset, z: -12.2 }
    ];
    return specs.map((s) => ({
      ...s,
      harmonized: false,
      ringFlash: 0,
      swingPhase: s.id * 1.1
    }));
  }

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || sim.seed || cell.timing.defaultSeed;
    rng.reset(sim.seed);
    audio.reset();
    sim.frame = 0;
    sim.elapsedSec = 0;
    sim.score = 0;
    sim.vaultCycle = 1;
    sim.planeIndex = 0;
    sim.flipCooldown = 0;
    sim.strikeCooldown = 0;
    sim.camUp = [0, 1, 0];
    sim.runeIllum = 0.38;
    sim.bellsHarmonized = 0;
    sim.bellsStruckTotal = 0;
    sim.sentinelStuns = 0;
    sim.choirGatesUnlocked = 0;
    sim.choirGateOpen = false;
    sim.integrity = cell.sentinel.playerMaxIntegrity;
    sim.status = "HARMONIZE 6 BRONZE BELLS ACROSS 4 VAULT PLANES";

    sim.player.x = 0;
    sim.player.y = -E + cell.physics.playerRadius;
    sim.player.z = 12.2;
    sim.player.vx = 0;
    sim.player.vy = 0;
    sim.player.vz = 0;
    sim.player.grounded = true;

    sim.sentinel.x = 1.8;
    sim.sentinel.y = 1.2;
    sim.sentinel.z = -5.5;
    sim.sentinel.vx = 0;
    sim.sentinel.vy = 0;
    sim.sentinel.vz = 0;
    sim.sentinel.stunTimer = 0;
    sim.sentinel.haloAngle = 0;

    sim.bells = createVaultBells();
    sim.acousticRings = [];
    sim.sparks = [];
    sim.motes = [];
    for (let i = 0; i < cell.vault.moteCount; i++) {
      sim.motes.push({
        x: rng.range(-E + 0.8, E - 0.8),
        y: rng.range(-E + 0.8, E - 0.8),
        z: rng.range(-LZ + 1.0, LZ - 1.0),
        vx: rng.range(-0.6, 0.6),
        vy: rng.range(-0.6, 0.6),
        vz: rng.range(-0.8, 0.8),
        gold: (i % 2) === 0
      });
    }
    syncUi();
  }

  function emitSparks3D(cx, cy, cz, count, isGold) {
    for (let i = 0; i < count; i++) {
      if (sim.sparks.length >= cell.vault.maxSparks) sim.sparks.shift();
      const theta = rng.range(0, Math.PI * 2);
      const phi = rng.range(-1.2, 1.2);
      const spd = rng.range(3.2, 11.5);
      sim.sparks.push({
        x: cx,
        y: cy,
        z: cz,
        vx: Math.cos(theta) * Math.cos(phi) * spd,
        vy: Math.sin(phi) * spd,
        vz: Math.sin(theta) * Math.cos(phi) * spd,
        life: rng.range(0.35, 0.85),
        maxLife: 0.85,
        gold: isGold ? (i % 3 !== 0) : (i % 3 === 0)
      });
    }
  }

  function flipGravityPlane(newPlaneIndex) {
    const idx = ((newPlaneIndex % 4) + 4) % 4;
    if (idx === sim.planeIndex || sim.flipCooldown > 0) return;
    sim.planeIndex = idx;
    sim.flipCooldown = cell.physics.flipCooldownSec;
    sim.player.grounded = false;
    const up = GRAVITY_PLANES[idx].up;
    // Slight kick off previous surface for crisp transition
    sim.player.vx += up[0] * 1.8;
    sim.player.vy += up[1] * 1.8;
    emitSparks3D(sim.player.x, sim.player.y, sim.player.z, 14, false);
    audio.emit("boost", 0.92, sim.elapsedSec);
    sim.status = `GRAVITY VECTOR FLIPPED -> ${GRAVITY_PLANES[idx].label}`;
    syncUi();
  }

  function triggerBellStrike() {
    if (sim.strikeCooldown > 0) return;
    sim.strikeCooldown = cell.resonance.strikeCooldownSec;

    // Find closest bell within strikeRange, or emit personal acoustic pulse
    let hitBell = null;
    let bestDist = Infinity;
    for (const b of sim.bells) {
      const d = Math.hypot(b.x - sim.player.x, b.y - sim.player.y, b.z - sim.player.z);
      if (d < bestDist) {
        bestDist = d;
        hitBell = b;
      }
    }

    let originX = sim.player.x;
    let originY = sim.player.y;
    let originZ = sim.player.z;
    let maxR = cell.resonance.waveMaxRadius * 0.55;
    let bellIdx = sim.bellsHarmonized;

    if (hitBell && bestDist <= cell.resonance.strikeRange) {
      originX = hitBell.x;
      originY = hitBell.y;
      originZ = hitBell.z;
      maxR = cell.resonance.waveMaxRadius;
      bellIdx = hitBell.id;
      hitBell.ringFlash = 1.4;
      sim.bellsStruckTotal++;
      sim.runeIllum = 1.25;

      if (!hitBell.harmonized) {
        hitBell.harmonized = true;
        sim.bellsHarmonized = sim.bells.filter((b) => b.harmonized).length;
        sim.score += cell.resonance.bellHarmonizeBonus;
        emitSparks3D(originX, originY, originZ, 28, true);
        audio.emit("gate", 1.15, sim.elapsedSec, bellIdx);
        if (sim.bellsHarmonized >= sim.bells.length) {
          sim.choirGateOpen = true;
          sim.status = "ALL 6 BELLS HARMONIZED // ASTRAL CHOIR GATE UNLOCKED!";
          audio.emit("wave_clear", 1.25, sim.elapsedSec, 5);
        } else {
          sim.status = `${hitBell.name} HARMONIZED (${sim.bellsHarmonized}/6) // RUNES ILLUMINATED`;
        }
      } else {
        sim.score += 320;
        emitSparks3D(originX, originY, originZ, 18, true);
        audio.emit("shockwave", 0.98, sim.elapsedSec, bellIdx);
      }
    } else {
      sim.runeIllum = Math.max(sim.runeIllum, 0.78);
      emitSparks3D(originX, originY, originZ, 12, false);
      audio.emit("fire", 0.75, sim.elapsedSec, 0);
    }

    if (sim.acousticRings.length >= cell.vault.maxAcousticRings) sim.acousticRings.shift();
    sim.acousticRings.push({
      x: originX,
      y: originY,
      z: originZ,
      r: 0.6,
      maxR,
      life: cell.resonance.waveLifeSec,
      maxLife: cell.resonance.waveLifeSec,
      stunnedSentinel: false,
      plane: hitBell ? hitBell.plane : sim.planeIndex
    });
  }

  function stepGravityNavigatorAI(dt) {
    // Choose next unharmonized bell, or head to Choir Gate once all 6 bells are harmonized!
    let targetX = 0;
    let targetY = -E + cell.physics.playerRadius;
    let targetZ = cell.vault.choirGateZ + 0.8;
    let desiredPlane = 0;
    let targetBell = null;

    const pending = sim.bells.filter((b) => !b.harmonized);
    if (pending.length > 0) {
      pending.sort((a, b) => {
        const da = Math.hypot(a.x - sim.player.x, a.y - sim.player.y, a.z - sim.player.z);
        const db = Math.hypot(b.x - sim.player.x, b.y - sim.player.y, b.z - sim.player.z);
        return da - db;
      });
      targetBell = pending[0];
      targetX = targetBell.x;
      targetY = targetBell.y;
      targetZ = targetBell.z;
      desiredPlane = targetBell.plane;
    } else {
      desiredPlane = (Math.floor(sim.elapsedSec * 0.5) % 2 === 0) ? 0 : 2;
      targetX = 0;
      targetY = desiredPlane === 0 ? (-E + cell.physics.playerRadius) : (E - cell.physics.playerRadius);
      targetZ = cell.vault.choirGateZ + 0.6;
    }

    if (desiredPlane !== sim.planeIndex && sim.flipCooldown <= 0) {
      flipGravityPlane(desiredPlane);
    }

    // Defensive acoustic pulse if Porcelain-Mask Sentinel closes in!
    const sentDist = Math.hypot(
      sim.sentinel.x - sim.player.x,
      sim.sentinel.y - sim.player.y,
      sim.sentinel.z - sim.player.z
    );
    if (sentDist < 4.6 && sim.sentinel.stunTimer <= 0 && sim.strikeCooldown <= 0) {
      triggerBellStrike();
    }

    // Strike target bell when within resonance range
    if (targetBell) {
      const bellDist = Math.hypot(
        targetBell.x - sim.player.x,
        targetBell.y - sim.player.y,
        targetBell.z - sim.player.z
      );
      if (bellDist <= cell.resonance.strikeRange * 0.88 && sim.strikeCooldown <= 0) {
        triggerBellStrike();
      }
    }

    // Compute tangent movement along active gravity plane
    const plane = GRAVITY_PLANES[sim.planeIndex];
    const dx = targetX - sim.player.x;
    const dy = targetY - sim.player.y;
    const dz = targetZ - sim.player.z;

    const lateral = dx * plane.right[0] + dy * plane.right[1] + dz * plane.right[2];
    const forward = -dz; // -Z is forward toward Choir Gate
    return {
      moveRight: clamp(lateral * 0.65, -1, 1),
      moveForward: clamp(forward * 0.55, -1, 1)
    };
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    sim.flipCooldown = Math.max(0, sim.flipCooldown - dt);
    sim.strikeCooldown = Math.max(0, sim.strikeCooldown - dt);
    sim.runeIllum = Math.max(0.26, sim.runeIllum - cell.resonance.runeGlowDecay * dt);

    const plane = GRAVITY_PLANES[sim.planeIndex];

    // Smooth camera roll up-vector interpolation across 4 cardinal planes
    const rollAlpha = 1 - Math.exp(-cell.physics.cameraRollLerp * dt);
    sim.camUp[0] = lerp(sim.camUp[0], plane.up[0], rollAlpha);
    sim.camUp[1] = lerp(sim.camUp[1], plane.up[1], rollAlpha);
    sim.camUp[2] = lerp(sim.camUp[2], plane.up[2], rollAlpha);
    const upLen = Math.hypot(sim.camUp[0], sim.camUp[1], sim.camUp[2]);
    if (upLen < 0.05) {
      // Avoid antipodal zero crossing on Floor <-> Ceiling 180 flip by rolling via East axis
      sim.camUp[0] = 0.35;
      sim.camUp[1] = plane.up[1] * 0.35;
    } else {
      sim.camUp[0] /= upLen;
      sim.camUp[1] /= upLen;
      sim.camUp[2] /= upLen;
    }

    let moveRight = 0;
    let moveForward = 0;
    if (sim.autopilot) {
      const cmd = stepGravityNavigatorAI(dt);
      moveRight = cmd.moveRight;
      moveForward = cmd.moveForward;
    } else {
      if (keys.has("KeyA") || keys.has("ArrowLeft")) moveRight -= 1;
      if (keys.has("KeyD") || keys.has("ArrowRight")) moveRight += 1;
      if (keys.has("KeyW") || keys.has("ArrowUp")) moveForward += 1;
      if (keys.has("KeyS") || keys.has("ArrowDown")) moveForward -= 1;
    }

    // Apply tangent locomotion + 3D cardinal gravity vector
    const spd = cell.physics.moveSpeed;
    const desVx = plane.right[0] * moveRight * spd;
    const desVy = plane.right[1] * moveRight * spd;
    const desVz = -moveForward * spd;

    // Preserve component along gravity axis while steering tangent velocity
    const gDotV = sim.player.vx * plane.down[0] + sim.player.vy * plane.down[1];
    const gVx = plane.down[0] * gDotV;
    const gVy = plane.down[1] * gDotV;

    sim.player.vx = lerp(sim.player.vx - gVx, desVx, 0.24) + gVx + plane.down[0] * cell.physics.gravityMag * dt;
    sim.player.vy = lerp(sim.player.vy - gVy, desVy, 0.24) + gVy + plane.down[1] * cell.physics.gravityMag * dt;
    sim.player.vz = lerp(sim.player.vz, desVz, 0.24);

    sim.player.x += sim.player.vx * dt;
    sim.player.y += sim.player.vy * dt;
    sim.player.z += sim.player.vz * dt;

    // Collide player against 4 vault planes
    const limitXY = E - cell.physics.playerRadius;
    sim.player.grounded = false;
    if (sim.player.y <= -limitXY) {
      sim.player.y = -limitXY;
      if (sim.player.vy < 0) sim.player.vy = 0;
      if (sim.planeIndex === 0) sim.player.grounded = true;
    }
    if (sim.player.y >= limitXY) {
      sim.player.y = limitXY;
      if (sim.player.vy > 0) sim.player.vy = 0;
      if (sim.planeIndex === 2) sim.player.grounded = true;
    }
    if (sim.player.x >= limitXY) {
      sim.player.x = limitXY;
      if (sim.player.vx > 0) sim.player.vx = 0;
      if (sim.planeIndex === 1) sim.player.grounded = true;
    }
    if (sim.player.x <= -limitXY) {
      sim.player.x = -limitXY;
      if (sim.player.vx < 0) sim.player.vx = 0;
      if (sim.planeIndex === 3) sim.player.grounded = true;
    }
    sim.player.z = clamp(sim.player.z, -LZ + 1.0, LZ - 1.2);

    // Update bells swing & flash
    for (const b of sim.bells) {
      b.ringFlash = Math.max(0, b.ringFlash - dt * 1.4);
      b.swingPhase += dt * (b.harmonized ? 4.2 : 1.8);
    }

    // Step expanding 3D Acoustic Wave Rings & Sentinel stun intersection!
    for (let i = sim.acousticRings.length - 1; i >= 0; i--) {
      const ring = sim.acousticRings[i];
      ring.life -= dt;
      ring.r += cell.resonance.waveExpandSpeed * dt;

      if (!ring.stunnedSentinel) {
        const dSent = Math.hypot(
          sim.sentinel.x - ring.x,
          sim.sentinel.y - ring.y,
          sim.sentinel.z - ring.z
        );
        if (Math.abs(dSent - ring.r) <= 1.85 || dSent <= ring.r) {
          ring.stunnedSentinel = true;
          if (sim.sentinel.stunTimer <= 0.4) {
            sim.sentinelStuns++;
            sim.score += cell.sentinel.stunBonusScore;
            audio.emit("hit", 1.08, sim.elapsedSec);
            sim.status = `PORCELAIN SENTINEL STUNNED BY 3D ACOUSTIC WAVE (x${sim.sentinelStuns})!`;
          }
          sim.sentinel.stunTimer = cell.sentinel.stunDurationSec;
          emitSparks3D(sim.sentinel.x, sim.sentinel.y, sim.sentinel.z, 22, false);
        }
      }

      if (ring.life <= 0 || ring.r > ring.maxR) {
        sim.acousticRings.splice(i, 1);
      }
    }

    // Step Stalking Porcelain-Mask Sentinel
    sim.sentinel.haloAngle += dt * (sim.sentinel.stunTimer > 0 ? 1.2 : 3.8);
    if (sim.sentinel.stunTimer > 0) {
      sim.sentinel.stunTimer = Math.max(0, sim.sentinel.stunTimer - dt);
      sim.sentinel.vx *= 0.88;
      sim.sentinel.vy *= 0.88;
      sim.sentinel.vz *= 0.88;
    } else {
      const dx = sim.player.x - sim.sentinel.x;
      const dy = sim.player.y - sim.sentinel.y;
      const dz = sim.player.z - sim.sentinel.z;
      const dist = Math.hypot(dx, dy, dz) || 1;
      const sSpd = sim.choirGateOpen ? cell.sentinel.enragedSpeed : cell.sentinel.stalkSpeed;
      sim.sentinel.vx = lerp(sim.sentinel.vx, (dx / dist) * sSpd, 0.08);
      sim.sentinel.vy = lerp(sim.sentinel.vy, (dy / dist) * sSpd, 0.08);
      sim.sentinel.vz = lerp(sim.sentinel.vz, (dz / dist) * sSpd, 0.08);

      if (dist <= cell.sentinel.hitRadius) {
        sim.integrity = Math.max(28, sim.integrity - 14);
        sim.sentinel.stunTimer = 1.4;
        sim.player.vx += (dx / dist) * cell.sentinel.repelImpulse;
        sim.player.vy += (dy / dist) * cell.sentinel.repelImpulse;
        emitSparks3D(sim.player.x, sim.player.y, sim.player.z, 18, false);
        audio.emit("explosion", 0.95, sim.elapsedSec);
      }
    }
    sim.sentinel.x = clamp(sim.sentinel.x + sim.sentinel.vx * dt, -E + 1.4, E - 1.4);
    sim.sentinel.y = clamp(sim.sentinel.y + sim.sentinel.vy * dt, -E + 1.4, E - 1.4);
    sim.sentinel.z = clamp(sim.sentinel.z + sim.sentinel.vz * dt, -LZ + 2.0, LZ - 2.0);

    // Check Astral Choir Gate completion!
    if (sim.choirGateOpen && sim.player.z <= cell.vault.choirGateZ + 2.2) {
      sim.choirGatesUnlocked++;
      sim.vaultCycle++;
      sim.score += cell.resonance.choirGateUnlockBonus;
      sim.integrity = cell.sentinel.playerMaxIntegrity;
      sim.choirGateOpen = false;
      for (const b of sim.bells) b.harmonized = false;
      sim.bellsHarmonized = 0;
      sim.player.z = 11.8;
      sim.sentinel.z = -6.0;
      sim.sentinel.stunTimer = 2.0;
      emitSparks3D(0, 0, cell.vault.choirGateZ + 1.0, 38, true);
      audio.emit("wave_clear", 1.3, sim.elapsedSec, sim.vaultCycle);
      sim.status = `ASTRAL CHOIR GATE ASCENDED // SANCTUM CYCLE ${sim.vaultCycle} ENGAGED!`;
    }

    // Continuous exploration & resonance score
    sim.score += dt * (95 + sim.bellsHarmonized * 28);

    // Step 3D sparks & astral motes
    for (let i = sim.sparks.length - 1; i >= 0; i--) {
      const sp = sim.sparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;
      sp.life -= dt;
      if (sp.life <= 0) sim.sparks.splice(i, 1);
    }
    for (const m of sim.motes) {
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.z += m.vz * dt;
      if (Math.abs(m.x) > E - 0.5) m.vx *= -1;
      if (Math.abs(m.y) > E - 0.5) m.vy *= -1;
      if (Math.abs(m.z) > LZ - 0.8) m.vz *= -1;
    }

    // Smooth camera eye trailing behind player along +Z and lifted along interpolated camUp
    const desEyeX = clamp(sim.player.x * 0.58 + sim.camUp[0] * cell.physics.cameraHeightOffset, -E + 1.1, E - 1.1);
    const desEyeY = clamp(sim.player.y * 0.58 + sim.camUp[1] * cell.physics.cameraHeightOffset, -E + 1.1, E - 1.1);
    const desEyeZ = clamp(sim.player.z + cell.physics.cameraBackDist, -LZ + 2.5, LZ - 0.7);
    sim.camEye[0] = lerp(sim.camEye[0], desEyeX, 0.16);
    sim.camEye[1] = lerp(sim.camEye[1], desEyeY, 0.16);
    sim.camEye[2] = lerp(sim.camEye[2], desEyeZ, 0.16);
  }

  function renderWebGLSanctum(checkErr = false) {
    dynBuilder.reset();
    let lIdx = 0;
    let pIdx = 0;

    // 1. Build 6 Suspended 3D Bronze Resonance Bells + Hanging Chains
    for (const b of sim.bells) {
      const bPlane = GRAVITY_PLANES[b.plane];
      const scale = 1.0 + b.ringFlash * 0.14;
      dynBuilder.pushOrientedBell(b.x, b.y, b.z, bPlane.up, scale, b.harmonized, b.swingPhase);

      // Anchor pedestal/bracket into cardinal wall
      dynBuilder.pushBox(
        b.x - bPlane.up[0] * 0.9,
        b.y - bPlane.up[1] * 0.9,
        b.z,
        0.55, 0.55, 0.55,
        b.harmonized ? [0.28, 0.85, 0.98] : [0.55, 0.42, 0.24],
        1.0
      );

      // Floor/Wall/Ceiling glowing rune halo ring around each bell
      const haloSegs = 20;
      const haloR = 2.15;
      for (let s = 0; s < haloSegs; s++) {
        if (lIdx + 14 > lineBuf.length) break;
        const a0 = (s / haloSegs) * Math.PI * 2 + sim.elapsedSec * 0.6;
        const a1 = ((s + 1) / haloSegs) * Math.PI * 2 + sim.elapsedSec * 0.6;
        const p0x = b.x + bPlane.right[0] * Math.cos(a0) * haloR - bPlane.up[0] * 1.18;
        const p0y = b.y + bPlane.right[1] * Math.cos(a0) * haloR - bPlane.up[1] * 1.18;
        const p0z = b.z + Math.sin(a0) * haloR;
        const p1x = b.x + bPlane.right[0] * Math.cos(a1) * haloR - bPlane.up[0] * 1.18;
        const p1y = b.y + bPlane.right[1] * Math.cos(a1) * haloR - bPlane.up[1] * 1.18;
        const p1z = b.z + Math.sin(a1) * haloR;
        const cr = b.harmonized ? 0.35 : 1.0;
        const cg = b.harmonized ? 0.96 : 0.76;
        const cb = b.harmonized ? 1.0 : 0.32;
        lineBuf[lIdx] = p0x; lineBuf[lIdx + 1] = p0y; lineBuf[lIdx + 2] = p0z;
        lineBuf[lIdx + 3] = cr; lineBuf[lIdx + 4] = cg; lineBuf[lIdx + 5] = cb; lineBuf[lIdx + 6] = 0.85;
        lineBuf[lIdx + 7] = p1x; lineBuf[lIdx + 8] = p1y; lineBuf[lIdx + 9] = p1z;
        lineBuf[lIdx + 10] = cr; lineBuf[lIdx + 11] = cg; lineBuf[lIdx + 12] = cb; lineBuf[lIdx + 13] = 0.85;
        lIdx += 14;
      }
    }

    // 2. Monumental Astral Choir Gate Rose Portal at Z = choirGateZ
    const gz = cell.vault.choirGateZ;
    const gr = cell.vault.choirGateRadius;
    const gateSegs = 16;
    const gateCol = sim.choirGateOpen ? [1.0, 0.84, 0.38] : [0.24, 0.68, 0.95];
    for (let s = 0; s < gateSegs; s++) {
      const a = (s / gateSegs) * Math.PI * 2 + sim.elapsedSec * (sim.choirGateOpen ? 1.1 : 0.25);
      const gx = Math.cos(a) * gr;
      const gy = Math.sin(a) * gr;
      dynBuilder.pushBox(gx, gy, gz, 0.42, 0.42, 0.38, gateCol, 2.0);
    }
    if (sim.choirGateOpen) {
      // Glowing Astral Choir Core Portal Disc
      for (let s = 0; s < gateSegs; s++) {
        const a0 = (s / gateSegs) * Math.PI * 2;
        const a1 = ((s + 1) / gateSegs) * Math.PI * 2;
        dynBuilder.pushTri(
          [0, 0, gz + 0.1],
          [Math.cos(a0) * (gr - 0.35), Math.sin(a0) * (gr - 0.35), gz + 0.1],
          [Math.cos(a1) * (gr - 0.35), Math.sin(a1) * (gr - 0.35), gz + 0.1],
          [0.45, 0.95, 1.0],
          2.0,
          [0, 0, 1]
        );
      }
    }

    // 3. Stalking Porcelain-Mask Sentinel (Ivory-porcelain mask + obsidian mantle + crimson/cyan visor + rotating halo)
    const sx = sim.sentinel.x, sy = sim.sentinel.y, sz = sim.sentinel.z;
    const stunned = sim.sentinel.stunTimer > 0;
    const maskCol = stunned ? [0.55, 0.92, 1.0] : [0.94, 0.92, 0.88];
    const eyeCol = stunned ? [0.25, 0.96, 1.0] : [1.0, 0.22, 0.34];
    // Sculpted Porcelain Mask Faceplate
    dynBuilder.pushBox(sx, sy + 0.25, sz, 0.72, 0.95, 0.52, maskCol, 3.0);
    // Glowing Eye Slit & Brow Crown
    dynBuilder.pushBox(sx, sy + 0.42, sz + 0.54, 0.56, 0.14, 0.08, eyeCol, 2.0);
    // Obsidian Floating Cloak Shards
    for (let k = -1; k <= 1; k++) {
      dynBuilder.pushBox(sx + k * 0.55, sy - 0.85, sz - 0.1, 0.24, 0.65, 0.28, [0.14, 0.17, 0.28], 3.0);
    }
    // Rotating Bronze/Porcelain Acoustic Halo Blades
    for (let h = 0; h < 6; h++) {
      const ha = sim.sentinel.haloAngle + (h / 6) * Math.PI * 2;
      dynBuilder.pushBox(
        sx + Math.cos(ha) * 1.45,
        sy + 0.25 + Math.sin(ha) * 1.45,
        sz - 0.25,
        0.18, 0.18, 0.18,
        eyeCol,
        2.0
      );
    }

    // 4. Player Harmonic Acolyte Avatar (oriented to active cardinal gravity plane!)
    const pUp = GRAVITY_PLANES[sim.planeIndex].up;
    const px = sim.player.x, py = sim.player.y, pz = sim.player.z;
    dynBuilder.pushBox(px, py, pz, 0.42, 0.42, 0.42, [0.35, 0.94, 1.0], 2.0);
    dynBuilder.pushBox(
      px + pUp[0] * 0.58,
      py + pUp[1] * 0.58,
      pz,
      0.28, 0.28, 0.28,
      [1.0, 0.82, 0.36],
      1.0
    );

    // 5. Expanding 3D Cyan/Gold Acoustic Wave Rings (3 orthogonal great-circle wave rings per pulse!)
    for (const ring of sim.acousticRings) {
      const alpha = clamp(ring.life / ring.maxLife, 0, 1);
      const segs = 36;
      for (let axis = 0; axis < 3; axis++) {
        const isGold = axis === 1;
        const cr = isGold ? 1.0 : 0.34;
        const cg = isGold ? 0.82 : 0.95;
        const cb = isGold ? 0.34 : 1.0;
        for (let s = 0; s < segs; s++) {
          if (lIdx + 14 > lineBuf.length) break;
          const a0 = (s / segs) * Math.PI * 2;
          const a1 = ((s + 1) / segs) * Math.PI * 2;
          const c0 = Math.cos(a0) * ring.r, s0 = Math.sin(a0) * ring.r;
          const c1 = Math.cos(a1) * ring.r, s1 = Math.sin(a1) * ring.r;
          let x0 = ring.x, y0 = ring.y, z0 = ring.z;
          let x1 = ring.x, y1 = ring.y, z1 = ring.z;
          if (axis === 0) {
            x0 += c0; z0 += s0; x1 += c1; z1 += s1;
          } else if (axis === 1) {
            x0 += c0; y0 += s0; x1 += c1; y1 += s1;
          } else {
            y0 += c0; z0 += s0; y1 += c1; z1 += s1;
          }
          lineBuf[lIdx] = x0; lineBuf[lIdx + 1] = y0; lineBuf[lIdx + 2] = z0;
          lineBuf[lIdx + 3] = cr; lineBuf[lIdx + 4] = cg; lineBuf[lIdx + 5] = cb; lineBuf[lIdx + 6] = alpha;
          lineBuf[lIdx + 7] = x1; lineBuf[lIdx + 8] = y1; lineBuf[lIdx + 9] = z1;
          lineBuf[lIdx + 10] = cr; lineBuf[lIdx + 11] = cg; lineBuf[lIdx + 12] = cb; lineBuf[lIdx + 13] = alpha;
          lIdx += 14;
        }
      }
    }

    // 6. Sparks & Ambient Astral Dust Motes
    for (const sp of sim.sparks) {
      if (pIdx + 7 > pointBuf.length) break;
      const a = clamp(sp.life / sp.maxLife, 0, 1);
      pointBuf[pIdx] = sp.x; pointBuf[pIdx + 1] = sp.y; pointBuf[pIdx + 2] = sp.z;
      pointBuf[pIdx + 3] = sp.gold ? 1.0 : 0.36;
      pointBuf[pIdx + 4] = sp.gold ? 0.82 : 0.96;
      pointBuf[pIdx + 5] = sp.gold ? 0.32 : 1.0;
      pointBuf[pIdx + 6] = a;
      pIdx += 7;
    }
    for (const m of sim.motes) {
      if (pIdx + 7 > pointBuf.length) break;
      pointBuf[pIdx] = m.x; pointBuf[pIdx + 1] = m.y; pointBuf[pIdx + 2] = m.z;
      pointBuf[pIdx + 3] = m.gold ? 1.0 : 0.42;
      pointBuf[pIdx + 4] = m.gold ? 0.80 : 0.92;
      pointBuf[pIdx + 5] = m.gold ? 0.38 : 1.0;
      pointBuf[pIdx + 6] = 0.55;
      pIdx += 7;
    }

    // Camera ViewProj with smooth cardinal roll up-vector
    const aspect = glCanvas.width / glCanvas.height;
    const proj = mat4Perspective((cell.display.fovDeg * Math.PI) / 180, aspect, cell.display.nearClip, cell.display.farClip);
    const lookTarget = [
      sim.player.x * 0.45,
      sim.player.y * 0.45,
      sim.player.z - 6.8
    ];
    const view = mat4LookAt(sim.camEye, lookTarget, sim.camUp);
    const viewProj = mat4Mul(proj, view);

    const ringUniform = new Float32Array(16);
    for (let i = 0; i < 4; i++) {
      const r = sim.acousticRings[sim.acousticRings.length - 1 - i];
      if (r) {
        ringUniform[i * 4] = r.x;
        ringUniform[i * 4 + 1] = r.y;
        ringUniform[i * 4 + 2] = r.z;
        ringUniform[i * 4 + 3] = r.r;
      }
    }

    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(0.05, 0.08, 0.16, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    let draws = 0;
    gl.useProgram(sanctumProg);
    gl.uniformMatrix4fv(uSanctum.viewProj, false, viewProj);
    gl.uniform3fv(uSanctum.camPos, sim.camEye);
    gl.uniform3f(uSanctum.playerPos, sim.player.x, sim.player.y, sim.player.z);
    gl.uniform3f(uSanctum.sentinelPos, sim.sentinel.x, sim.sentinel.y, sim.sentinel.z);
    gl.uniform4fv(uSanctum.ringData, ringUniform);
    gl.uniform1f(uSanctum.runeIllum, sim.runeIllum);
    gl.uniform1f(uSanctum.choirOpen, sim.choirGateOpen ? 1.0 : 0.0);
    gl.uniform1f(uSanctum.time, sim.elapsedSec);

    gl.bindVertexArray(solidVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, solidVbo);
    // Draw static vault architecture + dynamic bells/sentinel/choir gate
    const totalFloats = staticBuilder.idx + dynBuilder.idx;
    const combined = new Float32Array(totalFloats);
    combined.set(staticBuilder.buf.subarray(0, staticBuilder.idx), 0);
    combined.set(dynBuilder.buf.subarray(0, dynBuilder.idx), staticBuilder.idx);
    gl.bufferData(gl.ARRAY_BUFFER, combined, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, totalFloats / 10);
    draws++;

    // Additive 3D Acoustic Wave Rings & Astral Sparks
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
      gl.uniform1f(uFx.pointSize, 14.0);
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

  function drawSanctumHud(ctx) {
    const W = stageCanvas.width;
    const plane = GRAVITY_PLANES[sim.planeIndex];
    ctx.save();

    const topGrad = ctx.createLinearGradient(0, 0, 0, 88);
    topGrad.addColorStop(0, "rgba(6, 10, 22, 0.86)");
    topGrad.addColorStop(1, "rgba(6, 10, 22, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 88);

    // Top-left title & active gravity plane badge
    ctx.fillStyle = "#58eeff";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION UNWOUND SANCTUM 3D // WEBGL2 4-PLANE GRAVITY VAULT & MODAL ACOUSTICS", 18, 19);
    ctx.fillStyle = "#f4f8ff";
    ctx.font = "700 16.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("UNWOUND SANCTUM 3D: Gravity-Flip Bell Vault & Sentinel", 18, 39);

    ctx.fillStyle = plane.color;
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `ACTIVE GRAVITY: ${plane.label}  |  SENTINEL: ${sim.sentinel.stunTimer > 0 ? `STUNNED (${sim.sentinel.stunTimer.toFixed(1)}s)` : "STALKING"}  |  CYCLE ${sim.vaultCycle}`,
      18,
      58
    );

    // Top-center 6 Bronze Resonance Bells Choir Tracker
    const mW = 368, mX = (W - mW) * 0.5, mY = 14;
    ctx.fillStyle = "rgba(9, 15, 30, 0.88)";
    ctx.strokeStyle = sim.choirGateOpen ? "#ffc858" : "rgba(88, 238, 255, 0.45)";
    ctx.beginPath();
    ctx.roundRect(mX, mY, mW, 52, 9);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = sim.choirGateOpen ? "#ffd670" : "#dbf6ff";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText(
      sim.choirGateOpen ? "ASTRAL CHOIR GATE: UNLOCKED" : `BRONZE RESONANCE BELLS (${sim.bellsHarmonized}/6 HARMONIZED)`,
      mX + mW * 0.5,
      mY + 15
    );

    for (let i = 0; i < sim.bells.length; i++) {
      const b = sim.bells[i];
      const cx = mX + 42 + i * 57;
      const cy = mY + 34;
      ctx.fillStyle = b.harmonized ? "#ffc858" : "rgba(28, 42, 72, 0.95)";
      ctx.strokeStyle = b.harmonized ? "#58eeff" : "rgba(140, 175, 220, 0.45)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = b.harmonized ? "#091322" : "#b8d0ee";
      ctx.font = "700 9.5px Consolas, 'Courier New', monospace";
      ctx.fillText(["F", "E", "C", "W", "C", "F"][i], cx, cy + 3.5);
    }
    ctx.textAlign = "left";

    // Top-right Score, FPS, Sentinel Stuns & Choir Gates
    ctx.fillStyle = "rgba(9, 15, 30, 0.88)";
    ctx.strokeStyle = "rgba(255, 196, 88, 0.46)";
    ctx.beginPath();
    ctx.roundRect(W - 332, 14, 314, 54, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#4effb0";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 318, 31);
    ctx.fillStyle = "#ffc458";
    ctx.fillText(`STUNS ${sim.sentinelStuns} | GATES ${sim.choirGatesUnlocked}`, W - 252, 31);
    ctx.fillStyle = "#58eeff";
    ctx.textAlign = "right";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 28, 31);
    ctx.textAlign = "left";

    ctx.fillStyle = "#cfe4ff";
    ctx.font = "600 10px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `INTEGRITY ${sim.integrity}% | RUNE LUMEN ${(sim.runeIllum * 100).toFixed(0)}% | ${sim.autopilot ? "AI NAVIGATOR" : "MANUAL"}`,
      W - 318,
      54
    );

    ctx.fillStyle = "#ffe094";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText(`STATUS: ${sim.status}`, 18, 77);

    ctx.restore();
  }

  function renderComposite(checkErr = false) {
    renderWebGLSanctum(checkErr);
    stageCtx.drawImage(glCanvas, 0, 0, stageCanvas.width, stageCanvas.height);
    drawSanctumHud(stageCtx);
  }

  function syncUi() {
    for (let i = 0; i < btnPlanes.length; i++) {
      if (btnPlanes[i]) btnPlanes[i].classList.toggle("active", sim.planeIndex === i);
    }
    if (btnAuto) {
      btnAuto.classList.toggle("active", sim.autopilot);
      btnAuto.textContent = sim.autopilot ? "AI NAVIGATOR: ON [P]" : "AI NAVIGATOR [P]";
    }
    if (btnAudio) {
      btnAudio.textContent = audio.muted ? "MUTED [M]" : "MODAL BELLS [M]";
    }
  }

  // Interactive Controls
  btnPlanes.forEach((btn, idx) => {
    if (!btn) return;
    btn.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      flipGravityPlane(idx);
    });
  });
  if (btnStrike) {
    btnStrike.addEventListener("click", () => {
      audio.unlock();
      triggerBellStrike();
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
  stageCanvas.addEventListener("pointerdown", () => {
    audio.unlock();
    triggerBellStrike();
  });

  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    keys.add(e.code);
    if (e.code === "Digit1") { sim.autopilot = false; flipGravityPlane(0); }
    else if (e.code === "Digit2") { sim.autopilot = false; flipGravityPlane(1); }
    else if (e.code === "Digit3") { sim.autopilot = false; flipGravityPlane(2); }
    else if (e.code === "Digit4") { sim.autopilot = false; flipGravityPlane(3); }
    else if (e.code === "KeyQ") { sim.autopilot = false; flipGravityPlane(sim.planeIndex - 1); }
    else if (e.code === "KeyE") { sim.autopilot = false; flipGravityPlane(sim.planeIndex + 1); }
    else if (e.code === "Space") { triggerBellStrike(); }
    else if (e.code === "KeyP") { sim.autopilot = !sim.autopilot; syncUi(); }
    else if (e.code === "KeyM") { audio.muted = !audio.muted; syncUi(); }
    else if (e.code === "KeyR") { resetSimulation(sim.seed); }
    else if (["KeyW", "KeyA", "KeyS", "KeyD"].includes(e.code)) { sim.autopilot = false; syncUi(); }
  });
  window.addEventListener("keyup", (e) => keys.delete(e.code));

  function buildTeleionState() {
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      gravity_plane: GRAVITY_PLANES[sim.planeIndex].label,
      bells_harmonized: sim.bellsHarmonized,
      bells_struck_total: sim.bellsStruckTotal,
      sentinel_stuns: sim.sentinelStuns,
      choir_gate_open: sim.choirGateOpen,
      choir_gates_unlocked: sim.choirGatesUnlocked,
      vault_cycle: sim.vaultCycle,
      integrity: sim.integrity,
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
      gravity_plane: st.gravity_plane,
      bells_harmonized: st.bells_harmonized,
      sentinel_stuns: st.sentinel_stuns,
      choir_gates_unlocked: st.choir_gates_unlocked,
      entities: 2 + sim.bells.length + sim.acousticRings.length + sim.sparks.length,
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

bootUnwoundSanctum3D().catch((err) => {
  console.error("[UNWOUND SANCTUM 3D] Boot failed:", err);
});
