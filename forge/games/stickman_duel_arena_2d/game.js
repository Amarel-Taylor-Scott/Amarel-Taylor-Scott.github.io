/**
 * KINETIC STICKMAN 2D: Inverse-Kinematics Duel & Contrast Arena (stickman_duel_arena_2d)
 * Crisp 60fps 2D Canvas + WebGL-style additive rim-lit articulated stickman martial & parkour arena:
 * - True 2-bone analytical Inverse Kinematics (hip->knee->ankle, shoulder->elbow->wrist) + Verlet cloth sash
 * - High-contrast obsidian monolith platforms & 2 destructible multi-slat suspension bridges over ember chasm
 * - Golden Ember vs Silver Arc-Lightning blade ribbons, slow-motion parry shockwaves, split duel momentum meter
 * - Synthesized WebAudio Japanese taiko drums, metallic clash FM harmonics & arc-lightning crackle
 * - Full keyboard/mouse/button player controls + deterministic AI Duel Master autopilot & harness hooks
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

/**
 * Analytical 2-Bone Law-of-Cosines Inverse Kinematics Solver in 2D
 * Returns mid-joint (knee/elbow) and clamped end-effector (ankle/wrist).
 */
function solveTwoBoneIK(rootX, rootY, targetX, targetY, lenA, lenB, bendDir = 1) {
  let dx = targetX - rootX;
  let dy = targetY - rootY;
  let dist = Math.hypot(dx, dy);
  const minReach = Math.abs(lenA - lenB) + 0.5;
  const maxReach = lenA + lenB - 0.3;
  if (dist < 1e-4) {
    dx = 0;
    dy = 1;
    dist = minReach;
  }
  const clampedDist = clamp(dist, minReach, maxReach);
  const ux = dx / dist;
  const uy = dy / dist;
  const endX = rootX + ux * clampedDist;
  const endY = rootY + uy * clampedDist;

  const cosA = clamp(
    (lenA * lenA + clampedDist * clampedDist - lenB * lenB) / (2 * lenA * clampedDist),
    -1,
    1
  );
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const px = -uy * bendDir;
  const py = ux * bendDir;

  const midX = rootX + (ux * cosA + px * sinA) * lenA;
  const midY = rootY + (uy * cosA + py * sinA) * lenA;
  return { midX, midY, endX, endY };
}

class TaikoDuelAudio {
  constructor(cfg) {
    this.cfg = cfg;
    this.events = [];
    this.lastByType = new Map();
    this.ctx = null;
    this.noiseBuffer = null;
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
      const len = Math.floor(sr * 1.2);
      this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
      const ch = this.noiseBuffer.getChannelData(0);
      let s = 48271;
      for (let i = 0; i < len; i++) {
        s = (s * 16807) % 2147483647;
        ch[i] = (s / 1073741823.5) - 1;
      }
    } catch {
      this.ctx = null;
    }
  }
  emit(type, intensity, elapsedSec) {
    const t = Number((elapsedSec || 0).toFixed(4));
    const norm = clamp(intensity !== undefined ? intensity : 0.85, 0.08, 1.3);
    const prev = this.lastByType.get(type);
    if (prev !== undefined && t - prev < this.cfg.minEventIntervalSec) return;
    this.lastByType.set(type, t);
    if (this.events.length >= this.cfg.eventCapacity) this.events.shift();
    this.events.push({ t, type, intensity: Number(norm.toFixed(3)) });
    this._playVoice(type, norm);
  }
  _playVoice(type, intensity) {
    if (this.muted || !this.ctx || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const gainBase = this.cfg.masterGain * clamp(intensity, 0.1, 1.25);
    try {
      if (type === "hit" || type === "boss_slam" || type === "explosion") {
        // Deep resonant Taiko drum membrane + rim slap
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        const f0 = type === "explosion" ? this.cfg.taikoBaseHz * 1.35 : this.cfg.taikoBaseHz * 1.55;
        osc.type = "sine";
        osc.frequency.setValueAtTime(f0, now);
        osc.frequency.exponentialRampToValueAtTime(this.cfg.taikoBaseHz * 0.52, now + 0.34);
        g.gain.setValueAtTime(Math.max(0.0001, gainBase * 1.15), now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.4);

        if (this.noiseBuffer) {
          const nsrc = this.ctx.createBufferSource();
          nsrc.buffer = this.noiseBuffer;
          const flt = this.ctx.createBiquadFilter();
          flt.type = "bandpass";
          flt.frequency.value = type === "explosion" ? 620 : 1250;
          const ng = this.ctx.createGain();
          ng.gain.setValueAtTime(gainBase * 0.55, now);
          ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
          nsrc.connect(flt);
          flt.connect(ng);
          ng.connect(this.ctx.destination);
          nsrc.start(now);
          nsrc.stop(now + 0.16);
        }
      } else if (type === "shockwave" || type === "wave_clear") {
        // Metallic Katana Parry Bell Harmonics
        for (const ratio of [1.0, 1.414, 2.18]) {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(this.cfg.clashBaseHz * ratio, now);
          osc.frequency.exponentialRampToValueAtTime(this.cfg.clashBaseHz * ratio * 0.96, now + 0.45);
          g.gain.setValueAtTime(gainBase * 0.42, now);
          g.gain.exponentialRampToValueAtTime(0.0001, now + 0.46);
          osc.connect(g);
          g.connect(this.ctx.destination);
          osc.start(now);
          osc.stop(now + 0.48);
        }
      } else {
        // Whoosh slash / dash / arc lightning crackle
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = type === "boost" ? "sawtooth" : "triangle";
        osc.frequency.setValueAtTime(type === "slash" ? 520 : 680, now);
        osc.frequency.exponentialRampToValueAtTime(185, now + 0.18);
        g.gain.setValueAtTime(gainBase * 0.5, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.21);
      }
    } catch {
      // Headless safe fallback
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

async function bootKineticStickmanArena() {
  const stageCanvas = document.getElementById("stage-canvas");
  const ctx = stageCanvas.getContext("2d");

  const resp = await fetch("./cartridge.json");
  const cartDoc = await resp.json();
  const cell = resolveGridCell(cartDoc);

  stageCanvas.width = cell.display.canvasWidth;
  stageCanvas.height = cell.display.canvasHeight;

  const params = new URLSearchParams(window.location.search);
  const initialAutopilot = params.get("autopilot") === "1" || params.get("ai") === "1";
  const initialSeed = Number(params.get("seed")) || cell.timing.defaultSeed;

  const rng = new SeededRng(initialSeed);
  const audio = new TaikoDuelAudio(cell.audio);

  const btnStrike = document.getElementById("btn-strike");
  const btnParry = document.getElementById("btn-parry");
  const btnSlam = document.getElementById("btn-slam");
  const btnAuto = document.getElementById("btn-auto");
  const btnAudio = document.getElementById("btn-audio");

  // Solid obsidian monolith platforms
  const platforms = [
    { id: "west_bastion", x: 64, y: 518, w: 268, h: 172, kind: "monolith" },
    { id: "center_sanctum", x: 492, y: 492, w: 296, h: 198, kind: "monolith" },
    { id: "east_bastion", x: 948, y: 518, w: 268, h: 172, kind: "monolith" },
    { id: "west_upper_ledge", x: 146, y: 344, w: 212, h: 24, kind: "ledge" },
    { id: "east_upper_ledge", x: 922, y: 344, w: 212, h: 24, kind: "ledge" },
    { id: "sky_shrine_arch", x: 526, y: 248, w: 228, h: 22, kind: "ledge" }
  ];

  const bridgeSpecs = [
    { id: "west_bridge", x0: 332, y0: 520, x1: 492, y1: 494 },
    { id: "east_bridge", x0: 788, y0: 494, x1: 948, y1: 520 }
  ];

  const keys = new Set();

  const sim = {
    seed: initialSeed,
    autopilot: initialAutopilot,
    frame: 0,
    elapsedSec: 0,
    fps: 60,
    score: 0,
    round: 1,
    momentum: 0.54, // 0 = Arc Rival full dominance, 1 = Golden Ember Hero dominance
    timeScale: 1.0,
    slowMoTimer: 0,
    hitStopTimer: 0,
    cameraShake: 0,
    parriesLanded: 0,
    kosScored: 0,
    slatsShattered: 0,
    comboCount: 0,
    comboTimer: 0,
    status: "IK DUEL ENGAGED",
    bridges: [],
    fighters: [],
    sparks: [],
    shockwaves: [],
    debris: [],
    motes: []
  };

  function createFighter(opts) {
    const nodes = [];
    for (let i = 0; i < cell.ik.scarfNodes; i++) {
      nodes.push({ x: opts.x - opts.facing * i * 6, y: opts.y - 68, px: opts.x - opts.facing * i * 6, py: opts.y - 68 });
    }
    return {
      id: opts.id,
      name: opts.name,
      team: opts.team, // "ember" | "arc"
      isBoss: Boolean(opts.isBoss),
      coreColor: opts.coreColor,
      rimColor: opts.rimColor,
      glowColor: opts.glowColor,
      x: opts.x,
      y: opts.y,
      vx: 0,
      vy: 0,
      facing: opts.facing,
      onGround: false,
      jumpsLeft: 2,
      hp: opts.maxHp,
      maxHp: opts.maxHp,
      stridePhase: opts.phase || 0,
      comboStep: 0,
      attackTimer: 0,
      attackCooldown: 0,
      attackKind: "slash", // "slash" | "kick" | "thrust" | "slam"
      attackHitDone: false,
      parryTimer: 0,
      parryCooldown: 0,
      dashTimer: 0,
      dashCooldown: 0,
      slamActive: false,
      slamCooldown: 0,
      stunTimer: 0,
      flashTimer: 0,
      aiThinkTimer: 0,
      bladeTrail: [],
      footL: { x: opts.x - 10, y: opts.y },
      footR: { x: opts.x + 10, y: opts.y },
      scarf: nodes,
      pose: null
    };
  }

  function buildBridges() {
    sim.bridges = [];
    const count = cell.arena.bridgeSlatCount;
    for (const b of bridgeSpecs) {
      const slats = [];
      const totalW = b.x1 - b.x0;
      const slatW = totalW / count;
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        const archSag = Math.sin(t * Math.PI) * 10;
        const baseY = lerp(b.y0, b.y1, t) + archSag;
        slats.push({
          x: b.x0 + i * slatW,
          w: slatW - 2,
          baseY,
          sag: 0,
          sagVel: 0,
          hp: cell.arena.slatMaxHp,
          broken: false,
          respawnTimer: 0
        });
      }
      sim.bridges.push({ id: b.id, x0: b.x0, x1: b.x1, slats });
    }
  }

  function spawnArcChallengers() {
    const rivalHp = cell.combat.rivalBaseHp + (sim.round - 1) * 28;
    const rival = createFighter({
      id: "raiju_arc",
      name: `RAIJU ARC MK-${sim.round}`,
      team: "arc",
      isBoss: true,
      coreColor: "#0e1526",
      rimColor: "#66eeff",
      glowColor: "rgba(92, 236, 255, 0.85)",
      x: 1036,
      y: 516,
      facing: -1,
      maxHp: rivalHp,
      phase: 1.7
    });
    const acolyte = createFighter({
      id: `arc_vanguard_${sim.round}`,
      name: "SILVER ACOLYTE",
      team: "arc",
      isBoss: false,
      coreColor: "#10182b",
      rimColor: "#b8dcff",
      glowColor: "rgba(165, 215, 255, 0.78)",
      x: 640,
      y: 246,
      facing: -1,
      maxHp: cell.combat.acolyteHp + (sim.round - 1) * 12,
      phase: 3.1
    });
    return [rival, acolyte];
  }

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || sim.seed || cell.timing.defaultSeed;
    rng.reset(sim.seed);
    audio.reset();
    sim.frame = 0;
    sim.elapsedSec = 0;
    sim.score = 0;
    sim.round = 1;
    sim.momentum = 0.54;
    sim.timeScale = 1.0;
    sim.slowMoTimer = 0;
    sim.hitStopTimer = 0;
    sim.cameraShake = 0;
    sim.parriesLanded = 0;
    sim.kosScored = 0;
    sim.slatsShattered = 0;
    sim.comboCount = 0;
    sim.comboTimer = 0;
    sim.status = "IK DUEL ENGAGED";
    sim.sparks.length = 0;
    sim.shockwaves.length = 0;
    sim.debris.length = 0;
    buildBridges();

    const hero = createFighter({
      id: "kensei_ember",
      name: "KENSEI EMBER",
      team: "ember",
      isBoss: true,
      coreColor: "#141018",
      rimColor: "#ffbe48",
      glowColor: "rgba(255, 174, 56, 0.90)",
      x: 224,
      y: 516,
      facing: 1,
      maxHp: cell.combat.heroMaxHp,
      phase: 0
    });

    sim.fighters = [hero, ...spawnArcChallengers()];

    sim.motes = [];
    for (let i = 0; i < cell.arena.ambientMotes; i++) {
      const warm = i % 2 === 0;
      sim.motes.push({
        x: rng.range(40, stageCanvas.width - 40),
        y: rng.range(40, stageCanvas.height - 60),
        vx: rng.range(-22, 22),
        vy: rng.range(-36, -12),
        r: rng.range(1.4, 3.4),
        warm
      });
    }

    for (const f of sim.fighters) {
      updateFighterIKPose(f, 1 / 60);
    }
    syncUi();
  }

  function emitSparks(x, y, count, colorA, colorB, speedScale = 1.0) {
    for (let i = 0; i < count; i++) {
      if (sim.sparks.length >= cell.arena.maxSparks) sim.sparks.shift();
      const ang = rng.range(0, Math.PI * 2);
      const spd = rng.range(90, 420) * speedScale;
      sim.sparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 65,
        life: rng.range(0.24, 0.56),
        maxLife: 0.56,
        color: (i % 2 === 0) ? colorA : colorB,
        size: rng.range(1.8, 4.2)
      });
    }
  }

  function emitShockwave(x, y, maxR, color, thickness = 4.5) {
    if (sim.shockwaves.length >= cell.arena.maxShockwaves) sim.shockwaves.shift();
    sim.shockwaves.push({ x, y, r: 10, maxR, life: 0.42, maxLife: 0.42, color, thickness });
  }

  function damageBridgesInRadius(cx, cy, radius, dmg, isSlam = false) {
    for (const b of sim.bridges) {
      for (const s of b.slats) {
        if (s.broken) continue;
        const sx = s.x + s.w * 0.5;
        const sy = s.baseY + s.sag;
        const d = Math.hypot(sx - cx, sy - cy);
        if (d <= radius) {
          s.sagVel += isSlam ? 210 : 95;
          s.hp -= dmg * (1 - (d / radius) * 0.45);
          if (s.hp <= 0) {
            s.broken = true;
            s.respawnTimer = cell.arena.slatRespawnSec;
            sim.slatsShattered++;
            sim.score += cell.combat.slatBreakScore;
            audio.emit("explosion", 0.92, sim.elapsedSec);
            emitSparks(sx, sy, 14, "#ffbe48", "#ff682c", 0.95);
            for (let k = 0; k < 3; k++) {
              sim.debris.push({
                x: sx + rng.range(-8, 8),
                y: sy,
                vx: rng.range(-150, 150),
                vy: rng.range(-240, -60),
                rot: rng.range(0, Math.PI),
                vrot: rng.range(-9, 9),
                w: rng.range(9, 16),
                h: rng.range(4, 7),
                life: 1.25
              });
            }
          }
        }
      }
    }
  }

  function sampleSupportSurfaceY(x, prevY, nextY) {
    // Check solid platforms (one-way ledges + monolith tops)
    let bestY = null;
    let bestSlat = null;
    for (const p of platforms) {
      if (x >= p.x - 8 && x <= p.x + p.w + 8) {
        if (prevY <= p.y + 14 && nextY >= p.y) {
          if (bestY === null || p.y < bestY) bestY = p.y;
        }
      }
    }
    for (const b of sim.bridges) {
      for (const s of b.slats) {
        if (s.broken) continue;
        if (x >= s.x - 3 && x <= s.x + s.w + 3) {
          const sy = s.baseY + s.sag;
          if (prevY <= sy + 18 && nextY >= sy - 2) {
            if (bestY === null || sy < bestY) {
              bestY = sy;
              bestSlat = s;
            }
          }
        }
      }
    }
    return { y: bestY, slat: bestSlat };
  }

  function triggerFighterStrike(f) {
    if (f.stunTimer > 0 || f.attackCooldown > 0 || f.slamActive) return;
    const kinds = ["slash", "kick", "thrust"];
    f.attackKind = kinds[f.comboStep % kinds.length];
    f.comboStep = (f.comboStep + 1) % kinds.length;
    f.attackTimer = cell.combat.strikeActiveSec;
    f.attackCooldown = cell.combat.strikeCooldownSec;
    f.attackHitDone = false;
    f.vx += f.facing * 135;
    audio.emit("slash", 0.88, sim.elapsedSec);
  }

  function triggerFighterParry(f) {
    if (f.stunTimer > 0 || f.parryCooldown > 0) return;
    f.parryTimer = cell.combat.parryWindowSec;
    f.parryCooldown = cell.combat.parryCooldownSec;
    emitShockwave(f.x, f.y - 44, 52, f.team === "ember" ? "#ffdf88" : "#88f4ff", 2.5);
    audio.emit("dash", 0.72, sim.elapsedSec);
  }

  function triggerFighterSlam(f) {
    if (f.stunTimer > 0 || f.slamCooldown > 0) return;
    if (f.onGround) {
      f.vy = -520;
      f.onGround = false;
    }
    f.slamActive = true;
    f.slamCooldown = cell.combat.slamCooldownSec;
    f.vy = Math.max(f.vy, cell.combat.slamSpeed * 0.68);
    audio.emit("boost", 0.96, sim.elapsedSec);
  }

  function triggerFighterJump(f) {
    if (f.stunTimer > 0) return;
    if (f.onGround) {
      f.vy = -cell.physics.jumpSpeed;
      f.onGround = false;
      f.jumpsLeft = 1;
      emitSparks(f.x, f.y, 7, f.rimColor, "#ffffff", 0.55);
      audio.emit("dash", 0.65, sim.elapsedSec);
    } else if (f.x <= cell.arena.leftWallX + 24 || f.x >= cell.arena.rightWallX - 24) {
      const dir = f.x <= cell.arena.leftWallX + 24 ? 1 : -1;
      f.vx = dir * cell.physics.wallKickVx;
      f.vy = -cell.physics.wallKickVy;
      f.facing = dir;
      emitSparks(f.x, f.y - 30, 10, f.rimColor, "#ffffff", 0.75);
      audio.emit("boost", 0.82, sim.elapsedSec);
    } else if (f.jumpsLeft > 0) {
      f.vy = -cell.physics.doubleJumpSpeed;
      f.jumpsLeft = 0;
      emitShockwave(f.x, f.y - 22, 46, f.rimColor, 2.2);
      audio.emit("dash", 0.75, sim.elapsedSec);
    }
  }

  function updateFighterIKPose(f, dt) {
    const ik = cell.ik;
    const speedRatio = clamp(Math.abs(f.vx) / cell.physics.moveSpeed, 0, 1.3);
    if (f.onGround && Math.abs(f.vx) > 18) {
      f.stridePhase += dt * ik.strideFreq * (0.65 + 0.7 * speedRatio);
    } else {
      f.stridePhase += dt * 2.4;
    }

    const lean = clamp(f.vx / 520, -0.34, 0.34) + (f.attackTimer > 0 ? f.facing * 0.24 : 0);
    const crouch = f.parryTimer > 0 ? 7 : f.slamActive ? -6 : Math.sin(f.stridePhase * 2) * 2.5 * speedRatio;
    const hipX = f.x;
    const hipY = f.y - ik.hipHeightRest + crouch;

    const shoulderX = hipX + Math.sin(lean) * ik.torsoLen;
    const shoulderY = hipY - Math.cos(lean) * ik.torsoLen;
    const headX = shoulderX + Math.sin(lean * 0.8) * (ik.headRadius + 5);
    const headY = shoulderY - Math.cos(lean * 0.8) * (ik.headRadius + 5);

    // Foot targets for 2-bone leg IK
    let footLTx, footLTy, footRTx, footRTy;
    if (!f.onGround) {
      footLTx = hipX - f.facing * 14 + f.vx * 0.025;
      footLTy = hipY + ik.hipHeightRest * 0.82;
      footRTx = hipX + f.facing * 16 + f.vx * 0.03;
      footRTy = hipY + ik.hipHeightRest * 0.70;
    } else {
      const sL = Math.sin(f.stridePhase);
      const sR = Math.sin(f.stridePhase + Math.PI);
      footLTx = hipX - 8 + sL * ik.strideAmpX * speedRatio * f.facing;
      footLTy = f.y - Math.max(0, Math.cos(f.stridePhase)) * ik.strideLiftY * speedRatio;
      footRTx = hipX + 8 + sR * ik.strideAmpX * speedRatio * f.facing;
      footRTy = f.y - Math.max(0, Math.cos(f.stridePhase + Math.PI)) * ik.strideLiftY * speedRatio;
    }

    // Roundhouse kick overrides lead leg IK target!
    if (f.attackTimer > 0 && f.attackKind === "kick") {
      const p = 1 - f.attackTimer / cell.combat.strikeActiveSec;
      const arc = Math.sin(p * Math.PI);
      footRTx = hipX + f.facing * (24 + arc * 44);
      footRTy = hipY - 12 - arc * 22;
    }

    f.footL.x = lerp(f.footL.x, footLTx, 0.45);
    f.footL.y = lerp(f.footL.y, footLTy, 0.45);
    f.footR.x = lerp(f.footR.x, footRTx, 0.48);
    f.footR.y = lerp(f.footR.y, footRTy, 0.48);

    const legBend = f.facing >= 0 ? 1 : -1;
    const legL = solveTwoBoneIK(hipX - 4, hipY, f.footL.x, f.footL.y, ik.thighLen, ik.shinLen, legBend);
    const legR = solveTwoBoneIK(hipX + 4, hipY, f.footR.x, f.footR.y, ik.thighLen, ik.shinLen, legBend);

    // Hand & Weapon 2-Bone Arm IK
    let handFrontX, handFrontY, handBackX, handBackY, bladeAngle;
    if (f.parryTimer > 0) {
      // Defensive cross-guard parry stance
      handFrontX = shoulderX + f.facing * 26;
      handFrontY = shoulderY - 6;
      handBackX = shoulderX + f.facing * 18;
      handBackY = shoulderY + 10;
      bladeAngle = -Math.PI * 0.42 * f.facing + (f.facing > 0 ? 0 : Math.PI);
    } else if (f.slamActive) {
      handFrontX = shoulderX + f.facing * 12;
      handFrontY = shoulderY - 30;
      handBackX = shoulderX - f.facing * 10;
      handBackY = shoulderY - 22;
      bladeAngle = Math.PI * 0.5;
    } else if (f.attackTimer > 0) {
      const p = 1 - f.attackTimer / cell.combat.strikeActiveSec;
      if (f.attackKind === "slash") {
        const sw = lerp(-1.35, 0.95, p);
        handFrontX = shoulderX + f.facing * Math.cos(sw) * 38;
        handFrontY = shoulderY + Math.sin(sw) * 34;
        bladeAngle = f.facing > 0 ? sw : Math.PI - sw;
      } else if (f.attackKind === "thrust") {
        const ext = Math.sin(p * Math.PI);
        handFrontX = shoulderX + f.facing * (18 + ext * 26);
        handFrontY = shoulderY + 2;
        bladeAngle = f.facing > 0 ? 0.04 : Math.PI - 0.04;
      } else {
        handFrontX = shoulderX - f.facing * 18;
        handFrontY = shoulderY + 8;
        bladeAngle = f.facing > 0 ? 2.4 : Math.PI - 2.4;
      }
      handBackX = shoulderX - f.facing * 16;
      handBackY = shoulderY + 14;
    } else {
      const breath = Math.sin(sim.elapsedSec * 4.2 + f.stridePhase * 0.5) * 3;
      handFrontX = shoulderX + f.facing * 24;
      handFrontY = shoulderY + 12 + breath;
      handBackX = shoulderX - f.facing * 14;
      handBackY = shoulderY + 16 - breath;
      bladeAngle = f.facing > 0 ? -0.58 : Math.PI + 0.58;
    }

    const armBend = f.facing >= 0 ? -1 : 1;
    const armFront = solveTwoBoneIK(shoulderX, shoulderY, handFrontX, handFrontY, ik.upperArmLen, ik.foreArmLen, armBend);
    const armBack = solveTwoBoneIK(shoulderX, shoulderY, handBackX, handBackY, ik.upperArmLen, ik.foreArmLen, -armBend);

    const tipX = armFront.endX + Math.cos(bladeAngle) * ik.bladeLen;
    const tipY = armFront.endY + Math.sin(bladeAngle) * ik.bladeLen;

    // Update weapon ribbon trail
    const trailActive = f.attackTimer > 0 || f.parryTimer > 0 || f.slamActive || Math.hypot(f.vx, f.vy) > 220;
    f.bladeTrail.push({
      hx: armFront.endX,
      hy: armFront.endY,
      tx: tipX,
      ty: tipY,
      life: trailActive ? 0.24 : 0.11,
      maxLife: 0.24
    });
    if (f.bladeTrail.length > 16) f.bladeTrail.shift();

    // Update Verlet cloth sash anchored at shoulder
    const scarf = f.scarf;
    scarf[0].x = shoulderX - f.facing * 3;
    scarf[0].y = shoulderY + 3;
    for (let i = 1; i < scarf.length; i++) {
      const n = scarf[i];
      const vx = (n.x - n.px) * 0.86 - f.facing * 0.85 + Math.sin(sim.elapsedSec * 9 + i) * 0.55;
      const vy = (n.y - n.py) * 0.86 + 0.45;
      n.px = n.x;
      n.py = n.y;
      n.x += vx;
      n.y += vy;
    }
    for (let iter = 0; iter < 3; iter++) {
      scarf[0].x = shoulderX - f.facing * 3;
      scarf[0].y = shoulderY + 3;
      for (let i = 1; i < scarf.length; i++) {
        const a = scarf[i - 1];
        const b = scarf[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1;
        const diff = (d - ik.scarfSegLen) / d;
        b.x -= dx * diff;
        b.y -= dy * diff;
      }
    }

    f.pose = {
      hipX, hipY,
      shoulderX, shoulderY,
      headX, headY,
      legL, legR,
      armFront, armBack,
      tipX, tipY
    };
  }

  function stepFighterAI(f, target, dt) {
    if (!target || f.stunTimer > 0) return 0;
    const dx = target.x - f.x;
    const dy = target.y - f.y;
    const absDx = Math.abs(dx);
    f.facing = dx >= 0 ? 1 : -1;

    const isHero = f.team === "ember";
    let moveDir = 0;

    // Reactive Perfect Parry against incoming enemy strike!
    if (target.attackTimer > 0.03 && absDx < cell.combat.strikeReach + 24 && Math.abs(dy) < 68) {
      const parryChance = isHero ? 0.82 : 0.34;
      if (f.parryCooldown <= 0 && rng.next() < parryChance) {
        triggerFighterParry(f);
        return 0;
      }
    }

    // Chasm avoidance & parkour bridge/ledge navigation
    const overWestGap = f.x > 336 && f.x < 488;
    const overEastGap = f.x > 792 && f.x < 944;
    if ((overWestGap || overEastGap) && f.y > 470 && !f.onGround && f.jumpsLeft > 0 && f.vy > 80) {
      triggerFighterJump(f);
    }

    if (absDx > 82) {
      moveDir = dx > 0 ? 1 : -1;
      // Leap across chasm or up to higher platform
      if (f.onGround && (dy < -75 || ((f.x > 305 && f.x < 345 && moveDir > 0) || (f.x > 935 && f.x < 975 && moveDir < 0)) && rng.next() < 0.25)) {
        triggerFighterJump(f);
      }
      if (isHero && absDx > 240 && f.dashCooldown <= 0) {
        f.dashTimer = cell.physics.dashDurationSec;
        f.dashCooldown = cell.physics.dashCooldownSec;
        f.vx = f.facing * cell.physics.dashSpeed;
        emitSparks(f.x, f.y - 36, 10, f.rimColor, "#ffffff", 0.7);
        audio.emit("dash", 0.85, sim.elapsedSec);
      }
    } else {
      // Close-quarters martial exchange
      if (isHero && !f.onGround && f.y < target.y - 55 && f.slamCooldown <= 0) {
        triggerFighterSlam(f);
      } else if (f.attackCooldown <= 0 && Math.abs(dy) < 74) {
        triggerFighterStrike(f);
      } else if (isHero && f.slamCooldown <= 0 && absDx < 70 && (overWestGap || overEastGap || rng.next() < 0.04)) {
        triggerFighterSlam(f);
      }
    }
    return moveDir;
  }

  function resolveCombatHit(attacker, defender, baseDmg, knockVx, knockVy, isSlam = false) {
    // Check if defender is in active Parry Stance!
    if (defender.parryTimer > 0 && !isSlam) {
      defender.parryTimer = 0;
      attacker.stunTimer = 0.52;
      attacker.vx = -attacker.facing * 360;
      attacker.vy = -210;
      attacker.hp -= cell.combat.parryCounterDamage;
      attacker.flashTimer = 0.24;

      sim.slowMoTimer = cell.combat.parrySlowMoSec;
      sim.hitStopTimer = 0.048;
      sim.cameraShake = 11;
      const cx = (attacker.x + defender.x) * 0.5;
      const cy = (attacker.y + defender.y) * 0.5 - 42;
      emitShockwave(cx, cy, 185, defender.team === "ember" ? "#ffd266" : "#66f0ff", 6.0);
      emitShockwave(cx, cy, 115, "#ffffff", 3.2);
      emitSparks(cx, cy, 34, "#ffbe48", "#66eeff", 1.35);
      audio.emit("shockwave", 1.18, sim.elapsedSec);

      if (defender.team === "ember") {
        sim.parriesLanded++;
        sim.comboCount++;
        sim.comboTimer = 4.0;
        sim.score += cell.combat.parryBonusScore + sim.comboCount * 85;
        sim.momentum = clamp(sim.momentum + cell.combat.momentumShiftParry, 0.05, 0.98);
        sim.status = `PERFECT IK PARRY x${sim.parriesLanded} // BULLET-TIME COUNTER!`;
      } else {
        sim.momentum = clamp(sim.momentum - cell.combat.momentumShiftParry * 0.65, 0.05, 0.98);
        sim.status = "RIVAL ARC PARRY // GUARD REVERSAL!";
      }
      return;
    }

    // Direct hit connects
    const momentumBonus = attacker.team === "ember" ? (0.85 + sim.momentum * 0.55) : (1.15 - sim.momentum * 0.35);
    const dmg = Math.round(baseDmg * momentumBonus);
    defender.hp -= dmg;
    defender.vx = knockVx;
    defender.vy = knockVy;
    defender.onGround = false;
    defender.stunTimer = 0.22;
    defender.flashTimer = 0.16;

    sim.hitStopTimer = 0.024;
    sim.cameraShake = Math.max(sim.cameraShake, isSlam ? 9.5 : 5.5);
    const hx = lerp(attacker.x, defender.x, 0.65);
    const hy = defender.y - 42;
    emitSparks(hx, hy, isSlam ? 26 : 16, attacker.rimColor, "#ffffff", isSlam ? 1.2 : 0.92);
    emitShockwave(hx, hy, isSlam ? 135 : 74, attacker.rimColor, isSlam ? 4.5 : 2.6);
    audio.emit("hit", isSlam ? 1.12 : 0.92, sim.elapsedSec);

    if (attacker.team === "ember") {
      sim.comboCount++;
      sim.comboTimer = 3.8;
      sim.score += dmg * 12 + sim.comboCount * 35;
      sim.momentum = clamp(sim.momentum + cell.combat.momentumShiftAttack, 0.05, 0.98);
      sim.status = isSlam ? "METEOR SLAM IMPACT!" : `EMBER IK ${attacker.attackKind.toUpperCase()} HIT (${sim.comboCount}x)`;
    } else {
      sim.momentum = clamp(sim.momentum - cell.combat.momentumShiftAttack * 0.75, 0.05, 0.98);
    }
  }

  function stepPhysics(rawDt) {
    sim.elapsedSec += rawDt;

    if (sim.hitStopTimer > 0) {
      sim.hitStopTimer = Math.max(0, sim.hitStopTimer - rawDt);
      return;
    }

    if (sim.slowMoTimer > 0) {
      sim.slowMoTimer = Math.max(0, sim.slowMoTimer - rawDt);
      sim.timeScale = cell.combat.parrySlowMoScale;
    } else {
      sim.timeScale = lerp(sim.timeScale, 1.0, 0.25);
    }

    const dt = rawDt * sim.timeScale;
    sim.cameraShake = Math.max(0, sim.cameraShake - rawDt * 24);
    if (sim.comboTimer > 0) {
      sim.comboTimer -= dt;
      if (sim.comboTimer <= 0) sim.comboCount = 0;
    }

    // Update destructible bridge slats (spring-damper sag + respawn)
    for (const b of sim.bridges) {
      for (const s of b.slats) {
        if (s.broken) {
          s.respawnTimer -= rawDt;
          if (s.respawnTimer <= 0) {
            s.broken = false;
            s.hp = cell.arena.slatMaxHp;
            s.sag = -8;
            s.sagVel = 0;
          }
        } else {
          const springF = -140 * s.sag - 14 * s.sagVel;
          s.sagVel += springF * dt;
          s.sag = clamp(s.sag + s.sagVel * dt, -12, 22);
        }
      }
    }

    const hero = sim.fighters[0];
    const enemies = sim.fighters.slice(1).filter((e) => e.hp > 0);

    // Step all fighters
    for (const f of sim.fighters) {
      if (f.hp <= 0) continue;

      f.attackTimer = Math.max(0, f.attackTimer - dt);
      f.attackCooldown = Math.max(0, f.attackCooldown - dt);
      f.parryTimer = Math.max(0, f.parryTimer - dt);
      f.parryCooldown = Math.max(0, f.parryCooldown - dt);
      f.dashTimer = Math.max(0, f.dashTimer - dt);
      f.dashCooldown = Math.max(0, f.dashCooldown - dt);
      f.slamCooldown = Math.max(0, f.slamCooldown - dt);
      f.stunTimer = Math.max(0, f.stunTimer - dt);
      f.flashTimer = Math.max(0, f.flashTimer - rawDt);

      let moveDir = 0;
      if (f === hero && !sim.autopilot) {
        if (keys.has("KeyA") || keys.has("ArrowLeft")) moveDir -= 1;
        if (keys.has("KeyD") || keys.has("ArrowRight")) moveDir += 1;
        if (moveDir !== 0) f.facing = moveDir;
      } else if (f === hero && sim.autopilot) {
        const nearest = enemies.sort((a, b) => Math.hypot(a.x - f.x, a.y - f.y) - Math.hypot(b.x - f.x, b.y - f.y))[0];
        moveDir = stepFighterAI(f, nearest, dt);
      } else if (f !== hero) {
        moveDir = stepFighterAI(f, hero, dt);
      }

      if (f.dashTimer <= 0 && f.stunTimer <= 0) {
        const accel = f.onGround ? cell.physics.groundAccel : cell.physics.airAccel;
        if (moveDir !== 0) {
          f.vx = clamp(f.vx + moveDir * accel * dt, -cell.physics.moveSpeed, cell.physics.moveSpeed);
        } else {
          const decel = cell.physics.friction * dt;
          if (Math.abs(f.vx) <= decel) f.vx = 0;
          else f.vx -= Math.sign(f.vx) * decel;
        }
      }

      const prevY = f.y;
      f.vy += (f.slamActive ? cell.physics.gravity * 1.65 : cell.physics.gravity) * dt;
      f.x += f.vx * dt;
      f.y += f.vy * dt;

      // Arena wall bounds
      if (f.x < cell.arena.leftWallX + 16) {
        f.x = cell.arena.leftWallX + 16;
        f.vx = Math.max(0, f.vx);
      } else if (f.x > cell.arena.rightWallX - 16) {
        f.x = cell.arena.rightWallX - 16;
        f.vx = Math.min(0, f.vx);
      }

      // Platform & destructible bridge landing
      f.onGround = false;
      if (f.vy >= 0) {
        const sup = sampleSupportSurfaceY(f.x, prevY, f.y);
        if (sup.y !== null) {
          f.y = sup.y;
          const impactVy = f.vy;
          f.vy = 0;
          f.onGround = true;
          f.jumpsLeft = 2;
          if (sup.slat) {
            sup.slat.sagVel += clamp(impactVy * 0.16 + 14, 14, 130);
          }
          if (f.slamActive) {
            f.slamActive = false;
            emitShockwave(f.x, f.y - 6, cell.combat.slamRadius, f.rimColor, 5.5);
            emitSparks(f.x, f.y - 6, 28, f.rimColor, "#ffffff", 1.25);
            audio.emit("boss_slam", 1.15, sim.elapsedSec);
            damageBridgesInRadius(f.x, f.y, cell.combat.slamRadius * 0.85, 52, true);
            for (const other of sim.fighters) {
              if (other.team !== f.team && other.hp > 0) {
                const d = Math.hypot(other.x - f.x, other.y - f.y);
                if (d <= cell.combat.slamRadius) {
                  const push = (other.x >= f.x ? 1 : -1) * 340;
                  resolveCombatHit(f, other, cell.combat.slamDamage, push, -330, true);
                }
              }
            }
          }
        }
      }

      // Ember chasm rescue leap / damage
      if (f.y >= cell.arena.floorAbyssY) {
        if (f === hero) {
          f.x = 640;
          f.y = 440;
          f.vx = 0;
          f.vy = -360;
          f.hp = Math.max(36, f.hp - 18);
          emitSparks(f.x, 660, 18, "#ffbe48", "#ff5226", 1.0);
        } else {
          f.hp = 0;
        }
      }

      // Active melee IK strike hit detection
      if (f.attackTimer > 0 && !f.attackHitDone) {
        const hitX = f.x + f.facing * (cell.combat.strikeReach * 0.58);
        const hitY = f.y - 44;
        for (const other of sim.fighters) {
          if (other.team === f.team || other.hp <= 0) continue;
          if (Math.abs(other.x - hitX) <= cell.combat.strikeReach * 0.62 && Math.abs((other.y - 44) - hitY) <= 56) {
            f.attackHitDone = true;
            const stepIdx = f.comboStep % cell.combat.strikeDamages.length;
            const baseDmg = cell.combat.strikeDamages[stepIdx];
            resolveCombatHit(f, other, baseDmg, f.facing * (220 + stepIdx * 65), -190 - stepIdx * 45, false);
            damageBridgesInRadius(other.x, other.y, 48, 16, false);
            break;
          }
        }
      }

      for (let i = f.bladeTrail.length - 1; i >= 0; i--) {
        f.bladeTrail[i].life -= rawDt;
        if (f.bladeTrail[i].life <= 0) f.bladeTrail.splice(i, 1);
      }

      updateFighterIKPose(f, dt);
    }

    // Hero sustain & wave progression on Arc challengers KO
    if (hero.hp <= 0) {
      hero.hp = hero.maxHp;
      hero.x = 224;
      hero.y = 480;
      hero.vx = 0;
      hero.vy = 0;
      sim.momentum = 0.5;
    }

    for (let i = sim.fighters.length - 1; i >= 1; i--) {
      const e = sim.fighters[i];
      if (e.hp <= 0) {
        sim.kosScored++;
        sim.score += cell.combat.koBonusScore;
        emitShockwave(e.x, Math.min(e.y - 36, 650), 150, "#66eeff", 5.0);
        emitSparks(e.x, Math.min(e.y - 36, 650), 32, "#66eeff", "#ffbe48", 1.3);
        audio.emit("wave_clear", 1.15, sim.elapsedSec);
        sim.fighters.splice(i, 1);
      }
    }

    if (sim.fighters.length === 1) {
      sim.round++;
      hero.hp = Math.min(hero.maxHp, hero.hp + 48);
      sim.status = `DUEL WAVE ${sim.round} // RAIJU ARC REINFORCEMENTS`;
      const wave = spawnArcChallengers();
      for (const w of wave) updateFighterIKPose(w, 1 / 60);
      sim.fighters.push(...wave);
    }

    // Continuous duel style score
    sim.score += dt * 95 * (0.6 + sim.momentum);

    // Particles, shockwaves, debris & ambient motes
    for (let i = sim.sparks.length - 1; i >= 0; i--) {
      const sp = sim.sparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vy += 680 * dt;
      sp.life -= rawDt;
      if (sp.life <= 0) sim.sparks.splice(i, 1);
    }
    for (let i = sim.shockwaves.length - 1; i >= 0; i--) {
      const sw = sim.shockwaves[i];
      sw.life -= rawDt;
      const p = 1 - Math.max(0, sw.life) / sw.maxLife;
      sw.r = lerp(12, sw.maxR, 1 - (1 - p) * (1 - p));
      if (sw.life <= 0) sim.shockwaves.splice(i, 1);
    }
    for (let i = sim.debris.length - 1; i >= 0; i--) {
      const d = sim.debris[i];
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.vy += 980 * dt;
      d.rot += d.vrot * dt;
      d.life -= rawDt;
      if (d.life <= 0) sim.debris.splice(i, 1);
    }
    for (const m of sim.motes) {
      m.x += m.vx * rawDt;
      m.y += m.vy * rawDt;
      if (m.y < 20) {
        m.y = stageCanvas.height - 50;
        m.x = rng.range(40, stageCanvas.width - 40);
      }
      if (m.x < 10) m.x = stageCanvas.width - 20;
      if (m.x > stageCanvas.width - 10) m.x = 20;
    }
  }

  function drawLimbSegment(x0, y0, x1, y1, width, coreCol, rimCol) {
    ctx.lineCap = "round";
    ctx.strokeStyle = rimCol;
    ctx.lineWidth = width + 3.2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    ctx.strokeStyle = coreCol;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  function drawStickmanFighter(f) {
    if (!f.pose) return;
    const p = f.pose;

    ctx.save();

    // Dynamic WebGL-style additive ground & aura rim-glow
    ctx.globalCompositeOperation = "lighter";
    const aura = ctx.createRadialGradient(p.shoulderX, p.hipY - 12, 6, p.shoulderX, p.hipY - 12, 92);
    aura.addColorStop(0, f.team === "ember" ? "rgba(255, 178, 56, 0.34)" : "rgba(82, 232, 255, 0.32)");
    aura.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(p.shoulderX, p.hipY - 12, 92, 0, Math.PI * 2);
    ctx.fill();

    // Weapon ribbon trail (Golden Ember vs Silver Arc-Lightning)
    if (f.bladeTrail.length >= 2) {
      for (let i = 1; i < f.bladeTrail.length; i++) {
        const a = f.bladeTrail[i - 1];
        const b = f.bladeTrail[i];
        const alpha = clamp(b.life / b.maxLife, 0, 1) * 0.62;
        ctx.fillStyle = f.team === "ember"
          ? `rgba(255, 184, 58, ${alpha})`
          : `rgba(112, 238, 255, ${alpha})`;
        ctx.beginPath();
        ctx.moveTo(a.hx, a.hy);
        ctx.lineTo(a.tx, a.ty);
        ctx.lineTo(b.tx, b.ty);
        ctx.lineTo(b.hx, b.hy);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = "source-over";

    // Flowing Verlet cloth sash/headband
    ctx.strokeStyle = f.rimColor;
    ctx.lineWidth = 4.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(f.scarf[0].x, f.scarf[0].y);
    for (let i = 1; i < f.scarf.length; i++) {
      ctx.lineTo(f.scarf[i].x, f.scarf[i].y);
    }
    ctx.stroke();

    const core = f.flashTimer > 0 ? "#ffffff" : f.coreColor;
    const rim = f.flashTimer > 0 ? "#fff2c6" : f.rimColor;

    // Back arm & back leg (2-bone IK)
    drawLimbSegment(p.shoulderX, p.shoulderY, p.armBack.midX, p.armBack.midY, 5.2, core, rim);
    drawLimbSegment(p.armBack.midX, p.armBack.midY, p.armBack.endX, p.armBack.endY, 4.6, core, rim);

    drawLimbSegment(p.hipX - 4, p.hipY, p.legL.midX, p.legL.midY, 6.2, core, rim);
    drawLimbSegment(p.legL.midX, p.legL.midY, p.legL.endX, p.legL.endY, 5.4, core, rim);

    // Torso spine & articulated head
    drawLimbSegment(p.hipX, p.hipY, p.shoulderX, p.shoulderY, 7.6, core, rim);

    ctx.fillStyle = core;
    ctx.strokeStyle = rim;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(p.headX, p.headY, cell.ik.headRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Glowing martial visor eye slit
    ctx.fillStyle = f.team === "ember" ? "#ffe082" : "#9cf8ff";
    ctx.beginPath();
    ctx.arc(p.headX + f.facing * 5.2, p.headY - 1.2, 2.7, 0, Math.PI * 2);
    ctx.fill();

    // Front leg & front arm (2-bone IK)
    drawLimbSegment(p.hipX + 4, p.hipY, p.legR.midX, p.legR.midY, 6.4, core, rim);
    drawLimbSegment(p.legR.midX, p.legR.midY, p.legR.endX, p.legR.endY, 5.6, core, rim);

    drawLimbSegment(p.shoulderX, p.shoulderY, p.armFront.midX, p.armFront.midY, 5.4, core, rim);
    drawLimbSegment(p.armFront.midX, p.armFront.midY, p.armFront.endX, p.armFront.endY, 4.8, core, rim);

    // IK Joint articulation nodes (knees, elbows, ankles, wrists)
    ctx.fillStyle = rim;
    for (const [jx, jy] of [
      [p.legL.midX, p.legL.midY],
      [p.legR.midX, p.legR.midY],
      [p.armFront.midX, p.armFront.midY],
      [p.armFront.endX, p.armFront.endY]
    ]) {
      ctx.beginPath();
      ctx.arc(jx, jy, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Glowing Katana / Arc-Blade
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = f.team === "ember" ? "#ffb638" : "#56eaff";
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.moveTo(p.armFront.endX, p.armFront.endY);
    ctx.lineTo(p.tipX, p.tipY);
    ctx.stroke();

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(p.armFront.endX, p.armFront.endY);
    ctx.lineTo(p.tipX, p.tipY);
    ctx.stroke();

    // Silver Arc-Lightning jagged crackle along rival blade
    if (f.team === "arc") {
      ctx.strokeStyle = "#befaff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p.armFront.endX, p.armFront.endY);
      for (let s = 1; s <= 4; s++) {
        const u = s / 4;
        const jx = lerp(p.armFront.endX, p.tipX, u) + Math.sin(sim.elapsedSec * 38 + s * 2.3) * 4.5;
        const jy = lerp(p.armFront.endY, p.tipY, u) + Math.cos(sim.elapsedSec * 33 + s * 1.9) * 4.5;
        ctx.lineTo(jx, jy);
      }
      ctx.stroke();
    }

    // Active Parry Hexagon Shield Ring
    if (f.parryTimer > 0) {
      ctx.strokeStyle = f.team === "ember" ? "#ffe07d" : "#8cf6ff";
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.arc(p.shoulderX + f.facing * 16, p.shoulderY + 6, 38, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";

    // Floating Overhead HP Bar for challengers
    if (f.team === "arc") {
      const bw = f.isBoss ? 72 : 52;
      const bx = f.x - bw * 0.5;
      const by = p.headY - 26;
      ctx.fillStyle = "rgba(8, 12, 24, 0.82)";
      ctx.fillRect(bx, by, bw, 6);
      ctx.fillStyle = f.rimColor;
      ctx.fillRect(bx + 1, by + 1, (bw - 2) * clamp(f.hp / f.maxHp, 0, 1), 4);
    }

    ctx.restore();
  }

  function renderArena() {
    const W = stageCanvas.width;
    const H = stageCanvas.height;
    ctx.save();

    // High-contrast twilight sky gradient (deep slate-indigo crown -> warm amber-crimson horizon)
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0.0, "#0b1022");
    sky.addColorStop(0.45, "#1a1b36");
    sky.addColorStop(0.78, "#382236");
    sky.addColorStop(1.0, "#5c2824");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Dual Contrast Sun/Moon Halo Disc behind center sanctum
    const sunGrad = ctx.createRadialGradient(640, 310, 24, 640, 310, 265);
    sunGrad.addColorStop(0.0, "rgba(255, 214, 122, 0.52)");
    sunGrad.addColorStop(0.45, "rgba(255, 146, 62, 0.22)");
    sunGrad.addColorStop(0.75, "rgba(72, 212, 255, 0.10)");
    sunGrad.addColorStop(1.0, "rgba(12, 16, 32, 0)");
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = "rgba(255, 206, 118, 0.36)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(640, 310, 122, 0, Math.PI * 2);
    ctx.stroke();

    // Distant pagoda mountain ridge silhouettes
    ctx.fillStyle = "#121528";
    ctx.beginPath();
    ctx.moveTo(0, H);
    const peaks = [
      [0, 470], [150, 395], [290, 445], [440, 365], [640, 420],
      [830, 355], [990, 438], [1140, 385], [1280, 455]
    ];
    for (const [px, py] of peaks) ctx.lineTo(px, py);
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();

    // Camera impact shake
    if (sim.cameraShake > 0.2) {
      const sx = Math.sin(sim.elapsedSec * 90) * sim.cameraShake;
      const sy = Math.cos(sim.elapsedSec * 78) * sim.cameraShake * 0.7;
      ctx.translate(sx, sy);
    }

    // Ambient ember & lightning motes
    ctx.globalCompositeOperation = "lighter";
    for (const m of sim.motes) {
      ctx.fillStyle = m.warm ? "rgba(255, 182, 72, 0.45)" : "rgba(102, 236, 255, 0.42)";
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";

    // Outer Obsidian Dojo Pillars (wall-kick monoliths)
    ctx.fillStyle = "#090c16";
    ctx.fillRect(0, 0, cell.arena.leftWallX, H);
    ctx.fillRect(cell.arena.rightWallX, 0, W - cell.arena.rightWallX, H);
    ctx.strokeStyle = "rgba(255, 190, 72, 0.35)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cell.arena.leftWallX, 0);
    ctx.lineTo(cell.arena.leftWallX, H);
    ctx.stroke();
    ctx.strokeStyle = "rgba(102, 238, 255, 0.38)";
    ctx.beginPath();
    ctx.moveTo(cell.arena.rightWallX, 0);
    ctx.lineTo(cell.arena.rightWallX, H);
    ctx.stroke();

    // Glowing Ember Chasm Glow at bottom
    const chasmGrad = ctx.createLinearGradient(0, 580, 0, H);
    chasmGrad.addColorStop(0, "rgba(255, 112, 36, 0.0)");
    chasmGrad.addColorStop(1, "rgba(255, 118, 36, 0.44)");
    ctx.fillStyle = chasmGrad;
    ctx.fillRect(cell.arena.leftWallX, 580, cell.arena.rightWallX - cell.arena.leftWallX, H - 580);

    // Dark Obsidian Platforms with Crisp Rim-Lit Bevels & Engraved Rune Lines
    for (const p of platforms) {
      const grad = ctx.createLinearGradient(p.x, p.y, p.x, p.y + p.h);
      grad.addColorStop(0, "#191f34");
      grad.addColorStop(0.25, "#0e1220");
      grad.addColorStop(1, "#070911");
      ctx.fillStyle = grad;
      ctx.fillRect(p.x, p.y, p.w, p.h);

      // Top rim highlight split by arena side (Golden Ember West vs Silver Arc East)
      const rimCol = p.x < 450 ? "#ffbe48" : p.x > 800 ? "#66eeff" : "#e8d6ff";
      ctx.fillStyle = rimCol;
      ctx.fillRect(p.x, p.y, p.w, 3);

      ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
      ctx.lineWidth = 1;
      ctx.strokeRect(p.x + 0.5, p.y + 0.5, p.w - 1, p.h - 1);
    }

    // Destructible Multi-Slat Suspension Bridges
    for (const b of sim.bridges) {
      // Suspension chain cable
      ctx.strokeStyle = "rgba(220, 200, 165, 0.32)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      for (const s of b.slats) {
        if (s.broken) {
          started = false;
          continue;
        }
        const cx = s.x + s.w * 0.5;
        const cy = s.baseY + s.sag + 4;
        if (!started) {
          ctx.moveTo(cx, cy);
          started = true;
        } else {
          ctx.lineTo(cx, cy);
        }
      }
      ctx.stroke();

      for (const s of b.slats) {
        if (s.broken) continue;
        const sy = s.baseY + s.sag;
        const dmgFrac = 1 - clamp(s.hp / cell.arena.slatMaxHp, 0, 1);
        ctx.fillStyle = dmgFrac > 0.45 ? "#4a241c" : "#262234";
        ctx.fillRect(s.x, sy, s.w, 9);
        ctx.fillStyle = dmgFrac > 0.45 ? "#ff7838" : "#ffca68";
        ctx.fillRect(s.x, sy, s.w, 2.5);
      }
    }

    // Splintered bridge debris
    for (const d of sim.debris) {
      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(d.rot);
      ctx.fillStyle = "#ffae48";
      ctx.fillRect(-d.w * 0.5, -d.h * 0.5, d.w, d.h);
      ctx.restore();
    }

    // Draw Articulated IK Stickman Fighters
    for (const f of sim.fighters) {
      if (f.hp > 0) drawStickmanFighter(f);
    }

    // Slow-Motion Parry Shockwaves & Additive Sparks
    ctx.globalCompositeOperation = "lighter";
    for (const sw of sim.shockwaves) {
      const a = clamp(sw.life / sw.maxLife, 0, 1);
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = a * 0.9;
      ctx.lineWidth = sw.thickness * a + 1;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const sp of sim.sparks) {
      const a = clamp(sp.life / sp.maxLife, 0, 1);
      ctx.globalAlpha = a;
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1.0;
    ctx.globalCompositeOperation = "source-over";

    // Bullet-time vignette rim flash when parry slow-motion is active
    if (sim.slowMoTimer > 0) {
      ctx.strokeStyle = "rgba(255, 214, 102, 0.55)";
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, W - 8, H - 8);
    }

    ctx.restore();
    drawDuelHud();
  }

  function drawDuelHud() {
    const W = stageCanvas.width;
    const hero = sim.fighters[0];
    const rival = sim.fighters.find((f) => f.team === "arc" && f.isBoss) || sim.fighters[1];

    ctx.save();
    const topGrad = ctx.createLinearGradient(0, 0, 0, 82);
    topGrad.addColorStop(0, "rgba(6, 8, 16, 0.86)");
    topGrad.addColorStop(1, "rgba(6, 8, 16, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 82);

    // Top-left title & hero vitality
    ctx.fillStyle = "#ffbe48";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION KINETIC IK 2D // ANALYTICAL 2-BONE INVERSE KINEMATICS DUEL", 18, 19);
    ctx.fillStyle = "#f5f7ff";
    ctx.font = "700 16.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("KINETIC STICKMAN 2D: IK Duel & Contrast Arena", 18, 39);

    // Hero HP Bar
    const hRatio = hero ? clamp(hero.hp / hero.maxHp, 0, 1) : 0;
    ctx.fillStyle = "rgba(18, 20, 34, 0.88)";
    ctx.strokeStyle = "rgba(255, 190, 72, 0.55)";
    ctx.fillRect(18, 48, 248, 12);
    ctx.strokeRect(18, 48, 248, 12);
    const hGrad = ctx.createLinearGradient(18, 48, 266, 48);
    hGrad.addColorStop(0, "#ff7b29");
    hGrad.addColorStop(1, "#ffd268");
    ctx.fillStyle = hGrad;
    ctx.fillRect(19, 49, 246 * hRatio, 10);
    ctx.fillStyle = "#ffe5ad";
    ctx.font = "700 10px Consolas, 'Courier New', monospace";
    ctx.fillText(`KENSEI EMBER HP ${hero ? Math.max(0, Math.round(hero.hp)) : 0}/${hero ? hero.maxHp : 0}`, 20, 73);

    // Top-center Split/Duel Momentum Tug-of-War Meter!
    const mW = 356, mX = (W - mW) * 0.5, mY = 20;
    ctx.fillStyle = "rgba(10, 13, 24, 0.88)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.beginPath();
    ctx.roundRect(mX, mY, mW, 44, 9);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#ffbe48";
    ctx.fillText(`EMBER ${(sim.momentum * 100).toFixed(0)}%`, mX + 12, mY + 15);
    ctx.fillStyle = "#66eeff";
    ctx.textAlign = "right";
    ctx.fillText(`ARC ${((1 - sim.momentum) * 100).toFixed(0)}%`, mX + mW - 12, mY + 15);
    ctx.textAlign = "center";
    ctx.fillStyle = "#eef4ff";
    ctx.fillText("SPLIT DUEL MOMENTUM", mX + mW * 0.5, mY + 15);

    const barX = mX + 12, barY = mY + 22, barW = mW - 24, barH = 13;
    const splitPx = barW * clamp(sim.momentum, 0.04, 0.96);
    const leftG = ctx.createLinearGradient(barX, barY, barX + splitPx, barY);
    leftG.addColorStop(0, "#ff7828");
    leftG.addColorStop(1, "#ffcf5c");
    ctx.fillStyle = leftG;
    ctx.fillRect(barX, barY, splitPx, barH);

    const rightG = ctx.createLinearGradient(barX + splitPx, barY, barX + barW, barY);
    rightG.addColorStop(0, "#5cf0ff");
    rightG.addColorStop(1, "#2278ff");
    ctx.fillStyle = rightG;
    ctx.fillRect(barX + splitPx, barY, barW - splitPx, barH);

    // Clash fulcrum spark marker
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(barX + splitPx - 2, barY - 3, 4, barH + 6);
    ctx.textAlign = "left";

    // Top-right Scoreboard & Rival Boss Vitality
    ctx.fillStyle = "rgba(10, 14, 26, 0.86)";
    ctx.strokeStyle = "rgba(102, 238, 255, 0.45)";
    ctx.beginPath();
    ctx.roundRect(W - 336, 12, 318, 60, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#3ef29c";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 322, 29);
    ctx.fillStyle = "#ffbe48";
    ctx.fillText(`PARRIES ${sim.parriesLanded} | KOs ${sim.kosScored}`, W - 258, 29);
    ctx.fillStyle = "#66eeff";
    ctx.textAlign = "right";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 28, 29);
    ctx.textAlign = "left";

    const rRatio = rival ? clamp(rival.hp / rival.maxHp, 0, 1) : 0;
    ctx.fillStyle = "rgba(14, 20, 36, 0.9)";
    ctx.fillRect(W - 322, 37, 292, 10);
    ctx.fillStyle = "#66eeff";
    ctx.fillRect(W - 321, 38, 290 * rRatio, 8);

    ctx.fillStyle = "#b8efff";
    ctx.font = "600 10px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `${rival ? rival.name : "WAVE CLEAR"} | WAVE ${sim.round} | ${sim.autopilot ? "AI PILOT" : "MANUAL"}`,
      W - 322, 62
    );

    // Status ticker banner
    ctx.fillStyle = sim.slowMoTimer > 0 ? "#ffe07d" : "#b8c8e8";
    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillText(`STATUS: ${sim.status}  |  SLATS BROKEN: ${sim.slatsShattered}  |  COMBO: ${sim.comboCount}x`, 18, 92);

    ctx.restore();
  }

  function syncUi() {
    if (btnAuto) {
      btnAuto.classList.toggle("active", sim.autopilot);
      btnAuto.textContent = sim.autopilot ? "AI DUEL PILOT: ON [P]" : "AI DUEL PILOT [P]";
    }
    if (btnAudio) {
      btnAudio.textContent = audio.muted ? "MUTED [M]" : "TAIKO AUDIO [M]";
    }
  }

  // Interactive Controls
  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
      e.preventDefault();
    }
    keys.add(e.code);
    const hero = sim.fighters[0];
    if (e.code === "KeyP") {
      sim.autopilot = !sim.autopilot;
      syncUi();
    } else if (e.code === "KeyM") {
      audio.muted = !audio.muted;
      syncUi();
    } else if (e.code === "KeyR") {
      resetSimulation(sim.seed);
    } else if (hero) {
      if (["KeyA", "KeyD", "ArrowLeft", "ArrowRight"].includes(e.code)) {
        sim.autopilot = false;
        syncUi();
      } else if (e.code === "KeyW" || e.code === "ArrowUp") {
        sim.autopilot = false;
        triggerFighterJump(hero);
        syncUi();
      } else if (e.code === "KeyJ") {
        sim.autopilot = false;
        triggerFighterStrike(hero);
        syncUi();
      } else if (e.code === "KeyK" || e.code === "ShiftLeft" || e.code === "ShiftRight") {
        sim.autopilot = false;
        triggerFighterParry(hero);
        syncUi();
      } else if (e.code === "Space" || e.code === "KeyL") {
        sim.autopilot = false;
        triggerFighterSlam(hero);
        syncUi();
      }
    }
  });

  window.addEventListener("keyup", (e) => {
    keys.delete(e.code);
  });

  stageCanvas.addEventListener("pointerdown", (e) => {
    audio.unlock();
    const hero = sim.fighters[0];
    if (!hero) return;
    sim.autopilot = false;
    const rect = stageCanvas.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / Math.max(1, rect.width)) * stageCanvas.width;
    hero.facing = px >= hero.x ? 1 : -1;
    if (e.button === 2) triggerFighterParry(hero);
    else triggerFighterStrike(hero);
    syncUi();
  });

  if (btnStrike) {
    btnStrike.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      if (sim.fighters[0]) triggerFighterStrike(sim.fighters[0]);
      syncUi();
    });
  }
  if (btnParry) {
    btnParry.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      if (sim.fighters[0]) triggerFighterParry(sim.fighters[0]);
      syncUi();
    });
  }
  if (btnSlam) {
    btnSlam.addEventListener("click", () => {
      audio.unlock();
      sim.autopilot = false;
      if (sim.fighters[0]) triggerFighterSlam(sim.fighters[0]);
      syncUi();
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
    const hero = sim.fighters[0];
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      round: sim.round,
      hero_hp: hero ? Math.round(hero.hp) : 0,
      duel_momentum_ember: Number(sim.momentum.toFixed(3)),
      parries_landed: sim.parriesLanded,
      kos_scored: sim.kosScored,
      slats_shattered: sim.slatsShattered,
      combo_count: sim.comboCount,
      time_scale: Number(sim.timeScale.toFixed(2)),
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
      round: st.round,
      parries_landed: st.parries_landed,
      kos_scored: st.kos_scored,
      slats_shattered: st.slats_shattered,
      duel_momentum_ember: st.duel_momentum_ember,
      entities: sim.fighters.length + sim.sparks.length + sim.shockwaves.length + sim.debris.length,
      webglErrors: 0,
      status: st.status,
      seed: sim.seed
    };
  }

  const fixedDt = 1.0 / cell.timing.fixedStepHz;
  window.__teleionStep = (dtSec = fixedDt) => {
    const stepDt = clamp(Number(dtSec) || fixedDt, 0.001, 0.1);
    stepPhysics(stepDt);
    renderArena();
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
      renderArena();
      window.__teleionState = buildTeleionState();
    },
    getCaptureCanvas: () => stageCanvas,
    getTelemetry: () => getTelemetry(),
    getAudioEvents: () => audio.getEvents()
  };

  resetSimulation(sim.seed);
  renderArena();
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

    renderArena();
    sim.frame++;
    window.__teleionState = buildTeleionState();
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
}

bootKineticStickmanArena().catch((err) => {
  console.error("[KINETIC STICKMAN 2D] Boot failed:", err);
});
