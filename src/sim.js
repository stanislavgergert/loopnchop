// Table tennis: physics, strokes, rules and match state. No browser code. Design: ../PLAN.md.
//
// World: metres. x runs along the net, y along the table (net at 0), z up from the floor.
// Player 0 stands at positive y, player 1 at negative y. "Local" means seen by one player:
// that player is at positive y, their right is positive x. Turning by 180 degrees converts both ways.

export const DT = 1 / 120; // one tick, seconds of wall time
export const TIME_SCALE = 0.6; // the ball's clock; a real rally is too fast for keyboard and mouse
export const TABLE = { halfW: 0.7625, halfL: 1.37, z: 0.76 };
export const NET = { halfW: 0.915, top: 0.9125 };
export const R = 0.02;
export const BOX = { x: 1.7, near: 1.55, far: 3.4 }; // where a player may stand, local
const SERVE_X = 0.7; // from further out, a serve down the line would miss the own side
export const TOSS_TIME = 0.45;

const G = 9.81;
const AIR = 0.279; // half of air density * ball area / mass
const DRAG = 0.45;
const RESTITUTION = 0.91;
const FRICTION = 0.25;
const H = 0.0025; // physics step in ball time

const MAX_TOP = 800; // rad/s, about 130 turns per second
const MAX_BACK = 620;
const HEAVY = 600; // incoming spin that needs a full answer
const KICK_UP = 0.4, KICK_DOWN = 0.52; // rad, how far unanswered heavy topspin or backspin turns the shot
const CHARGE_TIME = 0.9;
const SWING_TIME = 0.22;
const RECOVERY = 0.3;
export const HIP = 0.12; // m right of the player's middle
const JAM_ERROR = 0.75; // m, how much too long a stroke from the hip can go
const POINT_PAUSE = 2;
const GAME_PAUSE = 4;
const GAME_POINTS = 11;
export const GAMES_TO_WIN = 4; // best of 7

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
export const sideOf = (player) => (player ? -1 : 1);

// Ball flight. A ball is { x, y, z, vx, vy, vz, wx, wy }; the spin axis is always level, there is no sidespin.

function fly(b) {
  const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
  const w = Math.sqrt(b.wx * b.wx + b.wy * b.wy);
  const drag = AIR * DRAG * v;
  // Lift grows with the spin ratio r*w/v and levels off at one half.
  const lift = w > 1 && v > 0.1 ? (AIR * v * v) / (2 + v / (R * w)) / (w * v) : 0;
  const ax = -drag * b.vx + lift * b.wy * b.vz;
  const ay = -drag * b.vy - lift * b.wx * b.vz;
  const az = -drag * b.vz + lift * (b.wx * b.vy - b.wy * b.vx) - G;
  b.vx += ax * H; b.vy += ay * H; b.vz += az * H;
  b.x += b.vx * H; b.y += b.vy * H; b.z += b.vz * H;
}

// A hollow ball either slides along the surface or grips it, depending on friction.
function bounce(b, surface, restitution = RESTITUTION) {
  const down = -b.vz;
  b.z = surface + R;
  b.vz = down * restitution;
  const ux = b.vx - R * b.wy, uy = b.vy + R * b.wx; // speed of the contact point
  const u = Math.sqrt(ux * ux + uy * uy);
  if (u < 1e-6) return;
  const change = Math.min(FRICTION * (1 + restitution) * down, 0.4 * u) / u;
  const dx = -ux * change, dy = -uy * change;
  b.vx += dx; b.vy += dy;
  b.wx += (1.5 / R) * dy;
  b.wy -= (1.5 / R) * dx;
}

// Moves the ball by one physics step. Returns what it touched: 'table', 'net', 'cord', 'floor' or null.
export function stepBall(b) {
  const { y, z } = b;
  fly(b);
  if (y * b.y < 0 || (b.y === 0 && y !== 0)) {
    const above = b.z - NET.top;
    if (Math.abs(b.x) < NET.halfW && above < R && b.z > TABLE.z) {
      if (above > -R / 2) { // the cord: it climbs over, slower
        b.vx *= 0.6; b.vy *= 0.5; b.vz = Math.abs(b.vz) * 0.3 + 0.5;
        b.z = NET.top + R;
        return 'cord';
      }
      b.y = Math.sign(y) * R;
      b.vx *= 0.3; b.vy *= -0.12; b.vz *= 0.3;
      b.wx *= 0.2; b.wy *= 0.2;
      return 'net';
    }
  }
  const top = TABLE.z + R;
  if (z >= top && b.z < top && Math.abs(b.x) <= TABLE.halfW + R / 2 && Math.abs(b.y) <= TABLE.halfL + R / 2) {
    bounce(b, TABLE.z);
    return 'table';
  }
  if (b.z < R && b.vz < 0) {
    bounce(b, 0, 0.7);
    return 'floor';
  }
  return null;
}

// Positive for topspin, negative for backspin, rad/s.
export function topspin(b) {
  const v = Math.hypot(b.vx, b.vy);
  return v < 0.01 ? 0 : (b.wy * b.vx - b.wx * b.vy) / v;
}

function launch(from, dirX, dirY, vh, vz, spin) {
  return { x: from.x, y: from.y, z: from.z, vx: dirX * vh, vy: dirY * vh, vz, wx: -spin * dirY, wy: spin * dirX };
}

// Strokes

// Flies until the ball comes down to table height, `bounces` + 1 times. The net is only measured, not hit.
function trace(from, dirX, dirY, vh, vz, spin, bounces = 0) {
  const b = launch(from, dirX, dirY, vh, vz, spin);
  const top = TABLE.z + R;
  let netZ = -Infinity, first = null;
  for (let i = 0; i < 1600; i++) {
    const { y, z } = b;
    fly(b);
    if (y * b.y <= 0 && y !== 0) netZ = b.z;
    if (b.vz < 0 && b.z < top && (z >= top || !first)) {
      if (!bounces--) break;
      first = { x: b.x, y: b.y };
      bounce(b, TABLE.z);
    }
  }
  return { reach: Math.hypot(b.x - from.x, b.y - from.y), netZ, first };
}

function bisect(lo, hi, tooFar) {
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (tooFar(mid)) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

const CLEAR = NET.top + R + 0.05;

// The fastest launch between slow and fast that lands on the target and clears the net.
function aimShot(from, target, fast, slow, spin) {
  const distance = Math.hypot(target.x - from.x, target.y - from.y);
  const dirX = (target.x - from.x) / distance, dirY = (target.y - from.y) / distance;
  for (let vh = fast; ; vh = Math.max(slow, vh * 0.94)) {
    const vz = bisect(-8, 8, (n) => trace(from, dirX, dirY, vh, n, spin).reach > distance);
    if (trace(from, dirX, dirY, vh, vz, spin).netZ > CLEAR) return { dirX, dirY, vh, vz };
    if (vh === slow) { // too fast for this target: clear the net and land longer
      return { dirX, dirY, vh, vz: bisect(-8, 8, (n) => trace(from, dirX, dirY, vh, n, spin).netZ > CLEAR) };
    }
  }
}

// The shortest landing point, as distance behind the net, that can be played from this ball.
export function shortest(ball, side, kind) {
  const pace = Math.hypot(ball.vx, ball.vy);
  const behind = Math.max(0, ball.y * side - TABLE.halfL);
  return clamp(0.12 + (kind < 0 ? 0.07 : 0.1) * Math.max(0, pace - 2) + 0.2 * behind, 0.12, 1.1);
}

// Radius of the circle in which the ball may land.
export const spread = (charge, stretch = 0) => 0.04 + 0.13 * charge * charge + 0.3 * stretch * stretch;

function scatter(target, radius, random) {
  const angle = random() * Math.PI * 2, r = Math.sqrt(random()) * radius;
  return { x: target.x + Math.cos(angle) * r, y: target.y + Math.sin(angle) * r };
}

// kind is 1 for topspin and -1 for backspin; aim is local: x, and y as distance behind the net.
export function strike(ball, side, { kind, charge, aim, stretch = 0, jam = 0 }, random = Math.random) {
  const pace = Math.hypot(ball.vx, ball.vy);
  const incoming = topspin(ball);
  const heavy = clamp(incoming / HEAVY, -1, 1);
  // A stroke that keeps the ball turning is easy. One that reverses the spin needs as much load as came in.
  const reverses = (kind > 0) === (heavy < 0);
  const answered = reverses ? Math.min(1, (charge + 0.1) / (Math.abs(heavy) + 0.01)) : 0.8 + 0.2 * charge;
  // After the ball turns around, its topspin is backspin and the other way round.
  const spin = kind * (60 + charge * (kind > 0 ? MAX_TOP - 60 : MAX_BACK - 60)) - 0.2 * incoming;

  const wanted = { x: aim.x, y: Math.max(aim.y, shortest(ball, side, kind)) };
  const landing = scatter(wanted, spread(charge, stretch), random);
  landing.y += random() * jam * JAM_ERROR;
  const target = { x: landing.x * side, y: -Math.max(0.05, landing.y) * side };

  const smash = clamp((ball.z - NET.top - 0.15) / 0.35, 0, 1);
  const slow = 1.8 + (kind > 0 ? 0.3 : 0.2) * pace;
  const behind = Math.max(0, ball.y * side - TABLE.halfL); // from further back the ball needs more pace
  const fast = Math.max(slow, (kind > 0 ? 6 + 6.5 * charge + 6 * smash : 4.5 + 2 * charge) * (1 - 0.25 * stretch) + behind);
  const { dirX, dirY, vh, vz } = aimShot(ball, target, fast, slow, spin);
  const kick = heavy * (1 - answered) * (heavy > 0 ? KICK_UP : KICK_DOWN);
  return launch(ball, dirX, dirY, vh, vz + vh * kick, spin);
}

// A serve bounces on the own side first. Of all launches that land on the target, take the flattest legal one.
export function serve(from, side, { kind, charge, aim }, random = Math.random) {
  const least = kind > 0 ? 0.3 : 0.2; // no legal serve lands shorter, topspin runs on
  const landing = scatter({ x: aim.x, y: Math.max(aim.y, least) }, spread(charge), random);
  const target = { x: landing.x * side, y: -Math.max(least, landing.y) * side };
  const distance = Math.hypot(target.x - from.x, target.y - from.y);
  const dirX = (target.x - from.x) / distance, dirY = (target.y - from.y) / distance;
  const spin = kind * (40 + charge * 460);
  let best = null;
  for (let vz = -4; vz <= 1.5; vz += 0.25) {
    const vh = bisect(1, 14, (n) => trace(from, dirX, dirY, n, vz, spin, 1).reach > distance);
    const { reach, netZ, first } = trace(from, dirX, dirY, vh, vz, spin, 1);
    const y = first.y * side;
    const legal = y > 0.05 && y < TABLE.halfL - 0.03 && Math.abs(first.x) < TABLE.halfW && Math.abs(reach - distance) < 0.05;
    const height = Math.abs(netZ - CLEAR) + (legal && netZ >= CLEAR ? 0 : 10);
    if (!best || height < best.height) best = { vh, vz, height };
  }
  return launch(from, dirX, dirY, best.vh, best.vz, spin);
}

// Rules

export function serverOf({ points: [a, b], games, first }) {
  const turn = a >= 10 && b >= 10 ? a + b : Math.floor((a + b) / 2);
  return (first + games[0] + games[1] + turn) % 2;
}

const newFlight = (s) => ({ ball: { ...s.ball }, hitter: 1 - s.owner, serve: s.serve, own: 0, there: 0, netted: false, dead: false, time: 0 });

// Follows one touch of a flight. Returns null, or how the point ends: { winner, why }; a let has no winner.
export function judge(f, touch) {
  const { hitter } = f, receiver = 1 - hitter;
  if (touch === 'net' || touch === 'cord') f.netted = true;
  if (touch === 'floor') {
    return f.there ? { winner: hitter, why: 'missed' } : { winner: receiver, why: f.netted ? 'net' : 'out' };
  }
  if (touch !== 'table') return null;
  if (f.ball.y * sideOf(hitter) > 0) {
    if (f.there) return { winner: hitter, why: 'missed' }; // it bounced back over the net
    if (++f.own > (f.serve ? 1 : 0)) return { winner: receiver, why: f.netted ? 'net' : 'own' };
    return null;
  }
  if (f.serve && !f.own) return { winner: receiver, why: 'fault' };
  if (++f.there === 2) return { winner: hitter, why: 'missed' };
  return f.serve && f.netted ? { winner: null, why: 'let' } : null;
}

export function addPoint({ points, games }, winner) {
  points = points.map((n, i) => n + (i === winner));
  const won = points[winner] >= GAME_POINTS && points[winner] - points[1 - winner] >= 2;
  if (won) games = games.map((n, i) => n + (i === winner));
  return { points, games, won, over: games[winner] === GAMES_TO_WIN };
}

// Match. Each side runs one. `state` is shared: only its owner may change it, and each change raises seq.

const newPlayer = () => ({ x: 0, y: 2, vx: 0, vy: 0, kind: 0, charge: 0, swing: 0, rest: 0, toss: 0 });

export function createMatch(me, first = 0) {
  return {
    me,
    players: [newPlayer(), newPlayer()],
    state: { seq: me ? 0 : 1, owner: me ? 0 : first, phase: 'serve', serve: true, ball: null, points: [0, 0], games: [0, 0], first, winner: null, why: null },
    flight: null,
    ping: 0, // seconds, there and back
    wait: 0, // until the owner ends the pause between points
    events: [], // for sound and effects; the caller empties it
  };
}

function enter(m, state) {
  m.state = state;
  if (state.phase === 'rally') {
    m.flight = newFlight(state);
    m.events.push({ type: 'stroke', player: 1 - state.owner, spin: topspin(state.ball), serve: state.serve, ...state.ball });
  } else if (state.phase === 'serve') m.flight = null;
  else m.events.push({ type: 'score', winner: state.winner, why: state.why });
}

const commit = (m, change) => enter(m, { ...m.state, ...change, seq: m.state.seq + 1 });

// Takes over the other player's state if they had the right to change it.
export function adopt(m, state) {
  if (state.seq <= m.state.seq || m.state.owner === m.me) return;
  m.wait = state.won ? GAME_PAUSE : POINT_PAUSE;
  enter(m, state);
}

export function rematch(m) {
  if (m.state.phase !== 'over' || m.state.owner !== m.me) return;
  const first = 1 - m.state.first;
  commit(m, { owner: first, phase: 'serve', serve: true, ball: null, points: [0, 0], games: [0, 0], first, winner: null, why: null });
}

function endPoint(m, { winner, why }) {
  m.flight.dead = true;
  if (winner === null) {
    m.wait = POINT_PAUSE;
    return commit(m, { phase: 'point', winner, why, won: false, owner: serverOf(m.state) });
  }
  const { points, games, won, over } = addPoint(m.state, winner);
  m.wait = won ? GAME_PAUSE : POINT_PAUSE;
  // The points stay on the board during the pause; nextServe clears them.
  const next = serverOf({ points: won ? [0, 0] : points, games, first: m.state.first });
  commit(m, { phase: over ? 'over' : 'point', winner, why, won, points, games, owner: over ? 0 : next });
}

function nextServe(m) {
  commit(m, { phase: 'serve', serve: true, ball: null, winner: null, why: null, won: false, points: m.state.won ? [0, 0] : m.state.points });
}

// Where the server holds the ball, world coordinates.
export function handBall(p, side) {
  return { x: clamp(p.x, -SERVE_X, SERVE_X) * side, y: Math.max(TABLE.halfL + 0.05, p.y - 0.25) * side, z: 1 + 1.2 * p.toss * (1 - p.toss) };
}

// How well the player stands to the ball: 0 is comfortable, 1 is full stretch, null is out of reach.
export function stretchTo(p, ball, side) {
  const dx = Math.abs(ball.x * side - p.x), ahead = p.y - ball.y * side;
  // Right at the table a player can lean in over it, all the way to the net, but only for a slow ball.
  const lean = 0.55 * clamp((2 - p.y) / 0.35, 0, 1) * clamp((4.5 - Math.hypot(ball.vx, ball.vy)) / 1.5, 0, 1);
  if (dx > 0.85 || ahead < -0.25 || ahead > 1 + lean || ball.z < 0.35 || ball.z > 2) return null;
  const forward = Math.max(0, 0.1 - ahead, ahead - 0.7 - lean);
  return clamp(Math.hypot(Math.max(0, dx - 0.5) / 0.35, forward / 0.3), 0, 1);
}

// The weak spot of a right-hander: at the right hip neither forehand nor backhand has room. 1 is dead on it.
export function jamOf(p, ball, side) {
  const dx = ball.x * side - p.x, ahead = p.y - ball.y * side;
  return clamp(1.35 - Math.abs(dx - HIP) / 0.2, 0, 1) * clamp((1 - ahead) / 0.3, 0, 1);
}

function movePlayer(p, input) {
  const length = Math.max(1, Math.hypot(input.mx, input.my));
  const speed = p.toss ? 0 : p.kind ? 2 : 3.4; // loading a stroke costs speed
  const grip = 1 - Math.exp(-14 * DT);
  p.vx += ((input.mx / length) * speed - p.vx) * grip;
  p.vy += ((input.my / length) * speed - p.vy) * grip;
  p.x = clamp(p.x + p.vx * DT, -BOX.x, BOX.x);
  p.y = clamp(p.y + p.vy * DT, BOX.near, BOX.far);
}

// input: { mx, my, button, aim }; button is 1, -1 or 0, aim is local. Returns true on the tick of release.
function loadStroke(p, input) {
  p.rest = Math.max(0, p.rest - DT);
  if (p.swing > 0) {
    p.swing = Math.max(0, p.swing - DT);
    if (!p.swing) Object.assign(p, { kind: 0, charge: 0, rest: RECOVERY });
    return false;
  }
  if (p.toss || p.rest) return false;
  if (!p.kind) p.kind = input.button;
  if (!p.kind) return false;
  if (input.button === p.kind) {
    p.charge = Math.min(1, p.charge + DT / CHARGE_TIME);
    return false;
  }
  return true;
}

const endStroke = (p) => Object.assign(p, { kind: 0, charge: 0, swing: 0, toss: 0, rest: RECOVERY });

function playServe(m, p, released, aim, random) {
  if (released) p.toss = DT / TOSS_TIME;
  else if (p.toss) p.toss += DT / TOSS_TIME;
  if (p.toss < 1) return;
  const side = sideOf(m.me);
  p.toss = 0;
  const ball = serve(handBall(p, side), side, { ...p, aim }, random);
  endStroke(p);
  commit(m, { phase: 'rally', serve: true, ball, owner: 1 - m.me });
}

export function tick(m, input, random = Math.random) {
  const { me } = m, p = m.players[me], mine = m.state.owner === me, side = sideOf(me);
  const aim = { x: clamp(input.aim.x, -TABLE.halfW, TABLE.halfW), y: clamp(input.aim.y, 0, TABLE.halfL) };
  movePlayer(p, input);
  const released = loadStroke(p, input);
  if (m.state.phase === 'serve' && mine) {
    p.x -= Math.sign(p.x) * clamp(Math.abs(p.x) - SERVE_X, 0, 6 * DT); // walk back in, faster than the player can leave
    return playServe(m, p, released, aim, random);
  }
  if (released) p.swing = SWING_TIME;

  if (m.state.phase === 'point' && mine) {
    m.wait -= DT;
    if (m.wait <= 0) return nextServe(m);
  }
  const f = m.flight;
  if (!f) return;
  // The other player sees this ball one trip later and the answer needs one trip back. Slow the ball to fit.
  const rate = mine ? 1 : 0.8 / (0.8 + Math.min(m.ping, 0.5));
  for (f.time += DT * TIME_SCALE * rate; f.time >= H; f.time -= H) {
    if (mine && m.state.phase === 'rally' && p.swing > 0 && f.there === 1) {
      const stretch = stretchTo(p, f.ball, side);
      if (stretch !== null) {
        const ball = strike(f.ball, side, { kind: p.kind, charge: p.charge, aim, stretch, jam: jamOf(p, f.ball, side) }, random);
        endStroke(p);
        return commit(m, { ball, serve: false, owner: 1 - me });
      }
    }
    const touch = stepBall(f.ball);
    if (!touch) continue;
    m.events.push({ type: touch, speed: Math.abs(f.ball.vz), ...f.ball });
    if (f.dead) continue;
    const end = judge(f, touch);
    if (!end) continue;
    f.dead = true;
    if (mine && m.state.phase === 'rally') endPoint(m, end);
  }
}

// Where the ball will first bounce on the receiver's side, or null.
export function predictBounce(flight) {
  const f = { ...flight, ball: { ...flight.ball } };
  for (let i = 0; i < 1200 && !f.there && !f.dead; i++) {
    const touch = stepBall(f.ball);
    if (touch && judge(f, touch)) return null;
  }
  return f.there === 1 && !flight.there ? { x: f.ball.x, y: f.ball.y } : null;
}

// Packets: { t, echo, p, s }. Everything that arrives is untrusted and is checked here.

const finite = (o, keys) => typeof o === 'object' && o !== null && keys.every((k) => Number.isFinite(o[k]) && Math.abs(o[k]) < 1e5);
const pair = (list, max) => Array.isArray(list) && list.length === 2 && list.every((n) => Number.isInteger(n) && n >= 0 && n <= max);
const PLAYER_KEYS = ['x', 'y', 'kind', 'charge', 'swing', 'toss'];
const BALL_KEYS = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'wx', 'wy'];
const pickKeys = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

export const outgoing = (m) => ({ p: pickKeys(m.players[m.me], PLAYER_KEYS), s: m.state });

export function parsePacket(d) {
  const p = d?.p, s = d?.s;
  const ok = Number.isFinite(d?.t) && Number.isFinite(d.echo) && finite(p, PLAYER_KEYS) && finite(s, ['seq'])
    && ['serve', 'rally', 'point', 'over'].includes(s.phase)
    && [0, 1].includes(s.owner) && [0, 1].includes(s.first) && [0, 1, null].includes(s.winner)
    && [null, 'missed', 'net', 'out', 'own', 'fault', 'let'].includes(s.why)
    && pair(s.points, 999) && pair(s.games, GAMES_TO_WIN)
    && (s.ball === null ? s.phase !== 'rally' : finite(s.ball, BALL_KEYS));
  if (!ok) return null;
  const unit = (n) => clamp(n, 0, 1);
  return {
    t: d.t,
    echo: d.echo,
    p: { x: clamp(p.x, -BOX.x, BOX.x), y: clamp(p.y, BOX.near, BOX.far), kind: Math.sign(p.kind), charge: unit(p.charge), swing: unit(p.swing), toss: unit(p.toss) },
    s: { seq: s.seq, owner: s.owner, phase: s.phase, serve: s.serve === true, ball: s.ball && pickKeys(s.ball, BALL_KEYS), points: s.points, games: s.games, first: s.first, winner: s.winner, why: s.why, won: s.won === true },
  };
}
