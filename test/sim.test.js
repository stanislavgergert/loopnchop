import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOX, DT, HIP, R, TABLE, TIME_SCALE, addPoint, adopt, createMatch, jamOf, judge, outgoing, parsePacket, rematch, serve, serverOf, shortest, sideOf, stepBall, strike, stretchTo, tick, topspin,
} from '../src/sim.js';
import { isTrick } from '../src/render.js';

const exact = () => 0; // no scatter
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// A ball that comes to player 0, with topspin (or backspin when negative).
const incoming = (speed, spin, { x = 0, y = 1.9, z = 1 } = {}) => ({ x, y, z, vx: 0, vy: speed, vz: 0, wx: -spin, wy: 0 });
const follow = (ball, hitter = 0, isServe = false) => {
  const f = { ball: { ...ball }, hitter, serve: isServe, own: 0, there: 0, netted: false };
  let bounce = null, end = null;
  for (let i = 0; i < 4000 && !end; i++) {
    const touch = stepBall(f.ball);
    if (!touch) continue;
    end = judge(f, touch);
    if (f.there === 1 && !bounce) bounce = { ...f.ball };
  }
  return { bounce, end };
};
const loop = (charge, y = 1.2) => ({ kind: 1, charge, aim: { x: 0.3, y } });
const chop = (charge, y = 1) => ({ kind: -1, charge, aim: { x: 0.3, y } });

test('a ball dropped from 30 cm bounces to 24-26 cm, as the real rules ask', () => {
  const b = { x: 0.3, y: 0.5, z: TABLE.z + 0.3 + R, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0 };
  while (stepBall(b) !== 'table');
  let top = 0;
  while (b.vz > 0) { stepBall(b); top = b.z - TABLE.z - R; }
  assert.ok(top > 0.23 && top < 0.26, `${top}`);
});

test('topspin dips and backspin floats', () => {
  const range = (spin) => {
    const b = { x: 2, y: 1.5, z: 1.2, vx: 0, vy: -8, vz: 1, wx: spin, wy: 0 }; // beside the table
    while (stepBall(b) !== 'floor');
    return -b.y;
  };
  assert.ok(range(600) < range(0) - 0.5);
  assert.ok(range(-600) > range(0) + 0.5);
});

test('topspin kicks off the table and backspin brakes', () => {
  const after = (spin) => {
    const b = { x: 0, y: 1, z: TABLE.z + 0.03, vx: 0, vy: -4, vz: -3, wx: spin, wy: 0 };
    while (stepBall(b) !== 'table');
    return -b.vy;
  };
  assert.ok(after(700) > 4.5);
  assert.ok(after(-500) < 3);
});

test('strokes land where they are aimed, from both ends', () => {
  for (const side of [1, -1]) {
    for (const stroke of [loop(0), loop(0.5), loop(1), chop(0.6), chop(1)]) {
      const from = incoming(4, 0);
      const ball = strike({ ...from, y: from.y * side, vy: from.vy * side }, side, stroke, exact);
      const { bounce } = follow(ball, side > 0 ? 0 : 1);
      assert.ok(Math.hypot(bounce.x - 0.3 * side, bounce.y + stroke.aim.y * side) < 0.12, JSON.stringify({ side, stroke, bounce }));
    }
  }
});

test('longer loading gives more spin', () => {
  const spin = (stroke) => topspin(strike(incoming(4, 0), 1, stroke, exact));
  assert.ok(spin(loop(1)) > 2 * spin(loop(0.3)) && spin(loop(0.3)) > 100);
  assert.ok(spin(chop(1)) < 2 * spin(chop(0.3)) && spin(chop(0.3)) < -100);
});

test('a chop goes into the net unless it is answered with enough topspin or pushed back', () => {
  const heavyChop = incoming(3, -400);
  assert.equal(follow(strike(heavyChop, 1, loop(0), exact)).end.winner, 1);
  assert.equal(follow(strike(heavyChop, 1, loop(0.8), exact)).end.why, 'missed');
  assert.equal(follow(strike(heavyChop, 1, chop(0.3), exact)).end.why, 'missed');
});

test('a heavy loop flies off a soft chop but can be blocked or chopped with load', () => {
  const heavyLoop = incoming(7, 550);
  assert.equal(follow(strike(heavyLoop, 1, chop(0, 1.2), exact)).end.why, 'out');
  assert.equal(follow(strike(heavyLoop, 1, loop(0.2, 0.9), exact)).end.why, 'missed');
  assert.equal(follow(strike(heavyLoop, 1, chop(0.9), exact)).end.why, 'missed');
});

test('a long fast ball cannot be answered with a short one', () => {
  const depth = (ball) => -follow(strike(ball, 1, chop(0.3, 0.2), exact)).bounce.y;
  assert.ok(depth(incoming(2, -50, { y: 1.3, z: 0.95 })) < 0.35);
  assert.ok(depth(incoming(9, 300, { y: 2.4 })) > 0.7);
  assert.ok(shortest(incoming(9, 0), 1, 1) > shortest(incoming(9, 0), 1, -1));
});

// How long player 1 can hit the ball, standing at the table with the ball 40 cm to the right. Wall time, seconds.
function windowAtTable(ball, isServe) {
  const f = { ball: { ...ball }, hitter: 0, serve: isServe, own: 0, there: 0, netted: false };
  let time = 0, best = 1, x = null;
  for (let i = 0; i < 4000; i++) {
    const touch = stepBall(f.ball);
    if (touch && judge(f, touch)) break;
    if (f.there !== 1) continue;
    x ??= -f.ball.x - 0.4;
    const stretch = stretchTo({ x, y: BOX.near }, f.ball, -1);
    if (stretch === null) continue;
    time += 0.0025 / TIME_SCALE;
    best = Math.min(best, stretch);
  }
  return { time, best };
}

test('every short serve and short chop can be reached from the table', () => {
  const check = (ball, isServe, name) => {
    const { time, best } = windowAtTable(ball, isServe);
    assert.ok(time > 0.3 && best < 0.65, `${name}: ${time.toFixed(2)} s, stretch ${best.toFixed(2)}`);
  };
  for (const charge of [0, 0.3, 0.6, 1]) {
    for (const x of [-0.6, 0, 0.6]) {
      for (const y of [0, 0.1, 0.2, 0.4, 0.7]) {
        for (const kind of [1, -1]) check(serve({ x: 0, y: 1.5, z: 1 }, 1, { kind, charge, aim: { x, y } }, exact), true, `serve ${kind} ${charge} ${x} ${y}`);
        check(strike(incoming(2, -100, { y: 1.3, z: 0.95 }), 1, { kind: -1, charge, aim: { x, y } }, exact), false, `chop ${charge} ${x} ${y}`);
      }
    }
  }
});

test('a fast ball cannot be reached far over the table, and nothing from far behind it', () => {
  const at = { x: 0.4, y: 0.3, z: 1, vx: 0, vz: 0 };
  assert.notEqual(stretchTo({ x: 0, y: BOX.near }, { ...at, vy: 1 }, 1), null);
  assert.equal(stretchTo({ x: 0, y: BOX.near }, { ...at, vy: 8 }, 1), null);
  assert.equal(stretchTo({ x: 0, y: 2.4 }, { ...at, vy: 1 }, 1), null);
});

test('a ball into the right hip flies out much more often', () => {
  const random = seeded(3);
  const outs = (dx) => {
    let n = 0;
    for (let i = 0; i < 400; i++) {
      const ball = incoming(5, 200, { x: dx, y: 1.8 }), p = { x: 0, y: 2.2 };
      const stroke = { kind: 1, charge: 0.5, aim: { x: 0, y: 1 }, stretch: stretchTo(p, ball, 1), jam: jamOf(p, ball, 1) };
      n += follow(strike(ball, 1, stroke, random)).end.why !== 'missed';
    }
    return n / 400;
  };
  const [backhand, hip, forehand] = [outs(-0.4), outs(HIP), outs(0.45)];
  assert.ok(backhand < 0.05 && forehand < 0.05, `${backhand} ${forehand}`);
  assert.ok(hip > 0.35 && hip < 0.7, `${hip}`);
});

test('about one backhand in ten goes behind the back', () => {
  const tricks = Array.from({ length: 2000 }, (_, seq) => isTrick(seq)).filter(Boolean).length;
  assert.ok(tricks > 160 && tricks < 240, `${tricks}`);
});

test('serves bounce on both sides and stay low', () => {
  for (const side of [1, -1]) {
    for (const x of [-0.7, 0, 0.7]) {
      for (const [kind, charge, y] of [[1, 0, 1], [1, 1, 1.25], [1, 0.5, 0.6], [-1, 1, 0.4], [-1, 0.5, 1], [-1, 0, 0.3]]) {
        const hand = { x: 0.7 * side, y: 1.5 * side, z: 1 };
        const { bounce, end } = follow(serve(hand, side, { kind, charge, aim: { x, y } }, exact), side > 0 ? 0 : 1, true);
        assert.equal(end.why, 'missed', JSON.stringify({ side, x, kind, charge, y, end }));
        assert.ok(Math.hypot(bounce.x - x * side, bounce.y + y * side) < 0.1);
      }
    }
  }
});

test('a serve aimed well inside the table is never a fault', () => {
  const random = seeded(5);
  for (let i = 0; i < 600; i++) {
    const stroke = { kind: i % 2 ? 1 : -1, charge: random(), aim: { x: random() - 0.5, y: random() } };
    const { bounce, end } = follow(serve({ x: random() * 1.4 - 0.7, y: 1.5, z: 1 }, 1, stroke, random), 0, true);
    assert.ok(bounce, JSON.stringify({ stroke, end }));
  }
});

test('judge ends a point the way the rules say', () => {
  const flight = (y, extra) => ({ ball: { y }, hitter: 0, serve: false, own: 0, there: 0, netted: false, ...extra });
  assert.deepEqual(judge(flight(3), 'floor'), { winner: 1, why: 'out' });
  assert.deepEqual(judge(flight(1, { netted: true }), 'floor'), { winner: 1, why: 'net' });
  assert.deepEqual(judge(flight(-3, { there: 1 }), 'floor'), { winner: 0, why: 'missed' });
  assert.deepEqual(judge(flight(1), 'table'), { winner: 1, why: 'own' });
  assert.equal(judge(flight(1, { serve: true }), 'table'), null);
  assert.deepEqual(judge(flight(-1, { serve: true }), 'table'), { winner: 1, why: 'fault' });
  assert.deepEqual(judge(flight(-1, { serve: true, own: 1, netted: true }), 'table'), { winner: null, why: 'let' });
  assert.equal(judge(flight(-1), 'table'), null);
  assert.deepEqual(judge(flight(-1, { there: 1 }), 'table'), { winner: 0, why: 'missed' });
  assert.deepEqual(judge(flight(1, { there: 1 }), 'table'), { winner: 0, why: 'missed' });
});

test('serve changes every 2 points, and every point from 10-10', () => {
  const at = (a, b, games = [0, 0]) => serverOf({ points: [a, b], games, first: 0 });
  assert.deepEqual([at(0, 0), at(1, 0), at(1, 1), at(2, 1), at(2, 2)], [0, 0, 1, 1, 0]);
  assert.deepEqual([at(10, 9), at(10, 10), at(11, 10), at(11, 11)], [1, 0, 1, 0]);
  assert.equal(at(0, 0, [1, 0]), 1);
});

test('a game needs 11 points and a lead of 2, a match needs 4 games', () => {
  assert.equal(addPoint({ points: [10, 9], games: [0, 0] }, 0).won, true);
  assert.equal(addPoint({ points: [10, 10], games: [0, 0] }, 0).won, false);
  assert.deepEqual(addPoint({ points: [12, 11], games: [3, 2] }, 0), { points: [13, 11], games: [4, 2], won: true, over: true });
});

test('a player stays inside the box', () => {
  const m = createMatch(0, 1); // receives, a server is kept closer to the middle
  for (const [mx, my] of [[1, 1], [-1, -1]]) {
    for (let i = 0; i < 400; i++) tick(m, { mx, my, button: 0, aim: { x: 0, y: 1 } });
    assert.deepEqual([m.players[0].x, m.players[0].y], mx > 0 ? [BOX.x, BOX.far] : [-BOX.x, BOX.near]);
  }
});

// A bot that reads the ball, moves to it, loads and swings.
function bot(random) {
  let plan = null;
  return (m) => {
    const { me, state, flight } = m, p = m.players[me], side = sideOf(me);
    if (plan?.seq !== state.seq) {
      const heavy = state.ball ? topspin(state.ball) : 0;
      const kind = random() < (heavy < -150 ? 0.6 : 0.75) ? 1 : -1;
      plan = { seq: state.seq, kind, load: 0.35 + random() * 0.55, aim: { x: random() * 1.3 - 0.65, y: 0.5 + random() * 0.7 }, wait: 0 };
    }
    const input = { mx: 0, my: 0, button: 0, aim: plan.aim };
    if (state.phase === 'serve' && state.owner === me) input.button = p.charge < plan.load ? plan.kind : 0;
    if (state.phase !== 'rally' || state.owner !== me) {
      input.mx = Math.abs(p.x) > 0.1 ? -Math.sign(p.x) : 0;
      input.my = Math.abs(p.y - 2.1) > 0.1 ? Math.sign(2.1 - p.y) : 0;
      return input;
    }
    // Fly ahead to the first point after the bounce where the ball starts to fall or passes the end line.
    const f = { ...flight, ball: { ...flight.ball } };
    for (let i = 0; i < 1500 && !(f.there && (f.ball.vz < 0 || f.ball.y * side > 1.9)); i++) {
      const touch = stepBall(f.ball);
      if (touch && judge(f, touch)) break;
    }
    const dx = f.ball.x * side - 0.42 - p.x, dy = f.ball.y * side + 0.4 - p.y;
    input.mx = Math.abs(dx) > 0.06 ? Math.sign(dx) : 0;
    input.my = Math.abs(dy) > 0.06 ? Math.sign(dy) : 0;
    const stretch = flight.there === 1 ? stretchTo(p, flight.ball, side) : null;
    input.button = stretch !== null && (stretch < 0.05 || flight.ball.vz < -1) ? 0 : plan.kind;
    return input;
  };
}

// Two matches, each on its own computer, joined by a slow line that carries JSON.
function duel(seed, delay, minutes) {
  const random = seeded(seed);
  const sides = [createMatch(0, seed % 2), createMatch(1)], bots = [bot(random), bot(random)];
  const line = [], stats = { points: 0, strokes: 0, why: {}, rejected: 0 };
  let now = 0;
  for (; now < minutes * 60 && sides.some((m) => m.state.phase !== 'over'); now += DT) {
    while (line[0]?.at <= now) {
      const { to, text } = line.shift();
      const packet = parsePacket(JSON.parse(text));
      if (!packet) { stats.rejected++; continue; }
      adopt(sides[to], packet.s);
    }
    for (const m of sides) {
      m.ping = delay * 2;
      const before = m.state.seq;
      tick(m, bots[m.me](m), random);
      if (m.state.seq !== before) {
        assert.equal(m.state.seq, before + 1);
        if (m.state.phase === 'rally') stats.strokes++;
        if (m.state.phase === 'point' || m.state.phase === 'over') { stats.points++; stats.why[m.state.why] = (stats.why[m.state.why] ?? 0) + 1; }
      }
      if (Math.round(now / DT) % 4 === 0) line.push({ at: now + delay, to: 1 - m.me, text: JSON.stringify({ t: 0, echo: 0, ...outgoing(m) }) });
      m.events = [];
    }
  }
  return { sides, stats, now };
}

test('two bots finish a match over a 120 ms ping and agree on every point', () => {
  const { sides: [a, b], stats } = duel(1, 0.06, 90);
  assert.equal(a.state.phase, 'over');
  assert.deepEqual(a.state, b.state);
  assert.equal(stats.rejected, 0);
  assert.equal(Math.max(...a.state.games), 4);
  assert.ok(stats.strokes / stats.points > 2.5, `rallies are too short: ${JSON.stringify(stats)}`);

  rematch(b); // only the host may
  assert.equal(b.state.phase, 'over');
  rematch(a);
  assert.deepEqual([a.state.phase, a.state.points, a.state.games], ['serve', [0, 0], [0, 0]]);
});

test('only the owner of the ball can change the match', () => {
  const m = createMatch(0);
  const forged = { ...m.state, seq: 99, points: [0, 10] };
  adopt(m, forged);
  assert.deepEqual(m.state.points, [0, 0]);
  m.state.owner = 1;
  adopt(m, forged);
  assert.deepEqual(m.state.points, [0, 10]);
});

test('parsePacket drops damaged packets and clamps players', () => {
  const good = () => JSON.parse(JSON.stringify({ t: 1, echo: 0, ...outgoing(createMatch(1)) }));
  assert.ok(parsePacket(good()));
  for (const bad of [undefined, null, 0, 'x', [], {}, { p: {}, s: {} }]) assert.equal(parsePacket(bad), null);
  const breakages = [
    (d) => { d.t = '1'; }, (d) => { d.p.x = null; }, (d) => { d.s.seq = NaN; }, (d) => { d.s.phase = 'constructor'; },
    (d) => { d.s.phase = 'rally'; }, (d) => { d.s.owner = 2; }, (d) => { d.s.points = [0]; }, (d) => { d.s.points = [0, '1']; },
    (d) => { d.s.games = [0, 9]; }, (d) => { d.s.why = '<b>'; }, (d) => { d.s.ball = { x: 1 }; }, (d) => { d.s.winner = -1; },
  ];
  for (const damage of breakages) {
    const d = good();
    damage(d);
    assert.equal(parsePacket(d), null, damage.toString());
  }
  const far = good();
  far.p.x = 900;
  assert.equal(parsePacket(far).p.x, BOX.x);
});
