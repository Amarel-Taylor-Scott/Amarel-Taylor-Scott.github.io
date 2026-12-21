/**
 * DISCIPLINE TOWER 2D: 2-Bone IK Vertical Parkour & Momentum Race (stickman_parkour_climb_2d)
 * High-contrast dark-obsidian & molten-gold 60fps analytical 2-bone IK vertical parkour racer:
 * - Analytical Law-of-Cosines 2-bone IK legs (hip->knee->ankle) & arms (shoulder->elbow->hand) + Verlet sash
 * - Systems Discipline (Molten-Gold IK climber) vs Impulse Ego (Silver-Arc IK sprinter) vertical tower race
 * - Procedural crumbling basalt ledges, rotating bronze/obsidian clockwork gear wheels & high-altitude wind shears
 * - Split altitude-delta HUD + vertical spire race minimap + WebAudio rhythmic taiko/marimba percussion
 * - Full keyboard/mouse/button player controls + deterministic AI Climber autopilot & Forge harness hooks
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

class RhythmicClimbAudio {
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
      const len = Math.floor(sr * 1.0);
      this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
      const ch = this.noiseBuffer.getChannelData(0);
      let s = 65537;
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
      if (type === "boost" || type === "hit") {
        // Rhythmic low-tom / wall-kick percussion hit
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        const f0 = type === "boost" ? this.cfg.drumBaseHz * 1.85 : this.cfg.drumBaseHz * 1.45;
        osc.type = "sine";
        osc.frequency.setValueAtTime(f0, now);
        osc.frequency.exponentialRampToValueAtTime(this.cfg.drumBaseHz * 0.55, now + 0.22);
        g.gain.setValueAtTime(Math.max(0.0001, gainBase), now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.27);
      } else if (type === "gate" || type === "wave_clear" || type === "pickup") {
        // Golden marimba / summit resonance chord
        const notes = type === "wave_clear" ? [1.0, 1.25, 1.5, 2.0] : [1.0, 1.5];
        notes.forEach((ratio, idx) => {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          const t0 = now + idx * 0.035;
          osc.type = "triangle";
          osc.frequency.setValueAtTime(this.cfg.marimbaBaseHz * ratio, t0);
          g.gain.setValueAtTime(gainBase * 0.44, t0);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.36);
          osc.connect(g);
          g.connect(this.ctx.destination);
          osc.start(t0);
          osc.stop(t0 + 0.38);
        });
      } else if (type === "explosion") {
        // Crumbling basalt fracture rumble
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(112, now);
        osc.frequency.exponentialRampToValueAtTime(34, now + 0.32);
        g.gain.setValueAtTime(gainBase * 0.85, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.36);
      } else {
        // Grapple zip / phase brace dash whoosh
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(720, now);
        osc.frequency.exponentialRampToValueAtTime(240, now + 0.16);
        g.gain.setValueAtTime(gainBase * 0.42, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.20);
      }
    } catch {
      // Headless safe
    }
  }
  getEvents() {
    return this.events.slice();
  }
}

async function bootDisciplineTower2D() {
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
  const audio = new RhythmicClimbAudio(cell.audio);

  const btnLeap = document.getElementById("btn-leap");
  const btnDash = document.getElementById("btn-dash");
  const btnGrapple = document.getElementById("btn-grapple");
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
    cameraY: 0, // World Y offset (negative as climbers ascend upward)
    cameraShake: 0,
    highestTierGenerated: 0,
    nextCheckpointMeters: cell.race.checkpointStepMeters,
    summitGatesCleared: 0,
    wallKicksTotal: 0,
    gearVaultsTotal: 0,
    ledgesCrumbled: 0,
    overtakesCount: 0,
    disciplineLeading: true,
    flowCombo: 1,
    flowTimer: 0,
    status: "VERTICAL PARKOUR RACE // SYSTEMS DISCIPLINE VS IMPULSE EGO",
    climbers: [],
    ledges: [],
    gears: [],
    windBands: [],
    sparks: [],
    shockwaves: [],
    debris: [],
    motes: []
  };

  function worldYToMeters(worldY) {
    return Math.max(0, (cell.tower.baseFloorY - worldY) / cell.tower.pixelsPerMeter);
  }

  function metersToWorldY(meters) {
    return cell.tower.baseFloorY - meters * cell.tower.pixelsPerMeter;
  }

  function createClimber(opts) {
    const scarf = [];
    for (let i = 0; i < cell.ik.scarfNodes; i++) {
      scarf.push({
        x: opts.x - opts.facing * i * 6,
        y: opts.y - 62,
        px: opts.x - opts.facing * i * 6,
        py: opts.y - 62
      });
    }
    return {
      id: opts.id,
      name: opts.name,
      archetype: opts.archetype, // "discipline" | "ego"
      coreColor: opts.coreColor,
      rimColor: opts.rimColor,
      glowColor: opts.glowColor,
      trailColor: opts.trailColor,
      x: opts.x,
      y: opts.y,
      vx: 0,
      vy: 0,
      facing: opts.facing,
      onGround: true,
      onWall: 0, // -1 left shaft wall, +1 right shaft wall, 0 none
      jumpsLeft: 2,
      stridePhase: opts.phase || 0,
      dashTimer: 0,
      dashCooldown: 0,
      grappleTimer: 0,
      grappleCooldown: 0,
      grappleAnchor: null,
      somersaultAngle: 0,
      somersaultSpin: 0,
      egoCycleTimer: 0,
      egoSprinting: true,
      aiTargetX: opts.x,
      aiDecisionTimer: 0,
      altitudeMeters: 0,
      peakAltitudeMeters: 0,
      standingGear: null,
      standingGearPlatIdx: -1,
      footL: { x: opts.x - 10, y: opts.y },
      footR: { x: opts.x + 10, y: opts.y },
      trail: [],
      scarf,
      pose: null
    };
  }

  function generateTowerTier(tierIdx) {
    const leftX = cell.tower.leftShaftX;
    const rightX = cell.tower.rightShaftX;
    const shaftW = rightX - leftX;
    const y = cell.tower.baseFloorY - tierIdx * cell.tower.tierSpacingPx;

    // Every gearEveryTiers, place a giant rotating clockwork bronze/obsidian gear wheel!
    if (tierIdx > 0 && tierIdx % cell.tower.gearEveryTiers === 0) {
      const sideBias = ((tierIdx / cell.tower.gearEveryTiers) % 2 === 0) ? -1 : 1;
      const gx = leftX + shaftW * 0.5 + sideBias * rng.range(70, 165);
      const r = cell.tower.gearRadiusPx + rng.range(-6, 10);
      const dir = sideBias;
      sim.gears.push({
        id: `gear_${tierIdx}`,
        tier: tierIdx,
        x: gx,
        y: y - 14,
        r,
        angle: rng.range(0, Math.PI * 2),
        omega: cell.tower.gearOmegaRadSec * dir * rng.range(0.88, 1.16),
        platCount: cell.tower.gearPlatformCount,
        platWidth: 56
      });

      // Add a flanking wall-step ledge on the opposite wall so both routes stay climbable
      const flankX = sideBias > 0 ? leftX + rng.range(18, 86) : rightX - 156 - rng.range(18, 86);
      sim.ledges.push({
        id: `ledge_flank_${tierIdx}`,
        tier: tierIdx,
        x: flankX,
        y: y + 10,
        w: 152,
        h: 16,
        crumbling: false,
        crumbleTimer: 0,
        broken: false,
        respawnTimer: 0,
        durable: true
      });
    } else {
      // 2 staggered basalt ledges per tier (mix of durable obsidian & crumbling magma-veined basalt)
      const count = 2;
      for (let i = 0; i < count; i++) {
        const laneCenter = leftX + shaftW * (i === 0 ? rng.range(0.14, 0.43) : rng.range(0.57, 0.86));
        const w = rng.range(136, 198);
        const lx = clamp(laneCenter - w * 0.5, leftX + 6, rightX - w - 6);
        const ly = y + (i === 0 ? -8 : 10) + rng.range(-8, 8);
        const durable = (tierIdx % 3 === 0 && i === 0);
        sim.ledges.push({
          id: `ledge_${tierIdx}_${i}`,
          tier: tierIdx,
          x: lx,
          y: ly,
          w,
          h: 16,
          crumbling: false,
          crumbleTimer: 0,
          broken: false,
          respawnTimer: 0,
          durable
        });
      }
    }

    // Periodic high-altitude lateral wind-shear band
    if (tierIdx >= 3 && tierIdx % cell.tower.windEveryTiers === 0) {
      const dir = ((tierIdx / cell.tower.windEveryTiers) % 2 === 0) ? 1 : -1;
      sim.windBands.push({
        id: `wind_${tierIdx}`,
        tier: tierIdx,
        yTop: y - cell.tower.windBandHeightPx * 0.5,
        yBottom: y + cell.tower.windBandHeightPx * 0.5,
        dir,
        accel: cell.tower.windAccelPx * rng.range(0.88, 1.15)
      });
    }
  }

  function ensureTowerAhead(minWorldY) {
    const neededY = minWorldY - 920;
    while (cell.tower.baseFloorY - sim.highestTierGenerated * cell.tower.tierSpacingPx > neededY) {
      sim.highestTierGenerated++;
      generateTowerTier(sim.highestTierGenerated);
    }
    // Prune far-below obstacles to keep 60fps memory flat
    const cullY = sim.cameraY + stageCanvas.height + 680;
    if (sim.ledges.length > cell.tower.ledgePoolSize) {
      sim.ledges = sim.ledges.filter((l) => l.tier === 0 || l.y < cullY);
    }
    if (sim.gears.length > 16) {
      sim.gears = sim.gears.filter((g) => g.y < cullY);
    }
    if (sim.windBands.length > 14) {
      sim.windBands = sim.windBands.filter((wb) => wb.yTop < cullY);
    }
  }

  function resetSimulation(newSeed) {
    sim.seed = Number(newSeed) || sim.seed || cell.timing.defaultSeed;
    rng.reset(sim.seed);
    audio.reset();

    sim.frame = 0;
    sim.elapsedSec = 0;
    sim.score = 0;
    sim.cameraY = 0;
    sim.cameraShake = 0;
    sim.highestTierGenerated = 0;
    sim.nextCheckpointMeters = cell.race.checkpointStepMeters;
    sim.summitGatesCleared = 0;
    sim.wallKicksTotal = 0;
    sim.gearVaultsTotal = 0;
    sim.ledgesCrumbled = 0;
    sim.overtakesCount = 0;
    sim.disciplineLeading = true;
    sim.flowCombo = 1;
    sim.flowTimer = 0;
    sim.status = "VERTICAL PARKOUR RACE // SYSTEMS DISCIPLINE VS IMPULSE EGO";

    sim.ledges = [
      {
        id: "base_sanctum_floor",
        tier: 0,
        x: cell.tower.leftShaftX,
        y: cell.tower.baseFloorY,
        w: cell.tower.rightShaftX - cell.tower.leftShaftX,
        h: 110,
        crumbling: false,
        crumbleTimer: 0,
        broken: false,
        respawnTimer: 0,
        durable: true
      }
    ];
    sim.gears = [];
    sim.windBands = [];
    sim.sparks = [];
    sim.shockwaves = [];
    sim.debris = [];

    ensureTowerAhead(cell.tower.baseFloorY - 1200);

    const discipline = createClimber({
      id: "systems_discipline",
      name: "SYSTEMS DISCIPLINE",
      archetype: "discipline",
      coreColor: "#141018",
      rimColor: "#ffbe48",
      glowColor: "rgba(255, 182, 58, 0.92)",
      trailColor: "rgba(255, 174, 52, 0.45)",
      x: 470,
      y: cell.tower.baseFloorY,
      facing: 1,
      phase: 0
    });

    const ego = createClimber({
      id: "impulse_ego",
      name: "IMPULSE EGO",
      archetype: "ego",
      coreColor: "#0e1526",
      rimColor: "#78eeff",
      glowColor: "rgba(116, 238, 255, 0.90)",
      trailColor: "rgba(110, 234, 255, 0.42)",
      x: 810,
      y: cell.tower.baseFloorY,
      facing: -1,
      phase: 1.6
    });

    sim.climbers = [discipline, ego];

    sim.motes = [];
    for (let i = 0; i < cell.tower.ambientMotes; i++) {
      sim.motes.push({
        x: rng.range(cell.tower.leftShaftX + 12, cell.tower.rightShaftX - 12),
        yOff: rng.range(0, stageCanvas.height),
        vx: rng.range(-18, 18),
        vy: rng.range(-48, -16),
        r: rng.range(1.4, 3.3),
        gold: i % 3 !== 0
      });
    }

    for (const c of sim.climbers) updateClimberIK(c, 1 / 60);
    syncUi();
  }

  function spawnSparks(x, y, count, color, speedScale = 1.0) {
    for (let i = 0; i < count; i++) {
      if (sim.sparks.length >= cell.tower.maxSparks) sim.sparks.shift();
      const ang = rng.range(0, Math.PI * 2);
      const spd = rng.range(70, 320) * speedScale;
      sim.sparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 55,
        size: rng.range(1.8, 4.2),
        color,
        life: rng.range(0.22, 0.54),
        maxLife: 0.54
      });
    }
  }

  function spawnShockwave(x, y, color, maxR = 135, thickness = 5) {
    if (sim.shockwaves.length >= 16) sim.shockwaves.shift();
    sim.shockwaves.push({ x, y, r: 12, maxR, thickness, color, life: 0.36, maxLife: 0.36 });
  }

  function bumpFlowCombo(climber) {
    if (climber.archetype !== "discipline") return;
    sim.flowCombo = Math.min(12, sim.flowCombo + 1);
    sim.flowTimer = 2.6;
  }

  function triggerJumpOrWallKick(c) {
    if (c.onWall !== 0 && !c.onGround) {
      // Crisp wall-kick away from obsidian shaft wall!
      c.vx = -c.onWall * cell.physics.wallKickVx;
      c.vy = -cell.physics.wallKickVy;
      c.facing = -c.onWall;
      c.onWall = 0;
      c.jumpsLeft = 1;
      c.somersaultSpin = c.facing * 9.5;
      const wallX = c.facing > 0 ? cell.tower.leftShaftX + 6 : cell.tower.rightShaftX - 6;
      spawnSparks(wallX, c.y - 26, 14, c.rimColor, 1.05);
      spawnShockwave(wallX, c.y - 26, c.rimColor, 76, 3.5);
      if (c.archetype === "discipline") {
        sim.wallKicksTotal++;
        bumpFlowCombo(c);
        sim.score += cell.race.wallKickScore * (1 + sim.flowCombo * 0.12);
        audio.emit("boost", 0.92, sim.elapsedSec);
      }
      return true;
    }
    if (c.onGround || c.standingGear) {
      const fromGear = Boolean(c.standingGear);
      c.vy = -cell.physics.jumpSpeed * (fromGear ? 1.08 : 1.0);
      c.onGround = false;
      c.standingGear = null;
      c.jumpsLeft = 1;
      spawnSparks(c.x, c.y, 10, c.rimColor, 0.85);
      if (c.archetype === "discipline") {
        if (fromGear) {
          sim.gearVaultsTotal++;
          bumpFlowCombo(c);
          sim.score += cell.race.gearVaultScore;
          audio.emit("pickup", 0.88, sim.elapsedSec);
        } else {
          audio.emit("hit", 0.68, sim.elapsedSec);
        }
      }
      return true;
    }
    if (c.jumpsLeft > 0) {
      c.vy = -cell.physics.doubleJumpSpeed;
      c.jumpsLeft--;
      c.somersaultSpin = c.facing * 11.0;
      spawnSparks(c.x, c.y - 18, 12, c.rimColor, 0.95);
      if (c.archetype === "discipline") {
        audio.emit("boost", 0.82, sim.elapsedSec);
      }
      return true;
    }
    return false;
  }

  function triggerBraceDash(c, dirX) {
    if (c.dashCooldown > 0) return false;
    const d = dirX !== 0 ? Math.sign(dirX) : c.facing;
    c.facing = d;
    c.dashTimer = cell.physics.dashDurationSec;
    c.dashCooldown = cell.physics.dashCooldownSec;
    c.vx = d * cell.physics.dashSpeed;
    c.vy = Math.min(c.vy, cell.physics.dashLiftVy);
    spawnSparks(c.x, c.y - 34, 16, c.rimColor, 1.15);
    if (c.archetype === "discipline") {
      bumpFlowCombo(c);
      audio.emit("slash", 0.86, sim.elapsedSec);
    }
    return true;
  }

  function triggerGearGrapple(c) {
    if (c.grappleCooldown > 0) return false;
    let best = null;
    let bestScore = -1e9;
    for (const g of sim.gears) {
      const dy = c.y - g.y;
      if (dy < -20 || dy > cell.physics.grappleRangePx) continue;
      const dist = Math.hypot(g.x - c.x, g.y - (c.y - 42));
      if (dist <= cell.physics.grappleRangePx) {
        const sc = dy - Math.abs(g.x - c.x) * 0.35;
        if (sc > bestScore) {
          bestScore = sc;
          best = g;
        }
      }
    }
    if (!best) return false;
    c.grappleAnchor = { x: best.x, y: best.y - best.r * 0.55, gear: best };
    c.grappleTimer = 0.24;
    c.grappleCooldown = cell.physics.grappleCooldownSec;
    c.standingGear = null;
    c.onGround = false;
    c.jumpsLeft = 1;
    spawnSparks(best.x, best.y, 16, "#ffd66b", 1.1);
    spawnShockwave(best.x, best.y, c.rimColor, 88, 3.5);
    if (c.archetype === "discipline") {
      sim.gearVaultsTotal++;
      bumpFlowCombo(c);
      sim.score += cell.race.gearVaultScore;
      audio.emit("gate", 0.95, sim.elapsedSec);
    }
    return true;
  }

  function getGearPlatforms(g) {
    const out = [];
    for (let i = 0; i < g.platCount; i++) {
      const a = g.angle + (i * Math.PI * 2) / g.platCount;
      const px = g.x + Math.cos(a) * g.r;
      const py = g.y + Math.sin(a) * g.r;
      out.push({ x: px - g.platWidth * 0.5, y: py - 6, cx: px, cy: py, w: g.platWidth, idx: i });
    }
    return out;
  }

  function chooseClimbTarget(c, isImpulseEgo) {
    // Evaluate reachable ledges and rotating gear platforms strictly above current y
    let bestX = c.x;
    let bestVal = -1e9;
    const minGain = 26;
    const maxGain = 215;

    // Occasionally route near the obsidian shaft walls for rhythmic high-gain wall-kicks!
    if (!isImpulseEgo && ((Math.floor(c.altitudeMeters / 12) % 3) === 1) && c.onWall === 0 && !c.standingGear) {
      const nearLeft = (c.x - cell.tower.leftShaftX) < (cell.tower.rightShaftX - c.x);
      return nearLeft ? cell.tower.leftShaftX + 10 : cell.tower.rightShaftX - 10;
    }

    for (const l of sim.ledges) {
      if (l.broken) continue;
      if (!isImpulseEgo && l.crumbling && l.crumbleTimer > cell.tower.crumbleDelaySec * 0.55) continue;
      const gain = c.y - l.y;
      if (gain < minGain || gain > maxGain) continue;
      const cx = l.x + l.w * 0.5;
      const dx = Math.abs(cx - c.x);
      // Discipline prefers durable ledges, gear setups & wind-compensated lines; Ego chases steepest center jumps
      let val = gain * 1.45 - dx * (isImpulseEgo ? 0.55 : 0.72);
      if (!isImpulseEgo && l.durable) val += 46;
      if (isImpulseEgo && l.crumbling) val += 14; // Ego ignores cracking warnings!
      if (val > bestVal) {
        bestVal = val;
        bestX = clamp(cx, l.x + 24, l.x + l.w - 24);
      }
    }

    for (const g of sim.gears) {
      for (const gp of getGearPlatforms(g)) {
        const gain = c.y - gp.y;
        if (gain < minGain || gain > maxGain) continue;
        const dx = Math.abs(gp.cx - c.x);
        const val = gain * 1.55 - dx * 0.65 + (isImpulseEgo ? 5 : 34);
        if (val > bestVal) {
          bestVal = val;
          bestX = gp.cx;
        }
      }
    }

    // Fallback: angle toward nearer shaft wall for a high-momentum wall-kick!
    if (bestVal < -1e8) {
      const mid = (cell.tower.leftShaftX + cell.tower.rightShaftX) * 0.5;
      bestX = c.x < mid ? cell.tower.leftShaftX + 18 : cell.tower.rightShaftX - 18;
    }
    return bestX;
  }

  function stepAiClimber(c, dt, isImpulseEgo) {
    c.aiDecisionTimer -= dt;
    if (c.aiDecisionTimer <= 0) {
      c.aiDecisionTimer = isImpulseEgo ? 0.16 : 0.11;
      c.aiTargetX = chooseClimbTarget(c, isImpulseEgo);
    }

    let speedMult = 1.0;
    if (isImpulseEgo) {
      c.egoCycleTimer += dt;
      const cyclePeriod = cell.race.egoSprintBurstSec + cell.race.egoFatigueSec;
      const phase = c.egoCycleTimer % cyclePeriod;
      c.egoSprinting = phase < cell.race.egoSprintBurstSec;
      speedMult = c.egoSprinting ? cell.race.egoSprintMult : cell.race.egoFatigueMult;
      // Keep Impulse Ego in an exciting on-screen head-to-head duel: Ego overcommits when >12m ahead, rallies if >14m behind
      const hero = sim.climbers[0];
      if (hero) {
        const egoLeadM = c.altitudeMeters - hero.altitudeMeters;
        if (egoLeadM > 11) speedMult *= 0.62;
        else if (egoLeadM < -13) speedMult *= 1.24;
      }
    } else {
      const rival = sim.climbers[1];
      if (rival && rival.y < c.y - 55) speedMult = 1.18;
    }

    // Active wind-shear check
    let activeWind = 0;
    for (const wb of sim.windBands) {
      if (c.y >= wb.yTop && c.y <= wb.yBottom) {
        activeWind += wb.dir * wb.accel;
      }
    }

    const dx = c.aiTargetX - c.x;
    let moveDir = Math.abs(dx) > 10 ? Math.sign(dx) : 0;
    if (!isImpulseEgo && Math.abs(activeWind) > 50 && Math.abs(dx) < 36) {
      moveDir = -Math.sign(activeWind);
    }

    if (moveDir !== 0) c.facing = moveDir;
    const accel = (c.onGround ? cell.physics.groundAccel : cell.physics.airAccel) * speedMult;
    c.vx += moveDir * accel * dt;
    c.vx = clamp(c.vx, -cell.physics.moveSpeed * speedMult, cell.physics.moveSpeed * speedMult);

    // Opportunistic gear grapple for Systems Discipline (and occasional grapple for Ego)
    if (!c.onGround && c.vy > -140 && c.grappleCooldown <= 0) {
      if (!isImpulseEgo || c.egoSprinting) {
        if (triggerGearGrapple(c)) return;
      }
    }

    // Wall-kick immediately when sliding on obsidian shaft wall
    if (c.onWall !== 0 && !c.onGround && c.vy > -110) {
      triggerJumpOrWallKick(c);
      return;
    }

    // Jump from ground or gear wheel toward next tier (Impulse Ego pauses briefly when fatigued)
    if (c.onGround || c.standingGear) {
      const egoHesitate = isImpulseEgo && !c.egoSprinting && (sim.climbers[0] && c.altitudeMeters > sim.climbers[0].altitudeMeters - 4);
      if (!egoHesitate && (Math.abs(dx) < 195 || Math.abs(c.vx) > 135)) {
        triggerJumpOrWallKick(c);
      }
    } else if (c.vy > 35 && c.jumpsLeft > 0 && !(isImpulseEgo && !c.egoSprinting)) {
      // Mid-air double-jump recovery or vault onto overhead ledge
      triggerJumpOrWallKick(c);
    } else if (!isImpulseEgo && c.dashCooldown <= 0 && (Math.abs(dx) > 195 || Math.abs(activeWind) > 180) && c.vy > -80) {
      triggerBraceDash(c, dx !== 0 ? Math.sign(dx) : -Math.sign(activeWind || 1));
    }
  }

  function stepManualDiscipline(c, dt) {
    let moveDir = 0;
    if (keys.has("KeyA") || keys.has("ArrowLeft")) moveDir -= 1;
    if (keys.has("KeyD") || keys.has("ArrowRight")) moveDir += 1;

    if (moveDir !== 0) {
      c.facing = moveDir;
      const accel = c.onGround ? cell.physics.groundAccel : cell.physics.airAccel;
      c.vx = clamp(c.vx + moveDir * accel * dt, -cell.physics.moveSpeed, cell.physics.moveSpeed);
    } else if (c.onGround) {
      const drop = cell.physics.friction * dt;
      c.vx = Math.abs(c.vx) <= drop ? 0 : c.vx - Math.sign(c.vx) * drop;
    }
  }

  function updateClimberIK(c, dt) {
    const ik = cell.ik;
    const speedRatio = clamp(Math.abs(c.vx) / cell.physics.moveSpeed, 0, 1.3);
    if (c.onGround || c.standingGear) {
      c.stridePhase += dt * ik.strideFreq * (0.35 + speedRatio * 1.0);
    } else {
      c.stridePhase += dt * 4.5;
    }

    if (Math.abs(c.somersaultSpin) > 0.1) {
      c.somersaultAngle += c.somersaultSpin * dt;
      c.somersaultSpin *= Math.pow(0.06, dt);
      if (c.onGround) {
        c.somersaultSpin = 0;
        c.somersaultAngle = 0;
      }
    } else {
      c.somersaultAngle = 0;
    }

    const crouch = c.dashTimer > 0 ? 7 : 0;
    const hipX = c.x;
    const hipY = c.y - ik.hipHeightRest + crouch;
    const leanX = c.onWall !== 0
      ? c.onWall * 6
      : clamp(c.vx * 0.025, -11, 11) + (c.dashTimer > 0 ? c.facing * 12 : 0);
    const shoulderX = hipX + leanX;
    const shoulderY = hipY - ik.torsoLen;
    const headX = shoulderX + leanX * 0.3;
    const headY = shoulderY - ik.headRadius - 3.5;

    // 2-Bone Leg IK Targets
    let targetLX, targetLY, targetRX, targetRY;
    if (c.onWall !== 0 && !c.onGround) {
      const wx = c.onWall < 0 ? cell.tower.leftShaftX + 3 : cell.tower.rightShaftX - 3;
      targetLX = wx;
      targetLY = hipY + 18;
      targetRX = wx - c.onWall * 8;
      targetRY = hipY + 34;
    } else if (c.onGround || c.standingGear) {
      if (speedRatio > 0.08) {
        const sL = Math.sin(c.stridePhase);
        const sR = Math.sin(c.stridePhase + Math.PI);
        targetLX = hipX + sL * ik.strideAmpX * speedRatio;
        targetLY = c.y - Math.max(0, -sL) * ik.strideLiftY * speedRatio;
        targetRX = hipX + sR * ik.strideAmpX * speedRatio;
        targetRY = c.y - Math.max(0, -sR) * ik.strideLiftY * speedRatio;
      } else {
        targetLX = hipX - 11;
        targetLY = c.y;
        targetRX = hipX + 11;
        targetRY = c.y;
      }
    } else {
      // Dynamic mid-air parkour knee-tuck / vault pose
      targetLX = hipX - c.facing * 13 + Math.cos(c.somersaultAngle) * 6;
      targetLY = c.y - (c.vy < 0 ? 16 : 6);
      targetRX = hipX + c.facing * 17;
      targetRY = c.y - (c.vy < 0 ? 9 : 3);
    }

    c.footL.x = lerp(c.footL.x, targetLX, clamp(dt * 24, 0, 1));
    c.footL.y = lerp(c.footL.y, targetLY, clamp(dt * 24, 0, 1));
    c.footR.x = lerp(c.footR.x, targetRX, clamp(dt * 24, 0, 1));
    c.footR.y = lerp(c.footR.y, targetRY, clamp(dt * 24, 0, 1));

    const bendLeg = c.onWall !== 0 ? -c.onWall : c.facing;
    const legL = solveTwoBoneIK(hipX - 3, hipY, c.footL.x, c.footL.y, ik.thighLen, ik.shinLen, bendLeg);
    const legR = solveTwoBoneIK(hipX + 3, hipY, c.footR.x, c.footR.y, ik.thighLen, ik.shinLen, bendLeg);

    // 2-Bone Arm IK Targets (reaching for grapple anchor, wall-holds, or rhythmic sprint pumping)
    let handFX, handFY, handBX, handBY;
    if (c.grappleTimer > 0 && c.grappleAnchor) {
      handFX = c.grappleAnchor.x;
      handFY = c.grappleAnchor.y;
      handBX = shoulderX - c.facing * 16;
      handBY = shoulderY + 14;
    } else if (c.onWall !== 0 && !c.onGround) {
      const wx = c.onWall < 0 ? cell.tower.leftShaftX + 2 : cell.tower.rightShaftX - 2;
      handFX = wx;
      handFY = shoulderY - 18;
      handBX = wx;
      handBY = shoulderY + 8;
    } else if (!c.onGround && c.vy < -80) {
      // Reaching upward toward next basalt hold!
      handFX = shoulderX + c.facing * 18;
      handFY = shoulderY - 30;
      handBX = shoulderX - c.facing * 12;
      handBY = shoulderY - 10;
    } else {
      const armPump = Math.sin(c.stridePhase + Math.PI) * 18 * Math.max(0.25, speedRatio);
      handFX = shoulderX + c.facing * 16 + armPump;
      handFY = shoulderY + 16 - Math.abs(armPump) * 0.35;
      handBX = shoulderX - c.facing * 14 - armPump;
      handBY = shoulderY + 18 - Math.abs(armPump) * 0.25;
    }

    const armFront = solveTwoBoneIK(shoulderX, shoulderY, handFX, handFY, ik.upperArmLen, ik.foreArmLen, -c.facing);
    const armBack = solveTwoBoneIK(shoulderX, shoulderY, handBX, handBY, ik.upperArmLen, ik.foreArmLen, c.facing);

    // Verlet flowing scarf / sash
    const anchorX = shoulderX - c.facing * 4;
    const anchorY = shoulderY + 3;
    c.scarf[0].x = anchorX;
    c.scarf[0].y = anchorY;
    for (let i = 1; i < c.scarf.length; i++) {
      const n = c.scarf[i];
      const vx = (n.x - n.px) * 0.88 - c.facing * 0.9;
      const vy = (n.y - n.py) * 0.88 + 0.55;
      n.px = n.x;
      n.py = n.y;
      n.x += vx;
      n.y += vy;
    }
    for (let iter = 0; iter < 2; iter++) {
      for (let i = 1; i < c.scarf.length; i++) {
        const a = c.scarf[i - 1];
        const b = c.scarf[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const diff = (d - ik.scarfSegLen) / d;
        b.x -= dx * diff;
        b.y -= dy * diff;
      }
    }

    // Motion ribbon trail
    c.trail.push({ x: hipX, y: hipY - 12 });
    if (c.trail.length > ik.trailHistoryLen) c.trail.shift();

    c.pose = { hipX, hipY, shoulderX, shoulderY, headX, headY, legL, legR, armFront, armBack };
  }

  function stepPhysics(dt) {
    sim.elapsedSec += dt;
    sim.cameraShake = Math.max(0, sim.cameraShake - dt * 24);
    if (sim.flowTimer > 0) {
      sim.flowTimer -= dt;
      if (sim.flowTimer <= 0) sim.flowCombo = 1;
    }

    // Rotate clockwork gear wheels
    for (const g of sim.gears) {
      g.angle += g.omega * dt;
    }

    // Update crumbling basalt ledges
    for (const l of sim.ledges) {
      if (l.broken) {
        l.respawnTimer -= dt;
        if (l.respawnTimer <= 0) {
          l.broken = false;
          l.crumbling = false;
          l.crumbleTimer = 0;
        }
      } else if (l.crumbling) {
        l.crumbleTimer += dt;
        if (l.crumbleTimer >= cell.tower.crumbleDelaySec) {
          l.broken = true;
          l.respawnTimer = cell.tower.crumbleRespawnSec;
          sim.ledgesCrumbled++;
          sim.cameraShake = Math.max(sim.cameraShake, 4.5);
          spawnSparks(l.x + l.w * 0.5, l.y + 6, 16, "#ff9438", 1.0);
          for (let k = 0; k < 5; k++) {
            if (sim.debris.length >= cell.tower.maxDebris) sim.debris.shift();
            sim.debris.push({
              x: l.x + ((k + 0.5) / 5) * l.w,
              y: l.y + 6,
              vx: rng.range(-95, 95),
              vy: rng.range(-60, 40),
              rot: rng.range(0, 6.28),
              vrot: rng.range(-7, 7),
              w: rng.range(14, 24),
              h: rng.range(7, 12),
              life: 1.15
            });
          }
          if (Math.abs(l.y - (sim.cameraY + 360)) < 440) {
            audio.emit("explosion", 0.72, sim.elapsedSec);
          }
        }
      }
    }

    const discipline = sim.climbers[0];
    const ego = sim.climbers[1];

    // Step climbers
    for (const c of sim.climbers) {
      c.dashTimer = Math.max(0, c.dashTimer - dt);
      c.dashCooldown = Math.max(0, c.dashCooldown - dt);
      c.grappleTimer = Math.max(0, c.grappleTimer - dt);
      c.grappleCooldown = Math.max(0, c.grappleCooldown - dt);

      // Carry rider along rotating gear rim platform if standing on one
      if (c.standingGear) {
        const plats = getGearPlatforms(c.standingGear);
        const gp = plats[c.standingGearPlatIdx];
        if (gp) {
          c.y = gp.y;
          c.x = clamp(c.x + c.standingGear.omega * c.standingGear.r * 0.25 * dt, gp.x + 6, gp.x + gp.w - 6);
        } else {
          c.standingGear = null;
        }
      }

      if (c.archetype === "discipline") {
        if (sim.autopilot) stepAiClimber(c, dt, false);
        else stepManualDiscipline(c, dt);
      } else {
        stepAiClimber(c, dt, true);
      }

      // Grapple pull override
      if (c.grappleTimer > 0 && c.grappleAnchor) {
        const dx = c.grappleAnchor.x - c.x;
        const dy = c.grappleAnchor.y - c.y;
        const dist = Math.hypot(dx, dy) || 1;
        c.vx = (dx / dist) * cell.physics.grapplePullSpeed;
        c.vy = (dy / dist) * cell.physics.grapplePullSpeed;
      } else {
        c.grappleAnchor = null;
        // Wind-shear lateral push (reduced when dash-bracing!)
        for (const wb of sim.windBands) {
          if (c.y >= wb.yTop && c.y <= wb.yBottom) {
            const braceFactor = c.dashTimer > 0 ? 0.22 : (c.archetype === "ego" ? 1.15 : 0.72);
            c.vx += wb.dir * wb.accel * braceFactor * dt;
          }
        }
        // Gravity (clamped on wall slide)
        c.vy += cell.physics.gravity * dt;
        if (c.onWall !== 0 && c.vy > cell.physics.wallSlideMaxVy) {
          c.vy = cell.physics.wallSlideMaxVy;
        }
      }

      const prevY = c.y;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.onGround = false;
      c.onWall = 0;

      // Obsidian shaft walls (wall-slide & wall-kick surfaces!)
      const leftWall = cell.tower.leftShaftX + 14;
      const rightWall = cell.tower.rightShaftX - 14;
      if (c.x <= leftWall) {
        c.x = leftWall;
        if (c.vx < 0) c.vx = 0;
        c.onWall = -1;
      } else if (c.x >= rightWall) {
        c.x = rightWall;
        if (c.vx > 0) c.vx = 0;
        c.onWall = 1;
      }

      // Land on basalt ledges (one-way top collision)
      if (c.vy >= 0) {
        for (const l of sim.ledges) {
          if (l.broken) continue;
          if (c.x >= l.x - 8 && c.x <= l.x + l.w + 8) {
            if (prevY <= l.y + 10 && c.y >= l.y) {
              c.y = l.y;
              c.vy = 0;
              c.onGround = true;
              c.onWall = 0;
              c.standingGear = null;
              c.jumpsLeft = 2;
              if (!l.durable && !l.crumbling) {
                l.crumbling = true;
                l.crumbleTimer = c.archetype === "ego" ? 0.22 : 0; // Ego stomps harder, cracking basalt faster!
              }
              break;
            }
          }
        }
      }

      // Land on rotating gear rim platforms
      if (!c.onGround && c.vy >= 0) {
        for (const g of sim.gears) {
          if (Math.abs(c.y - g.y) > g.r + 32) continue;
          const plats = getGearPlatforms(g);
          for (const gp of plats) {
            if (c.x >= gp.x - 8 && c.x <= gp.x + gp.w + 8) {
              if (prevY <= gp.y + 14 && c.y >= gp.y - 2) {
                c.y = gp.y;
                c.vy = 0;
                c.onGround = true;
                c.onWall = 0;
                c.standingGear = g;
                c.standingGearPlatIdx = gp.idx;
                c.jumpsLeft = 2;
                break;
              }
            }
          }
          if (c.onGround) break;
        }
      }

      // Safety catch if a climber slips too far below camera frame so the head-to-head race stays non-stop
      const floorCatchY = Math.min(cell.tower.baseFloorY, sim.cameraY + stageCanvas.height + cell.physics.rescueDropPx * 0.45);
      if (c.y > floorCatchY) {
        c.y = floorCatchY;
        c.vy = -cell.physics.jumpSpeed * 1.12;
        c.jumpsLeft = 2;
        spawnSparks(c.x, c.y, 14, c.rimColor, 1.0);
      }

      c.altitudeMeters = worldYToMeters(c.y);
      if (c.altitudeMeters > c.peakAltitudeMeters) {
        if (c.archetype === "discipline") {
          const gained = c.altitudeMeters - c.peakAltitudeMeters;
          sim.score += gained * cell.race.altitudeScorePerMeter * (1 + (sim.flowCombo - 1) * 0.08);
        }
        c.peakAltitudeMeters = c.altitudeMeters;
      }

      updateClimberIK(c, dt);
    }

    // Track lead swaps & Summit Checkpoints
    if (discipline && ego) {
      const nowLeading = discipline.altitudeMeters >= ego.altitudeMeters;
      if (nowLeading && !sim.disciplineLeading) {
        sim.overtakesCount++;
        sim.score += cell.race.overtakeBonusScore;
        sim.status = `SYSTEMS DISCIPLINE OVERTAKES IMPULSE EGO AT ${discipline.altitudeMeters.toFixed(1)}m!`;
        spawnShockwave(discipline.x, discipline.y - 36, "#ffd268", 120, 4.5);
        audio.emit("shockwave", 0.95, sim.elapsedSec);
      } else if (!nowLeading && sim.disciplineLeading) {
        sim.status = `IMPULSE EGO SURGES AHEAD (${ego.altitudeMeters.toFixed(1)}m) // HOLD RHYTHM!`;
      }
      sim.disciplineLeading = nowLeading;

      while (discipline.altitudeMeters >= sim.nextCheckpointMeters) {
        const gateY = metersToWorldY(sim.nextCheckpointMeters);
        sim.summitGatesCleared++;
        sim.score += cell.race.checkpointBonusScore;
        sim.cameraShake = Math.max(sim.cameraShake, 5.5);
        sim.status = `SUMMIT GATE #${sim.summitGatesCleared} (${sim.nextCheckpointMeters}m) CLEARED // FLOW ${sim.flowCombo}x`;
        spawnShockwave(discipline.x, gateY, "#ffcf58", 190, 6);
        spawnSparks(discipline.x, gateY, 26, "#ffe082", 1.25);
        audio.emit("wave_clear", 1.1, sim.elapsedSec);
        sim.nextCheckpointMeters += cell.race.checkpointStepMeters;
      }

      // Smooth vertical camera anchored on Systems Discipline so full 2-bone IK body stays center-frame!
      const rivalBias = clamp(ego.y - discipline.y, -90, 90) * 0.18;
      const targetCamY = Math.min(0, (discipline.y + rivalBias) - 425);
      sim.cameraY = lerp(sim.cameraY, targetCamY, clamp(dt * (cell.physics.cameraFollowLerp * 1.35), 0, 1));
      // Hard guard so Systems Discipline never drops below y=545 on screen
      if (discipline.y - sim.cameraY > 545) {
        sim.cameraY = discipline.y - 545;
      } else if (discipline.y - sim.cameraY < 190) {
        sim.cameraY = Math.min(0, discipline.y - 190);
      }
      ensureTowerAhead(Math.min(discipline.y, ego.y));
    }

    // Step particles & debris
    for (let i = sim.sparks.length - 1; i >= 0; i--) {
      const sp = sim.sparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vy += 460 * dt;
      sp.life -= dt;
      if (sp.life <= 0) sim.sparks.splice(i, 1);
    }
    for (let i = sim.shockwaves.length - 1; i >= 0; i--) {
      const sw = sim.shockwaves[i];
      sw.life -= dt;
      sw.r = lerp(sw.maxR, 12, Math.max(0, sw.life / sw.maxLife));
      if (sw.life <= 0) sim.shockwaves.splice(i, 1);
    }
    for (let i = sim.debris.length - 1; i >= 0; i--) {
      const d = sim.debris[i];
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.vy += 980 * dt;
      d.rot += d.vrot * dt;
      d.life -= dt;
      if (d.life <= 0) sim.debris.splice(i, 1);
    }
    for (const m of sim.motes) {
      m.x += m.vx * dt;
      m.yOff += m.vy * dt;
      if (m.yOff < 0) m.yOff += stageCanvas.height;
      if (m.x < cell.tower.leftShaftX + 10) m.x = cell.tower.rightShaftX - 14;
      if (m.x > cell.tower.rightShaftX - 10) m.x = cell.tower.leftShaftX + 14;
    }
  }

  function drawRotatingGear(g) {
    ctx.save();
    ctx.translate(g.x, g.y);

    // Outer bronze-gold involute gear wheel + teeth
    ctx.save();
    ctx.rotate(g.angle);
    const teeth = 16;
    ctx.fillStyle = "#191522";
    ctx.strokeStyle = "#d99b38";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let i = 0; i < teeth; i++) {
      const a0 = (i / teeth) * Math.PI * 2;
      const a1 = ((i + 0.35) / teeth) * Math.PI * 2;
      const a2 = ((i + 0.65) / teeth) * Math.PI * 2;
      const a3 = ((i + 1.0) / teeth) * Math.PI * 2;
      const rIn = g.r * 0.84;
      const rOut = g.r * 0.98;
      if (i === 0) ctx.moveTo(Math.cos(a0) * rIn, Math.sin(a0) * rIn);
      ctx.lineTo(Math.cos(a1) * rOut, Math.sin(a1) * rOut);
      ctx.lineTo(Math.cos(a2) * rOut, Math.sin(a2) * rOut);
      ctx.lineTo(Math.cos(a3) * rIn, Math.sin(a3) * rIn);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Inner spokes
    ctx.strokeStyle = "rgba(255, 194, 82, 0.38)";
    ctx.lineWidth = 3;
    for (let s = 0; s < 4; s++) {
      const sa = (s * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(sa) * 14, Math.sin(sa) * 14);
      ctx.lineTo(Math.cos(sa) * g.r * 0.8, Math.sin(sa) * g.r * 0.8);
      ctx.stroke();
    }
    ctx.restore();

    // Glowing Grapple Hub Core
    ctx.fillStyle = "#ffcf5c";
    ctx.beginPath();
    ctx.arc(0, 0, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.restore();

    // Rideable Horizontal Rim Pin Platforms (stay upright as gear turns!)
    for (const gp of getGearPlatforms(g)) {
      ctx.fillStyle = "#241d2e";
      ctx.fillRect(gp.x, gp.y, gp.w, 10);
      ctx.fillStyle = "#ffbe48";
      ctx.fillRect(gp.x, gp.y, gp.w, 3);
      ctx.strokeStyle = "rgba(255, 224, 140, 0.55)";
      ctx.lineWidth = 1;
      ctx.strokeRect(gp.x + 0.5, gp.y + 0.5, gp.w - 1, 9);
    }
  }

  function drawClimberStickman(c) {
    const p = c.pose;
    if (!p) return;

    ctx.save();

    // Additive motion ribbon trail
    if (c.trail.length >= 2) {
      ctx.globalCompositeOperation = "lighter";
      for (let i = 1; i < c.trail.length; i++) {
        const t0 = c.trail[i - 1];
        const t1 = c.trail[i];
        const u = i / c.trail.length;
        ctx.strokeStyle = c.trailColor;
        ctx.globalAlpha = u * 0.55;
        ctx.lineWidth = u * 8;
        ctx.beginPath();
        ctx.moveTo(t0.x, t0.y);
        ctx.lineTo(t1.x, t1.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1.0;
      ctx.globalCompositeOperation = "source-over";
    }

    // Active Grapple Tether Beam
    if (c.grappleTimer > 0 && c.grappleAnchor) {
      ctx.globalCompositeOperation = "lighter";
      ctx.strokeStyle = c.rimColor;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(p.armFront.endX, p.armFront.endY);
      ctx.lineTo(c.grappleAnchor.x, c.grappleAnchor.y);
      ctx.stroke();
      ctx.globalCompositeOperation = "source-over";
    }

    // Flowing Verlet Sash
    ctx.strokeStyle = c.rimColor;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let i = 1; i < c.scarf.length; i++) {
      const a = c.scarf[i - 1];
      const b = c.scarf[i];
      ctx.lineWidth = Math.max(1.8, 5.5 - i * 0.48);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    const drawLimb = (x0, y0, xm, ym, x1, y1, widthRim, widthCore) => {
      ctx.strokeStyle = c.rimColor;
      ctx.lineWidth = widthRim;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(xm, ym);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      ctx.strokeStyle = c.coreColor;
      ctx.lineWidth = widthCore;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(xm, ym);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    };

    // Back arm & back leg
    drawLimb(p.shoulderX, p.shoulderY, p.armBack.midX, p.armBack.midY, p.armBack.endX, p.armBack.endY, 7.2, 3.6);
    drawLimb(p.hipX - 2, p.hipY, p.legL.midX, p.legL.midY, p.legL.endX, p.legL.endY, 8.6, 4.4);

    // Spine / Torso
    ctx.strokeStyle = c.rimColor;
    ctx.lineWidth = 10.2;
    ctx.beginPath();
    ctx.moveTo(p.hipX, p.hipY);
    ctx.lineTo(p.shoulderX, p.shoulderY);
    ctx.stroke();

    ctx.strokeStyle = c.coreColor;
    ctx.lineWidth = 5.4;
    ctx.beginPath();
    ctx.moveTo(p.hipX, p.hipY);
    ctx.lineTo(p.shoulderX, p.shoulderY);
    ctx.stroke();

    // Front leg & front arm
    drawLimb(p.hipX + 2, p.hipY, p.legR.midX, p.legR.midY, p.legR.endX, p.legR.endY, 8.8, 4.4);
    drawLimb(p.shoulderX, p.shoulderY, p.armFront.midX, p.armFront.midY, p.armFront.endX, p.armFront.endY, 7.6, 3.6);

    // Head silhouette + glowing discipline headband / ego visor
    ctx.fillStyle = c.coreColor;
    ctx.strokeStyle = c.rimColor;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(p.headX, p.headY, cell.ik.headRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Glowing eye slit
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(p.headX + c.facing * 3 - 2, p.headY - 2, 5.5, 2.6);

    // IK Joint articulation pins (knees, elbows, ankles, wrists)
    ctx.fillStyle = c.rimColor;
    for (const [jx, jy] of [
      [p.legL.midX, p.legL.midY],
      [p.legR.midX, p.legR.midY],
      [p.armFront.midX, p.armFront.midY],
      [p.armFront.endX, p.armFront.endY]
    ]) {
      ctx.beginPath();
      ctx.arc(jx, jy, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Overhead Archetype Callout Tag
    const label = c.archetype === "discipline"
      ? `DISCIPLINE ${c.altitudeMeters.toFixed(1)}m`
      : `EGO ${c.altitudeMeters.toFixed(1)}m`;
    ctx.font = "700 10px Consolas, 'Courier New', monospace";
    ctx.textAlign = "center";
    const tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = "rgba(7, 10, 18, 0.84)";
    ctx.strokeStyle = c.rimColor;
    ctx.lineWidth = 1.2;
    ctx.fillRect(p.headX - tw * 0.5, p.headY - 30, tw, 15);
    ctx.strokeRect(p.headX - tw * 0.5, p.headY - 30, tw, 15);
    ctx.fillStyle = c.rimColor;
    ctx.fillText(label, p.headX, p.headY - 19);
    ctx.textAlign = "left";

    ctx.restore();
  }

  function renderTower() {
    const W = stageCanvas.width;
    const H = stageCanvas.height;
    const leftX = cell.tower.leftShaftX;
    const rightX = cell.tower.rightShaftX;

    ctx.save();

    // Obsidian-gold nocturnal tower core background gradient
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0.0, "#090d1c");
    bg.addColorStop(0.50, "#121528");
    bg.addColorStop(0.85, "#231a26");
    bg.addColorStop(1.0, "#3b211a");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Volumetric golden cathedral light beam down center of tower shaft
    const shaftGlow = ctx.createRadialGradient(W * 0.5, 140, 30, W * 0.5, 360, 480);
    shaftGlow.addColorStop(0.0, "rgba(255, 198, 92, 0.22)");
    shaftGlow.addColorStop(0.55, "rgba(255, 146, 54, 0.08)");
    shaftGlow.addColorStop(1.0, "rgba(10, 12, 24, 0.0)");
    ctx.fillStyle = shaftGlow;
    ctx.fillRect(leftX, 0, rightX - leftX, H);

    // Architectural background buttress ribs (parallax)
    const parallaxY = (-sim.cameraY * 0.35) % 140;
    ctx.strokeStyle = "rgba(255, 194, 92, 0.07)";
    ctx.lineWidth = 2;
    for (let ry = parallaxY - 140; ry < H + 140; ry += 140) {
      ctx.beginPath();
      ctx.moveTo(leftX, ry);
      ctx.lineTo(W * 0.5, ry - 48);
      ctx.lineTo(rightX, ry);
      ctx.stroke();
    }

    // Floating molten-gold & silver-arc motes
    ctx.globalCompositeOperation = "lighter";
    for (const m of sim.motes) {
      ctx.fillStyle = m.gold ? "rgba(255, 188, 72, 0.46)" : "rgba(120, 238, 255, 0.40)";
      ctx.beginPath();
      ctx.arc(m.x, m.yOff, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";

    // Apply camera transform (world -> screen)
    ctx.save();
    let shakeX = 0, shakeY = 0;
    if (sim.cameraShake > 0.2) {
      shakeX = Math.sin(sim.elapsedSec * 88) * sim.cameraShake;
      shakeY = Math.cos(sim.elapsedSec * 76) * sim.cameraShake * 0.7;
    }
    ctx.translate(shakeX, -sim.cameraY + shakeY);

    const viewTop = sim.cameraY - 120;
    const viewBot = sim.cameraY + H + 120;

    // Altitude Elevation Grid Lines & Summit Gate Ribbons
    const minMeters = Math.max(0, Math.floor(worldYToMeters(viewBot) / 10) * 10);
    const maxMeters = Math.ceil(worldYToMeters(viewTop) / 10) * 10;
    ctx.font = "700 10px Consolas, 'Courier New', monospace";
    for (let m = minMeters; m <= maxMeters; m += 10) {
      const wy = metersToWorldY(m);
      const isGate = m > 0 && (m % cell.race.checkpointStepMeters === 0);
      ctx.strokeStyle = isGate ? "rgba(255, 204, 84, 0.55)" : "rgba(255, 255, 255, 0.06)";
      ctx.lineWidth = isGate ? 2.4 : 1;
      ctx.setLineDash(isGate ? [10, 6] : []);
      ctx.beginPath();
      ctx.moveTo(leftX, wy);
      ctx.lineTo(rightX, wy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = isGate ? "#ffd268" : "rgba(200, 214, 240, 0.35)";
      ctx.fillText(isGate ? `SUMMIT GATE ${m}m` : `${m}m`, leftX + 10, wy - 5);
    }

    // Lateral Wind-Shear Gust Bands
    for (const wb of sim.windBands) {
      if (wb.yBottom < viewTop || wb.yTop > viewBot) continue;
      const wGrad = ctx.createLinearGradient(leftX, wb.yTop, rightX, wb.yTop);
      wGrad.addColorStop(0, "rgba(116, 234, 255, 0.04)");
      wGrad.addColorStop(0.5, "rgba(116, 234, 255, 0.13)");
      wGrad.addColorStop(1, "rgba(116, 234, 255, 0.04)");
      ctx.fillStyle = wGrad;
      ctx.fillRect(leftX, wb.yTop, rightX - leftX, wb.yBottom - wb.yTop);

      // Animated wind shear streamlines
      ctx.strokeStyle = "rgba(156, 242, 255, 0.38)";
      ctx.lineWidth = 1.6;
      for (let r = 0; r < 5; r++) {
        const sy = lerp(wb.yTop + 16, wb.yBottom - 16, r / 4);
        const travel = ((sim.elapsedSec * 360 * wb.dir + r * 190) % (rightX - leftX));
        const sx = travel < 0 ? rightX + travel : leftX + travel;
        const len = 68 * wb.dir;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(clamp(sx + len, leftX + 8, rightX - 8), sy);
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(162, 242, 255, 0.72)";
      ctx.font = "700 9.5px Consolas, 'Courier New', monospace";
      ctx.fillText(wb.dir > 0 ? "WIND SHEAR >>>" : "<<< WIND SHEAR", rightX - 116, wb.yTop + 14);
    }

    // Rotating Clockwork Gears
    for (const g of sim.gears) {
      if (g.y + g.r < viewTop || g.y - g.r > viewBot) continue;
      drawRotatingGear(g);
    }

    // Obsidian & Crumbling Basalt Ledges
    for (const l of sim.ledges) {
      if (l.broken || l.y + l.h < viewTop || l.y > viewBot) continue;
      const crackRatio = l.crumbling ? clamp(l.crumbleTimer / cell.tower.crumbleDelaySec, 0, 1) : 0;
      const jitterX = l.crumbling ? Math.sin(sim.elapsedSec * 65) * crackRatio * 2.5 : 0;

      const grad = ctx.createLinearGradient(l.x, l.y, l.x, l.y + l.h);
      grad.addColorStop(0, l.durable ? "#1c2238" : "#271d26");
      grad.addColorStop(1, "#0b0d16");
      ctx.fillStyle = grad;
      ctx.fillRect(l.x + jitterX, l.y, l.w, l.h);

      // Molten-gold top bevel (glows bright magma orange as basalt cracks!)
      ctx.fillStyle = l.durable ? "#ffcf62" : (crackRatio > 0.05 ? "#ff6828" : "#dfa248");
      ctx.fillRect(l.x + jitterX, l.y, l.w, 3);

      if (crackRatio > 0.05) {
        ctx.strokeStyle = `rgba(255, 118, 42, ${0.45 + crackRatio * 0.55})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let c = 1; c <= 3; c++) {
          const cx = l.x + jitterX + (c / 4) * l.w;
          ctx.moveTo(cx, l.y + 2);
          ctx.lineTo(cx + (c % 2 === 0 ? 7 : -7), l.y + l.h - 2);
        }
        ctx.stroke();
      }
    }

    // Falling basalt debris
    for (const d of sim.debris) {
      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(d.rot);
      ctx.fillStyle = "#ff8c3a";
      ctx.fillRect(-d.w * 0.5, -d.h * 0.5, d.w, d.h);
      ctx.restore();
    }

    // Draw Impulse Ego first, then Systems Discipline on top so hero silhouette stays crisp
    if (sim.climbers[1]) drawClimberStickman(sim.climbers[1]);
    if (sim.climbers[0]) drawClimberStickman(sim.climbers[0]);

    // Additive Shockwaves & Ember/Arc Sparks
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

    ctx.restore(); // end world transform

    // Outer Dark-Obsidian Monolith Shaft Walls with Molten-Gold & Silver Inlays
    ctx.fillStyle = "#070912";
    ctx.fillRect(0, 0, leftX, H);
    ctx.fillRect(rightX, 0, W - rightX, H);

    // Engraved vertical gold/silver wall-kick rails
    ctx.fillStyle = "#ffbe48";
    ctx.fillRect(leftX - 3, 0, 3, H);
    ctx.fillStyle = "#78eeff";
    ctx.fillRect(rightX, 0, 3, H);

    const wallNotchOff = (-sim.cameraY) % 48;
    ctx.fillStyle = "rgba(255, 190, 72, 0.25)";
    for (let ny = wallNotchOff; ny < H; ny += 48) {
      ctx.fillRect(leftX - 16, ny, 11, 4);
    }
    ctx.fillStyle = "rgba(120, 238, 255, 0.25)";
    for (let ny = wallNotchOff; ny < H; ny += 48) {
      ctx.fillRect(rightX + 5, ny, 11, 4);
    }

    ctx.restore();

    drawTowerHud();
  }

  function drawTowerHud() {
    const W = stageCanvas.width;
    const H = stageCanvas.height;
    const disc = sim.climbers[0];
    const ego = sim.climbers[1];
    const discAlt = disc ? disc.altitudeMeters : 0;
    const egoAlt = ego ? ego.altitudeMeters : 0;
    const delta = discAlt - egoAlt;

    ctx.save();

    const topGrad = ctx.createLinearGradient(0, 0, 0, 88);
    topGrad.addColorStop(0, "rgba(5, 7, 14, 0.90)");
    topGrad.addColorStop(1, "rgba(5, 7, 14, 0.0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 88);

    // Top-left Title & Discipline Climber Readout
    ctx.fillStyle = "#ffbe48";
    ctx.font = "700 10px Consolas, 'Courier New', monospace";
    ctx.fillText("TELEION DISCIPLINE IK 2D // 2-BONE IK VERTICAL PARKOUR", 16, 19);
    ctx.fillStyle = "#f5f7ff";
    ctx.font = "700 14.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("DISCIPLINE TOWER 2D: IK Parkour & Race", 16, 38);
    ctx.fillStyle = "#ffe1a0";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `WALL-KICKS ${sim.wallKicksTotal}  |  GEAR VAULTS ${sim.gearVaultsTotal}  |  FLOW ${sim.flowCombo}x`,
      16,
      56
    );

    // Top-center Split Altitude-Delta HUD!
    const mW = 384, mX = (W - mW) * 0.5, mY = 12;
    ctx.fillStyle = "rgba(9, 12, 22, 0.90)";
    ctx.strokeStyle = delta >= 0 ? "rgba(255, 190, 72, 0.55)" : "rgba(120, 238, 255, 0.55)";
    ctx.beginPath();
    ctx.roundRect(mX, mY, mW, 56, 9);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#ffbe48";
    ctx.fillText(`DISCIPLINE ${discAlt.toFixed(1)}m`, mX + 12, mY + 16);

    ctx.fillStyle = delta >= 0 ? "#42f5a1" : "#ff8e6e";
    ctx.textAlign = "center";
    const sign = delta >= 0 ? "+" : "";
    ctx.fillText(`DELTA ${sign}${delta.toFixed(1)}m`, mX + mW * 0.5, mY + 16);

    ctx.fillStyle = "#78eeff";
    ctx.textAlign = "right";
    ctx.fillText(`IMPULSE EGO ${egoAlt.toFixed(1)}m`, mX + mW - 12, mY + 16);
    ctx.textAlign = "left";

    // Split tug-of-war altitude delta bar
    const barX = mX + 12, barY = mY + 24, barW = mW - 24, barH = 13;
    const splitFrac = clamp(0.5 + delta / 40.0, 0.06, 0.94);
    const splitPx = barW * splitFrac;

    const goldG = ctx.createLinearGradient(barX, barY, barX + splitPx, barY);
    goldG.addColorStop(0, "#ff7b26");
    goldG.addColorStop(1, "#ffd264");
    ctx.fillStyle = goldG;
    ctx.fillRect(barX, barY, splitPx, barH);

    const silverG = ctx.createLinearGradient(barX + splitPx, barY, barX + barW, barY);
    silverG.addColorStop(0, "#78f0ff");
    silverG.addColorStop(1, "#2a78e8");
    ctx.fillStyle = silverG;
    ctx.fillRect(barX + splitPx, barY, barW - splitPx, barH);

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(barX + splitPx - 1.5, barY - 2, 3, barH + 4);

    ctx.fillStyle = "#b8c6e2";
    ctx.font = "600 9.5px Consolas, 'Courier New', monospace";
    ctx.textAlign = "center";
    ctx.fillText(
      `NEXT SUMMIT GATE: ${sim.nextCheckpointMeters}m  |  CRUMBLED BASALT: ${sim.ledgesCrumbled}`,
      mX + mW * 0.5,
      mY + 50
    );
    ctx.textAlign = "left";

    // Top-right Scoreboard
    ctx.fillStyle = "rgba(9, 12, 22, 0.90)";
    ctx.strokeStyle = "rgba(255, 190, 72, 0.45)";
    ctx.beginPath();
    ctx.roundRect(W - 318, 12, 302, 56, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 11px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#42f5a1";
    ctx.fillText(`FPS ${sim.fps.toFixed(0)}`, W - 304, 29);
    ctx.fillStyle = "#ffd166";
    ctx.fillText(`GATES ${sim.summitGatesCleared}`, W - 238, 29);
    ctx.fillStyle = "#78eeff";
    ctx.textAlign = "right";
    ctx.fillText(`SCORE ${Math.round(sim.score).toLocaleString()}`, W - 28, 29);
    ctx.textAlign = "left";

    ctx.fillStyle = "#d4e2fa";
    ctx.font = "600 10px Consolas, 'Courier New', monospace";
    ctx.fillText(
      `PEAK ${disc ? disc.peakAltitudeMeters.toFixed(1) : "0.0"}m | OVERTAKES ${sim.overtakesCount} | ${sim.autopilot ? "AI CLIMBER" : "MANUAL"}`,
      W - 304,
      52
    );

    // Left-column Vertical Spire Minimap Track (shows live vertical progress of both IK climbers)
    const trX = 28, trY = 128, trW = 16, trH = H - 200;
    ctx.fillStyle = "rgba(12, 15, 26, 0.88)";
    ctx.strokeStyle = "rgba(255, 190, 72, 0.36)";
    ctx.fillRect(trX, trY, trW, trH);
    ctx.strokeRect(trX, trY, trW, trH);

    const spanMax = Math.max(sim.nextCheckpointMeters + 20, discAlt + 25, egoAlt + 25, 60);
    const discMarkerY = trY + trH - clamp(discAlt / spanMax, 0, 1) * trH;
    const egoMarkerY = trY + trH - clamp(egoAlt / spanMax, 0, 1) * trH;

    ctx.fillStyle = "#78eeff";
    ctx.beginPath();
    ctx.arc(trX + trW * 0.5, egoMarkerY, 5.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffbe48";
    ctx.beginPath();
    ctx.arc(trX + trW * 0.5, discMarkerY, 6.2, 0, Math.PI * 2);
    ctx.fill();

    // Status Banner
    ctx.fillStyle = "#ffd98a";
    ctx.font = "700 10.5px Consolas, 'Courier New', monospace";
    ctx.fillText(`STATUS: ${sim.status}`, 16, 78);

    ctx.restore();
  }

  function syncUi() {
    if (btnAuto) {
      btnAuto.classList.toggle("active", sim.autopilot);
      btnAuto.textContent = sim.autopilot ? "AI CLIMBER: ON [P]" : "AI CLIMBER [P]";
    }
    if (btnAudio) {
      btnAudio.textContent = audio.muted ? "MUTED [M]" : "PERCUSSION [M]";
    }
  }

  // Interactive Controls
  window.addEventListener("keydown", (e) => {
    audio.unlock();
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
      e.preventDefault();
    }
    keys.add(e.code);
    const disc = sim.climbers[0];
    if (e.code === "KeyP") {
      sim.autopilot = !sim.autopilot;
      syncUi();
    } else if (e.code === "KeyM") {
      audio.muted = !audio.muted;
      syncUi();
    } else if (e.code === "KeyR") {
      resetSimulation(sim.seed);
    } else if (disc) {
      if (["KeyA", "KeyD", "ArrowLeft", "ArrowRight"].includes(e.code)) {
        sim.autopilot = false;
        syncUi();
      } else if (e.code === "KeyW" || e.code === "ArrowUp" || e.code === "Space") {
        sim.autopilot = false;
        triggerJumpOrWallKick(disc);
        syncUi();
      } else if (e.code === "KeyK" || e.code === "ShiftLeft" || e.code === "ShiftRight") {
        sim.autopilot = false;
        triggerBraceDash(disc, disc.facing);
        syncUi();
      } else if (e.code === "KeyE") {
        sim.autopilot = false;
        triggerGearGrapple(disc);
        syncUi();
      }
    }
  });

  window.addEventListener("keyup", (e) => keys.delete(e.code));

  stageCanvas.addEventListener("pointerdown", () => {
    audio.unlock();
    const disc = sim.climbers[0];
    if (!disc) return;
    if (!triggerGearGrapple(disc)) {
      triggerJumpOrWallKick(disc);
    }
  });

  if (btnLeap) {
    btnLeap.addEventListener("click", () => {
      audio.unlock();
      if (sim.climbers[0]) triggerJumpOrWallKick(sim.climbers[0]);
    });
  }
  if (btnDash) {
    btnDash.addEventListener("click", () => {
      audio.unlock();
      if (sim.climbers[0]) triggerBraceDash(sim.climbers[0], sim.climbers[0].facing);
    });
  }
  if (btnGrapple) {
    btnGrapple.addEventListener("click", () => {
      audio.unlock();
      if (sim.climbers[0] && !triggerGearGrapple(sim.climbers[0])) {
        triggerJumpOrWallKick(sim.climbers[0]);
      }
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
    const disc = sim.climbers[0];
    const ego = sim.climbers[1];
    const discAlt = disc ? Number(disc.altitudeMeters.toFixed(2)) : 0;
    const egoAlt = ego ? Number(ego.altitudeMeters.toFixed(2)) : 0;
    return {
      fps: Number(sim.fps.toFixed(1)),
      score: Math.round(sim.score),
      discipline_altitude_m: discAlt,
      ego_altitude_m: egoAlt,
      altitude_delta_m: Number((discAlt - egoAlt).toFixed(2)),
      summit_gates_cleared: sim.summitGatesCleared,
      wall_kicks: sim.wallKicksTotal,
      gear_vaults: sim.gearVaultsTotal,
      ledges_crumbled: sim.ledgesCrumbled,
      flow_combo: sim.flowCombo,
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
      discipline_altitude_m: st.discipline_altitude_m,
      ego_altitude_m: st.ego_altitude_m,
      altitude_delta_m: st.altitude_delta_m,
      summit_gates_cleared: st.summit_gates_cleared,
      wall_kicks: st.wall_kicks,
      gear_vaults: st.gear_vaults,
      entities: sim.climbers.length + sim.ledges.length + sim.gears.length + sim.sparks.length,
      drawCalls: 1,
      webglErrors: 0,
      status: st.status,
      seed: sim.seed
    };
  }

  const fixedDt = 1.0 / cell.timing.fixedStepHz;
  window.__teleionStep = (dtSec = fixedDt) => {
    const stepDt = clamp(Number(dtSec) || fixedDt, 0.001, 0.1);
    stepPhysics(stepDt);
    renderTower();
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
      renderTower();
      window.__teleionState = buildTeleionState();
    },
    getCaptureCanvas: () => stageCanvas,
    getTelemetry: () => getTelemetry(),
    getAudioEvents: () => audio.getEvents()
  };

  resetSimulation(sim.seed);
  renderTower();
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

    renderTower();
    sim.frame++;
    window.__teleionState = buildTeleionState();
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
}

bootDisciplineTower2D().catch((err) => {
  console.error("[DISCIPLINE TOWER 2D] Boot failed:", err);
});
