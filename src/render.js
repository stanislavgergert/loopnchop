// Draws a match on a 2D canvas, seen from behind the own player. All drawing uses local coordinates (see sim.js).
import { BOX, HIP, NET, R, TABLE, handBall, jamOf, predictBounce, shortest, sideOf, spread, topspin } from './sim.js';

const TOP = TABLE.z;
const PITCH = 0.62; // rad, how far the camera looks down
const COS = Math.cos(PITCH), SIN = Math.sin(PITCH);
const BACK_WALL = -7;
const TRAIL = 16;

export const TOPSPIN = '#ff8a3d', BACKSPIN = '#5cc8ff', FLAT = '#f4f1e6';
const SHIRTS = ['#f2c230', '#e9e4d8'];
const SKIN = '#d9a27c', DARK = '#1b2230';

const approach = (from, to, amount) => from + (to - from) * amount;
const mix = (a, b, t) => a.map((n, i) => approach(n, b[i], t));

// Poses of the racket arm, relative to the player: [to the right, towards the net, height], metres.
// elbow and hand are places. tip is where the racket points, face is where its hitting side looks. twist > 0 turns
// the right shoulder back. In a backhand the elbow stays in front of the body and the forearm turns around it.
const pose = (elbow, hand, tip, face, twist) => ({ elbow, hand, tip, face, twist: [twist] });
const CLOSED = [0, 1, -0.4], OPEN = [0, 1, 0.35];
const READY = pose([0.38, 0.16, 1.06], [0.31, 0.38, 1.03], [-0.15, 0.7, 0.7], [-0.5, 0.8, -0.3], 0);
const TOSS = pose([0.42, -0.02, 1.08], [0.52, -0.1, 1.02], [0.5, -0.3, 0.7], [0.2, 0.9, 0.2], 0.4);
const STROKES = {
  forehand: {
    top: {
      load: pose([0.42, -0.02, 1.08], [0.54, -0.12, 0.97], [0.7, -0.45, -0.25], CLOSED, 0.5),
      hit: pose([0.38, 0.2, 1.08], null, [0.9, 0.35, 0.05], CLOSED, 0.1),
      end: pose([0.24, 0.42, 1.28], [0, 0.46, 1.46], [-0.55, 0.25, 0.8], [-0.4, 0.8, -0.5], -0.4),
    },
    back: {
      load: pose([0.44, 0.02, 1.16], [0.5, 0.04, 1.4], [0.35, -0.25, 0.9], OPEN, 0.45),
      hit: pose([0.38, 0.22, 1.08], null, [0.9, 0.35, -0.05], OPEN, 0.1),
      end: pose([0.32, 0.36, 1.04], [0.3, 0.58, 0.93], [0.85, 0.35, -0.15], OPEN, -0.1),
    },
  },
  backhand: {
    top: { // from the belly button, forward and up to the chin
      load: pose([0.12, 0.36, 1.1], [-0.13, 0.28, 0.97], [-0.8, -0.15, -0.5], CLOSED, -0.3),
      hit: pose([0.08, 0.38, 1.12], null, [-0.92, 0.25, 0.1], CLOSED, -0.12),
      end: pose([0, 0.42, 1.14], [-0.24, 0.6, 1.26], [0.05, 0.62, 0.78], [0, 0.8, -0.6], 0.05),
    },
    back: { // from beside the shoulder, forward and down
      load: pose([0.08, 0.34, 1.14], [-0.2, 0.22, 1.27], [-0.6, -0.15, 0.8], OPEN, -0.35),
      hit: pose([0.06, 0.38, 1.1], null, [-0.95, 0.25, -0.05], OPEN, -0.15),
      end: pose([-0.02, 0.42, 1.06], [-0.3, 0.6, 0.93], [-0.9, 0.3, -0.15], OPEN, -0.05),
    },
  },
};
const BEHIND = {
  load: pose([0.36, -0.18, 1.08], [0.08, -0.26, 0.98], [-1, -0.05, 0.1], [0, 1, 0], -0.5),
  hit: pose([0.32, -0.2, 1.08], [-0.16, -0.22, 1], [-0.95, 0.3, 0.1], [0.3, 1, 0], -0.6),
  end: pose([0.3, -0.18, 1.1], [-0.24, -0.16, 1.1], [-0.8, 0.55, 0.2], [0.5, 0.8, 0], -0.65),
};
STROKES.trick = { top: BEHIND, back: BEHIND };
const BLADE = 0.17; // from the hand to the middle of the racket
const HIT_TIME = 0.05, END_TIME = 0.27, HOLD_TIME = 0.4; // seconds since the ball was struck
const newBody = () => ({ x: 0, y: 0, stride: 0, arm: READY, from: READY, hit: null, since: Infinity, kind: 1, style: 'forehand', bend: 0, side: 0 });

const mixPose = (a, b, t) => Object.fromEntries(Object.keys(a).map((k) => [k, mix(a[k], b[k], t)]));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function unit(v) {
  const length = Math.hypot(...v) || 1;
  return v.map((n) => n / length);
}
const spinColor = (spin) => (Math.abs(spin) < 130 ? FLAT : spin > 0 ? TOPSPIN : BACKSPIN);

// One backhand in ten is played behind the back, for show. Both screens pick the same ones.
export const isTrick = (seq) => (Math.imul(seq, 2654435761) >>> 0) % 10 === 0;

function strokeName(spin) {
  const word = spin > 0 ? 'topspin' : 'chop', size = Math.abs(spin);
  if (size < 130) return 'Flat';
  if (size > 480) return `Heavy ${word}`;
  return size < 260 ? `Light ${word}` : word[0].toUpperCase() + word.slice(1);
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const cam = { x: 0, y: 4.6, z: 3.7 };
  const crowd = Array.from({ length: 260 }, (_, i) => ({
    x: (Math.floor(i / 5) + (i % 5) * 0.37 + Math.sin(i * 12.9) * 0.12) * 0.44 - 11.5, row: 4 - (i % 5), tone: (i * i) % 4,
  }));
  let width = 1, height = 1, f = 1;
  let trail = [], labels = [], offset = { x: 0, y: 0, z: 0 }, shown = null, landing = null, landingSeq = -1;
  let bodies = [0, 1].map(newBody);

  function resize() {
    const w = Math.round(canvas.clientWidth * devicePixelRatio), h = Math.round(canvas.clientHeight * devicePixelRatio);
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    width = w; height = h;
    f = Math.min(h * 1.15, w * 0.85);
  }

  function project(x, y, z) {
    const ahead = cam.y - y, up = z - cam.z;
    const depth = Math.max(0.2, ahead * COS - up * SIN);
    const scale = f / depth;
    return { x: width / 2 + (x - cam.x) * scale, y: height * 0.5 - (up * COS + ahead * SIN) * scale, scale };
  }

  // The point on the table plane under a page position: x, and y as distance behind the net.
  function toTable(clientX, clientY) {
    const box = canvas.getBoundingClientRect();
    const a = ((clientX - box.left) * (width / box.width) - width / 2) / f;
    const b = (height * 0.5 - (clientY - box.top) * (height / box.height)) / f;
    const down = SIN - b * COS;
    if (down < 0.02) return { x: cam.x + a * 60, y: 60 }; // above the horizon
    const t = (cam.z - TOP) / down;
    return { x: cam.x + a * t, y: (COS + b * SIN) * t - cam.y };
  }

  function path(points) {
    ctx.beginPath();
    for (const [x, y, z] of points) {
      const p = project(x, y, z);
      ctx.lineTo(p.x, p.y);
    }
  }
  function area(points, fill) {
    path(points);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  const flat = (x1, y1, x2, y2, z, fill) => area([[x1, y1, z], [x2, y1, z], [x2, y2, z], [x1, y2, z]], fill);
  const upright = (x1, x2, y, z1, z2, fill) => area([[x1, y, z1], [x2, y, z1], [x2, y, z2], [x1, y, z2]], fill);
  const ring = (x, y, z, r) => path(Array.from({ length: 33 }, (_, i) => [x + Math.cos((i / 16) * Math.PI) * r, y + Math.sin((i / 16) * Math.PI) * r, z]));
  function limb(from, to, thick, color) {
    const a = project(...from), b = project(...to);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineCap = 'round';
    ctx.lineWidth = thick * (a.scale + b.scale) / 2;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  function dot(at, r, color) {
    const p = project(...at);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * p.scale, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  function drawHall() {
    ctx.fillStyle = '#10141f';
    ctx.fillRect(0, 0, width, height);
    for (const { x, row, tone } of crowd) {
      const at = [x, BACK_WALL - 1 - row * 0.8, 1.2 + row * 0.42];
      dot([at[0], at[1], at[2] - 0.3], 0.24, ['#232a3d', '#2c2f45', '#1e2a36', '#33293b'][tone]);
      dot(at, 0.11, ['#4a4350', '#3d3a48', '#54463f', '#413b41'][tone]);
    }
    flat(-14, BACK_WALL, 14, cam.y + 2, 0, '#8e3329');
    flat(-3.5, -5.2, 3.5, cam.y + 2, 0, '#a33d30');
    ctx.fillStyle = '#e8d9c4';
    for (let x = -10.5; x < 10; x += 2.1) { // boards along the back
      upright(x, x + 2.04, BACK_WALL, 0, 0.75, '#17324a');
      const p = project(x + 1.02, BACK_WALL, 0.37);
      ctx.font = `700 ${0.24 * p.scale}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#d8e2e6';
      ctx.fillText('LOOP & CHOP', p.x, p.y);
    }
    // The box you may move in.
    path([[-BOX.x, BOX.near, 0], [BOX.x, BOX.near, 0], [BOX.x, BOX.far, 0], [-BOX.x, BOX.far, 0], [-BOX.x, BOX.near, 0]]);
    ctx.strokeStyle = 'rgb(255 255 255 / .16)';
    ctx.lineWidth = 0.02 * f / 4;
    ctx.stroke();
  }

  function drawTable() {
    const { halfW: w, halfL: l } = TABLE;
    flat(-w - 0.1, -l - 0.05, w + 0.1, l + 0.15, 0, 'rgb(0 0 0 / .28)');
    for (const y of [-l + 0.35, l - 0.35]) {
      for (const x of [-w + 0.2, w - 0.2]) limb([x, y, 0], [x, y, TOP - 0.05], 0.05, DARK);
    }
    upright(-w, w, l, TOP - 0.06, TOP, '#0c2f42');
    flat(-w, -l, w, l, TOP, '#14607a');
    const line = (x1, y1, x2, y2) => flat(x1, y1, x2, y2, TOP, '#f3f1e8');
    line(-w, -l, w, -l + 0.025);
    line(-w, l - 0.02, w, l);
    line(-w, -l, -w + 0.02, l);
    line(w - 0.02, -l, w, l);
    line(-0.004, -l, 0.004, l);
  }

  function drawNet() {
    const { halfW: w, top } = NET;
    upright(-w, w, 0, TOP, top, 'rgb(12 20 30 / .38)');
    ctx.strokeStyle = 'rgb(235 240 240 / .16)';
    ctx.lineWidth = Math.max(1, height / 1000);
    for (let x = -w; x <= w; x += 0.06) { path([[x, 0, TOP], [x, 0, top]]); ctx.stroke(); }
    upright(-w, w, 0, top - 0.015, top, '#f7f6ef');
    for (const x of [-w, w]) limb([x, 0, TOP - 0.03], [x, 0, top], 0.02, DARK);
  }

  // forward is -1 for the own player (looks at the net from this side) and 1 for the other one.
  function drawPlayer(p, body, forward, shirt, ball, holdsBall, seq, dt) {
    const { x, y } = p;
    const moved = Math.hypot(x - body.x, y - body.y);
    body.stride += Math.min(moved, 0.2) * 9;
    Object.assign(body, { x, y });
    const step = Math.sin(body.stride) * 0.12, right = -forward;

    // The racket stays in the right hand. A ball left of the hip is a backhand, now and then behind the back.
    const swinging = body.since < HOLD_TIME;
    if (ball && !swinging) {
      const away = Math.abs(ball.vy) > 0.3 ? (ball.vx / ball.vy) * (y + forward * 0.4 - ball.y) : 0;
      const at = ball.x + Math.max(-1, Math.min(1, away)); // where the ball will pass
      body.style = (at - x) * right > HIP ? 'forehand' : isTrick(seq) ? 'trick' : 'backhand';
    } else if (holdsBall && !swinging) body.style = 'forehand';
    if (swinging) {
      const { end } = STROKES[body.style][body.kind > 0 ? 'top' : 'back'], t = body.since;
      const out = Math.min(1, Math.max(0, (t - HIT_TIME) / (END_TIME - HIT_TIME)));
      body.arm = t < HIT_TIME ? mixPose(body.from, body.hit, t / HIT_TIME) : mixPose(body.hit, end, 1 - (1 - out) ** 2);
    } else {
      const load = STROKES[body.style][p.kind > 0 ? 'top' : 'back'].load;
      const to = p.toss ? TOSS : p.kind ? mixPose(READY, load, 0.7 + 0.3 * p.charge) : READY;
      body.arm = mixPose(body.arm, to, 1 - Math.exp(-dt * 13));
    }
    body.since += dt;
    const { arm } = body, ease = 1 - Math.exp(-dt * 18);
    // Lean in over the table for a short ball, and sideways for a wide one.
    body.bend = approach(body.bend, Math.min(0.65, Math.max(0, arm.hand[1] - 0.7) * 0.85), ease);
    body.side = approach(body.side, Math.max(0, Math.abs(arm.hand[0]) - 0.62) * Math.sign(arm.hand[0]) * 0.6, ease);

    ctx.globalAlpha = 0.35;
    ring(x, y, 0, 0.3);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.globalAlpha = 1;
    const low = body.bend * 0.35;
    const at = ([across, ahead, z]) => [x + right * across, y + forward * ahead, z];
    for (const s of [-1, 1]) {
      const foot = [x + s * 0.2, y + s * step, 0.05], knee = [x + s * 0.2, y + forward * 0.12 + s * step * 0.5, 0.45];
      limb(knee, foot, 0.09, SKIN);
      limb([x + s * 0.09, y, 0.84], knee, 0.15, DARK);
      limb(foot, [foot[0], foot[1] + forward * 0.1, 0.04], 0.09, '#f4f4f0');
    }
    const sin = Math.sin(arm.twist[0]) * 0.2, cos = Math.cos(arm.twist[0]) * 0.2;
    const chest = [body.side, 0.12 + body.bend, 1.32 - low];
    const shoulder = [chest[0] + cos, chest[1] - sin, chest[2]], other = [chest[0] - cos, chest[1] + sin, chest[2]];
    const drawArm = () => {
      const elbow = [arm.elbow[0] + body.side, arm.elbow[1] + body.bend * 0.9, arm.elbow[2] - low * 0.8];
      const sleeve = mix(shoulder, elbow, 0.55);
      limb(at(shoulder), at(elbow), 0.08, SKIN);
      limb(at(shoulder), at(sleeve), 0.115, shirt);
      limb(at(elbow), at(arm.hand), 0.066, SKIN);
      const tip = unit(arm.tip), wide = unit(cross(arm.face, tip));
      const spot = (along, across) => at(arm.hand.map((n, i) => n + tip[i] * along + wide[i] * across));
      const blade = (r) => Array.from({ length: 20 }, (_, i) => spot(BLADE + Math.cos(i * Math.PI / 10) * r * 1.05, Math.sin(i * Math.PI / 10) * r));
      limb(spot(-0.03, 0), spot(0.1, 0), 0.032, '#b98a55');
      area(blade(0.09), '#d9b380');
      // Red forehand rubber, black backhand rubber. From behind the player one mostly sees the side that does not hit.
      const normal = cross(tip, wide), seesHittingSide = normal[1] * forward * COS + normal[2] * SIN > 0;
      area(blade(0.081), (body.style === 'forehand') === seesHittingSide ? '#d9343a' : '#262a33');
      dot(at(arm.hand), 0.042, SKIN);
    };
    const armBehind = (arm.hand[1] > 0) === (forward < 0); // hidden by the body, seen from the camera
    if (armBehind) drawArm();
    const freeHand = holdsBall ? [0.02, 0.27, 0.96] : [other[0] - 0.06, other[1] + 0.32, 1.04 - low * 0.5];
    const freeElbow = [approach(other[0], freeHand[0], 0.35) - 0.08, approach(other[1], freeHand[1], 0.4), 1.06 - low * 0.7];
    const drawFree = () => { limb(at(other), at(freeElbow), 0.08, SKIN); limb(at(freeElbow), at(freeHand), 0.062, SKIN); limb(at(other), at(mix(other, freeElbow, 0.55)), 0.115, shirt); };
    if (forward < 0) drawFree();
    area([at(shoulder), at(other), at([-0.13, 0.02, 0.95]), at([0.13, 0.02, 0.95])], shirt);
    limb(at(shoulder), at(other), 0.13, shirt);
    limb(at(chest), at([0, 0.02, 0.98]), 0.27, shirt);
    limb(at([-0.07, 0, 0.88]), at([0.07, 0, 0.88]), 0.2, DARK);
    const head = [chest[0], chest[1] + 0.05, 1.56 - low];
    dot(at(head), 0.115, SKIN);
    dot(at([head[0], head[1] - 0.03, head[2] + 0.04]), 0.115, forward < 0 ? '#3b2a20' : '#23201f');
    if (forward > 0) {
      dot(at([head[0], head[1] + 0.05, head[2] - 0.02]), 0.095, SKIN);
      drawFree();
    }
    if (!armBehind) drawArm();
  }

  function drawShadow(b) {
    const onTable = b.z > TOP && Math.abs(b.x) < TABLE.halfW && Math.abs(b.y) < TABLE.halfL;
    const z = onTable ? TOP : 0, gap = b.z - z;
    ring(b.x, b.y, z, 0.03 + gap * 0.02);
    ctx.fillStyle = `rgb(0 0 0 / ${Math.max(0.15, 0.55 - gap * 0.25)})`;
    ctx.fill();
  }

  function drawBall(b, spin) {
    ctx.lineCap = 'round';
    for (let i = 1; i < trail.length; i++) {
      const a = project(trail[i - 1].x, trail[i - 1].y, trail[i - 1].z), c = project(trail[i].x, trail[i].y, trail[i].z);
      ctx.globalAlpha = (i / trail.length) * (0.25 + Math.min(0.55, Math.abs(spin) / 900));
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
      ctx.lineWidth = R * 2 * c.scale * (i / trail.length);
      ctx.strokeStyle = trail[i].color;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    dot([b.x, b.y, b.z], R * 1.65, 'rgb(20 20 30 / .55)');
    dot([b.x, b.y, b.z], R * 1.4, '#fffdf4'); // a little larger than life, to be easy to follow
  }

  function drawAim(m, aim, p, mine) {
    if (mine && m.state.phase === 'rally' && m.flight && !m.flight.dead) {
      const y = -shortest(m.flight.ball, sideOf(m.me), p.kind || 1);
      ctx.setLineDash([0.05 * f / 6, 0.05 * f / 6]);
      path([[-TABLE.halfW, y, TOP], [TABLE.halfW, y, TOP]]);
      ctx.strokeStyle = 'rgb(255 255 255 / .55)';
      ctx.lineWidth = height / 450;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const color = p.kind ? (p.kind > 0 ? TOPSPIN : BACKSPIN) : '#ffe45c';
    ring(aim.x, -aim.y, TOP, spread(p.charge));
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = height / 380;
    ctx.stroke();
    for (const [dx, dy] of [[0.07, 0], [0, 0.09]]) {
      path([[aim.x - dx, -aim.y - dy, TOP], [aim.x + dx, -aim.y + dy, TOP]]);
      ctx.stroke();
    }
    if (!p.kind) return;
    const c = project(aim.x, -aim.y, TOP), r = height / 22; // how much spin is loaded
    ctx.lineWidth = height / 130;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgb(10 15 25 / .6)';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, -Math.PI / 2, -Math.PI / 2 + p.charge * Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  function drawLabels(dt) {
    labels = labels.filter((l) => (l.age += dt) < 0.9);
    for (const l of labels) {
      const p = project(l.x, l.y, l.z + 0.25 + l.age * 0.25);
      ctx.globalAlpha = Math.min(1, (0.9 - l.age) * 3);
      ctx.font = `700 ${Math.max(16 * devicePixelRatio, height / 42)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.lineWidth = height / 200;
      ctx.strokeStyle = 'rgb(10 14 24 / .8)';
      ctx.strokeText(l.text, p.x, p.y);
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, p.x, p.y);
    }
    ctx.globalAlpha = 1;
  }

  // m: the match; aim: the crosshair, or null to hide it; events: what happened since the last frame.
  function draw(m, aim, events, dt) {
    resize();
    const side = sideOf(m.me), mine = m.state.owner === m.me;
    const local = (o) => ({ ...o, x: o.x * side, y: o.y * side });
    const [own, other] = [m.players[m.me], m.players[1 - m.me]];
    const slide = 1 - Math.exp(-dt * 5);
    cam.x = approach(cam.x, own.x * 0.3, slide);
    cam.y = approach(cam.y, 3.9 + own.y * 0.3, slide);

    let ball = null, spin = 0;
    if (m.flight) {
      ball = local(m.flight.ball);
      spin = topspin(m.flight.ball);
    } else if (m.state.phase === 'serve') {
      const server = m.state.owner;
      ball = local(handBall(m.players[server], sideOf(server)));
    }
    for (const e of events) {
      if (e.type !== 'stroke') continue;
      const at = local(e), body = bodies[e.player];
      if (shown) offset = { x: shown.x - at.x, y: shown.y - at.y, z: shown.z - at.z };
      const jammed = !e.serve && jamOf(m.players[e.player], e, sideOf(e.player)) > 0.5;
      labels.push({ x: at.x, y: at.y, z: at.z, text: strokeName(e.spin) + (jammed ? ', jammed' : ''), color: spinColor(e.spin), age: 0 });
      if (e.serve) body.style = 'forehand';
      // Put the middle of the racket on the ball. A behind-the-back hit stays behind the back.
      const { hit } = STROKES[body.style][e.spin > 0 ? 'top' : 'back'], turn = e.player === m.me ? 1 : -1;
      const player = m.players[e.player], tip = unit(hit.tip);
      const spot = [(at.x * turn - player.x), player.y - at.y * turn, at.z];
      const hand = hit.hand ?? spot.map((n, i) => n - tip[i] * BLADE);
      const elbow = hit.elbow.map((n, i) => n + (hit.hand ? 0 : (hand[i] - n) * 0.25));
      Object.assign(body, { since: 0, kind: Math.sign(e.spin), from: body.arm, hit: { ...hit, hand, elbow } });
    }
    if (ball) { // the other player's stroke arrives a little late; slide to the true place instead of jumping
      const fade = Math.exp(-dt * 16);
      for (const k of ['x', 'y', 'z']) ball[k] += offset[k] *= fade;
      shown = ball;
      trail.push({ x: ball.x, y: ball.y, z: ball.z, color: spinColor(spin) });
      if (trail.length > TRAIL) trail.shift();
    } else shown = null;
    if (!m.flight) trail = [];
    if (landingSeq !== m.state.seq) {
      landingSeq = m.state.seq;
      const spot = m.state.phase === 'rally' && mine && m.flight ? predictBounce(m.flight) : null;
      landing = spot && local(spot);
    }

    drawHall();
    const far = { ...other, x: -other.x, y: -other.y };
    const low = ball && ball.z < TOP && Math.abs(ball.y) < TABLE.halfL + 0.3;
    const paintBall = () => { drawShadow(ball); drawBall(ball, spin); };
    const layer = !ball ? '' : ball.y < far.y ? 'behind' : low || ball.y < -TABLE.halfL ? 'beyond' : ball.y < 0 ? 'far' : 'near';
    if (layer === 'behind') paintBall();
    const target = m.flight && !m.flight.dead ? ball : null, serving = m.state.phase === 'serve';
    drawPlayer(far, bodies[1 - m.me], 1, SHIRTS[1 - m.me], !mine && target, serving && !mine, m.state.seq, dt);
    if (layer === 'beyond') paintBall();
    drawTable();
    if (landing && !m.flight?.there) {
      ring(landing.x, landing.y, TOP, 0.07);
      ctx.strokeStyle = 'rgb(255 255 255 / .8)';
      ctx.lineWidth = height / 420;
      ctx.stroke();
    }
    if (aim) drawAim(m, aim, own, mine);
    if (layer === 'far') paintBall();
    drawNet();
    drawPlayer(own, bodies[m.me], -1, SHIRTS[m.me], mine && target, serving && mine, m.state.seq, dt);
    if (layer === 'near') paintBall(); // always visible, even in front of the own player
    drawLabels(dt);
  }

  function reset() {
    trail = [];
    labels = [];
    shown = landing = null;
    landingSeq = -1;
    offset = { x: 0, y: 0, z: 0 };
    bodies = bodies.map(newBody);
  }

  return { draw, toTable, reset };
}
