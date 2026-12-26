import { playEvents, setMuted, unlock } from './audio.js';
import { cleanCode, host, join } from './link.js';
import { createRenderer } from './render.js';
import { DT, GAMES_TO_WIN, TABLE, TOSS_TIME, adopt, createMatch, outgoing, parsePacket, rematch, serverOf, tick } from './sim.js';
import { createTouch, isTouch } from './touch.js';

const PROTOCOL = {
  version: 2, // raise it whenever the packets or the physics change
  prefix: 'loop-and-chop-',
  parsePick: (d) => (typeof d?.pick === 'object' && d.pick !== null ? {} : null), // nothing to pick in this game
  parseInput: parsePacket,
  parseSnapshot: parsePacket,
};
const MAX_CATCH_UP = 0.25; // seconds of simulation per wake-up
const SEND_EVERY = 4; // ticks, so 30 packets per second

const $ = (id) => document.getElementById(id);
const canvas = $('game');
const menu = $('menu');
const renderer = createRenderer(canvas);

let match = createMatch(0); // before a game this is only the picture behind the lobby
let role = null; // null (not playing), 'host' or 'guest'
let link = null;
let events = []; // waiting for the renderer and the audio
let last = performance.now(), acc = 0, unsent = 0, sentSeq = 0;
let heard = null; // the newest packet: { t, at, p }
let shownState = null;

const held = new Set();
const SLIDE = { x: 0.014, y: 0.02 }; // metres of table for each px of thumb
const spot = { x: 0, y: 0.9 }; // where a thumb aims
const mouse = { x: innerWidth / 2, y: innerHeight * 0.4, button: 0, tapped: 0 };

function aim() {
  if (isTouch.matches) return { ...spot };
  const { x, y } = renderer.toTable(mouse.x, mouse.y);
  return { x: Math.max(-TABLE.halfW, Math.min(TABLE.halfW, x)), y: Math.max(0, Math.min(TABLE.halfL, y)) };
}

function takeInput() {
  const on = (...codes) => Number(codes.some((code) => held.has(code)));
  const button = mouse.button || mouse.tapped; // a click shorter than a frame still counts
  mouse.tapped = 0;
  return {
    mx: on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft') + stick.x,
    my: on('KeyS', 'ArrowDown') - on('KeyW', 'ArrowUp') + stick.y,
    button,
    aim: aim(),
  };
}

// The other player

function receive(packet) {
  const now = performance.now();
  if (packet.echo > 0) {
    const trip = Math.max(0, Math.min(1, (now - packet.echo) / 1000));
    match.ping += (trip - match.ping) * 0.1;
  }
  heard = { t: packet.t, at: now, p: packet.p };
  adopt(match, packet.s);
}

function moveOther() {
  if (!heard) return;
  const p = match.players[1 - match.me], { x, y, ...rest } = heard.p;
  const toss = rest.toss && Math.min(0.99, rest.toss + (performance.now() - heard.at) / 1000 / TOSS_TIME);
  Object.assign(p, rest, { toss, x: p.x + (x - p.x) * 0.15, y: p.y + (y - p.y) * 0.15 });
}

function sendState() {
  const now = performance.now();
  // echo is the other side's clock right now, without the time their packet waited here
  const packet = { t: now, echo: heard ? heard.t + now - heard.at : 0, ...outgoing(match) };
  if ((role === 'host' ? link.send : link.sendInput)(packet) === false) return; // backlog: the next packet has it all
  unsent = 0;
  sentSeq = match.state.seq;
}

// Runs from both the animation frame and the worker timer. The accumulator makes the extra calls harmless.
function advance() {
  const now = performance.now();
  const dt = Math.min((now - last) / 1000, MAX_CATCH_UP);
  last = now;
  if (!role) return;
  for (acc += dt; acc >= DT; acc -= DT) {
    tick(match, takeInput());
    moveOther();
    unsent++;
  }
  if (unsent >= SEND_EVERY || match.state.seq !== sentSeq) sendState();
  if (document.hidden) match.events = []; // no burst of old effects when the tab comes back
}

let lastFrame = performance.now();
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  const dt = Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;
  advance();
  events = match.events;
  match.events = [];
  renderer.draw(match, role && match.state.phase !== 'over' ? aim() : null, events, dt);
  if (!role) return;
  playEvents(events);
  if (shownState !== match.state) showState();
}

// Score and messages

const WON = {
  missed: 'They missed it', net: 'Into the net', out: 'Out', own: 'Bounced on their own side', fault: 'Faulty serve',
};
const LOST = { ...WON, missed: 'You missed it', own: 'Bounced on your own side' };

function describe({ phase, owner, winner, why, won, points, games }) {
  const me = match.me, won_ = winner === me;
  if (phase === 'over') return [won_ ? 'You win the match' : 'Your friend wins the match', `${games[me]} games to ${games[1 - me]}`];
  if (phase === 'serve') return owner === me ? ['Your serve', 'Hold a button to load spin, aim, release'] : ['', ''];
  if (phase === 'rally') return ['', ''];
  if (why === 'let') return ['Let', 'The serve touched the net. Play it again'];
  if (won) return [won_ ? 'You win the game' : 'Your friend wins the game', `${points[me]} to ${points[1 - me]}`];
  return [won_ ? 'Your point' : 'Their point', (won_ ? WON : LOST)[why]];
}

function showState() {
  const s = shownState = match.state, me = match.me;
  const server = serverOf(s);
  for (const [id, player] of [['own', me], ['other', 1 - me]]) {
    $(`${id}-points`).textContent = s.points[player];
    $(`${id}-games`).textContent = s.games[player];
    if (s.phase !== 'point') $(`${id}-serve`).hidden = player !== server;
  }
  const [title, detail] = describe(s);
  if ($('message-title').textContent !== title) $('message-title').textContent = title;
  $('message-detail').textContent = detail;
  $('message').hidden = !title;
  const over = s.phase === 'over';
  $('result').hidden = !over;
  canvas.style.cursor = over ? 'default' : ''; // no crosshair on the result screen
  $('rematch').hidden = role === 'guest';
  $('waiting').hidden = role === 'host';
}

// Screens

function showHome(message) {
  $('start').hidden = $('home').hidden = false;
  $('wait').hidden = $('hud').hidden = $('pad').hidden = true;
  $('status').textContent = message;
  $('host').focus();
}

function showWait(message) {
  $('home').hidden = $('room').hidden = true;
  $('wait').hidden = false;
  $('status').textContent = message;
  $('cancel').focus();
}

function play(newRole) {
  role = newRole;
  match = role === 'host' ? createMatch(0, crypto.getRandomValues(new Uint8Array(1))[0] % 2) : createMatch(1);
  heard = shownState = null;
  acc = unsent = sentSeq = mouse.button = mouse.tapped = 0;
  held.clear();
  renderer.reset();
  $('start').hidden = true;
  $('hud').hidden = $('pad').hidden = false;
  canvas.focus();
}

function leave(message = '') {
  role = null;
  link?.close();
  link = null;
  match = createMatch(0);
  renderer.reset();
  menu.close();
  showHome(message);
}

const partnerLeft = () => leave('Your friend left the game or lost the connection.');

function copyLink() {
  const field = $('invite');
  field.select();
  navigator.clipboard.writeText(field.value).then(
    () => { $('status').textContent = 'Invite link copied. Send it to your friend.'; },
    () => { $('status').textContent = 'Could not copy. The link is selected, press Ctrl+C.'; },
  );
}

function readInvite() {
  const code = cleanCode(new URLSearchParams(location.hash.slice(1)).get('room') ?? '');
  if (!code || role || link) return;
  showHome(`You are invited to room ${code}. Press Join to play.`);
  $('code').value = code;
  $('join').focus();
}

$('host').addEventListener('click', () => {
  showWait('Opening a room…');
  link = host(PROTOCOL, {
    onCode(code) {
      $('room-code').textContent = code;
      $('invite').value = `${location.href.split('#')[0]}#room=${code}`;
      $('room').hidden = false;
      $('status').textContent = 'Waiting for your friend. The match starts when they join.';
      $('copy').focus();
    },
    onJoin: () => play('host'),
    onPick() {},
    onInput: receive,
    onLeave: partnerLeft,
    onNotice: (message) => { $('status').textContent = message; },
    onError: leave,
  });
});

$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  showWait('Connecting to your friend…');
  link = join(PROTOCOL, $('code').value, {}, {
    onOpen: () => play('guest'),
    onSnapshot: receive,
    onLeave: partnerLeft,
    onError: leave,
  });
});

$('games-to-win').textContent = GAMES_TO_WIN * 2 - 1;
$('copy').addEventListener('click', copyLink);
$('cancel').addEventListener('click', () => leave());
$('rematch').addEventListener('click', () => { rematch(match); canvas.focus(); });
$('result-leave').addEventListener('click', () => leave());
$('resume').addEventListener('click', () => menu.close());
$('mute').addEventListener('change', (e) => setMuted(e.target.checked));
$('leave').addEventListener('click', () => leave());

// Keyboard and mouse

const GAME_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
const release = () => { held.clear(); mouse.button = 0; };

addEventListener('keydown', (e) => {
  unlock();
  if (!role) return;
  if (e.code === 'Escape') {
    e.preventDefault(); // otherwise the browser closes the dialog that this key just opened
    release();
    if (menu.open) menu.close();
    else menu.showModal();
  } else if (GAME_KEYS.includes(e.code) && !menu.open && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    held.add(e.code);
  }
});
addEventListener('keyup', (e) => held.delete(e.code));
addEventListener('blur', release);
addEventListener('mousemove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
for (const type of ['pointerdown', 'pointerup']) addEventListener(type, unlock); // a touch counts only when it ends
const BUTTONS = { 0: 1, 2: -1 }; // left loads topspin, right loads backspin
const press = (button) => { if (role && !mouse.button && button) mouse.button = mouse.tapped = button; };
const lift = (button) => { if (mouse.button === button) mouse.button = 0; };
canvas.addEventListener('mousedown', (e) => press(BUTTONS[e.button]));
addEventListener('mouseup', (e) => lift(BUTTONS[e.button]));
const stick = createTouch($('pad'), {
  onSlide(dx, dy) {
    spot.x = Math.max(-TABLE.halfW, Math.min(TABLE.halfW, spot.x + dx * SLIDE.x));
    spot.y = Math.max(0, Math.min(TABLE.halfL, spot.y - dy * SLIDE.y));
  },
  onButton: (name, down) => (down ? press : lift)(Number(name)),
});
$('pad-menu').addEventListener('click', () => menu.showModal());
addEventListener('contextmenu', (e) => { if (role) e.preventDefault(); });
addEventListener('hashchange', readInvite);
addEventListener('pagehide', () => link?.close());

// Browsers stop animation frames in a background tab, but not a worker's timer.
const timer = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 1000 / 60)'])));
timer.onmessage = advance;

readInvite();
frame();
