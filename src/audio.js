// Synthesized sounds. Silent until unlock() runs inside a user gesture.

const VOLUME = 0.3;
const MAX_SAME = 2; // identical sounds per call; more only adds loudness

let ctx = null;
let master = null;
let noiseBuffer = null;
let muted = false;

export function unlock() {
  const Ctor = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!Ctor) return;
  if (!ctx) {
    try {
      ctx = new Ctor();
    } catch {
      return; // no audio device: the game stays silent
    }
    master = ctx.createGain();
    master.gain.value = muted ? 0 : VOLUME;
    master.connect(ctx.createDynamicsCompressor()).connect(ctx.destination);
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  ctx.resume().catch(() => {});
}

export function setMuted(value) {
  muted = value;
  if (master) master.gain.value = muted ? 0 : VOLUME;
}

export function playEvents(events) {
  // While suspended, sounds would pile up and all play at once on resume.
  if (ctx?.state !== 'running' || muted) return;
  const played = {};
  for (const e of events) {
    played[e.type] = (played[e.type] ?? 0) + 1;
    if (played[e.type] <= MAX_SAME) SOUNDS[e.type]?.(e);
  }
}

const SOUNDS = {
  stroke(e) {
    const load = Math.min(1, Math.abs(e.spin) / 700);
    noise(0.03, 5200, 1200, 0.3);
    tone('triangle', 980 - 260 * load, 520, 0.06, 0.45);
    if (load > 0.4) noise(0.14, 2600, 7000, 0.12 * load, 0, 0.05); // rubber brushing the ball
  },
  table(e) { tone('sine', 1650, 1350, 0.045, Math.min(0.45, 0.1 + 0.1 * e.speed)); noise(0.012, 6000, 3000, 0.2); },
  net() { noise(0.14, 1100, 250, 0.4); },
  cord() { noise(0.05, 3200, 900, 0.35); tone('square', 420, 300, 0.03, 0.08); },
  floor(e) { tone('sine', 760, 560, 0.05, Math.min(0.2, 0.04 * e.speed) + 0.01); },
  score() { [587, 784].forEach((freq, i) => tone('triangle', freq, freq, 0.14, 0.22, 0.12 + i * 0.1)); },
};

// A long attack makes a sound that comes closer.
function envelope(start, duration, volume, attack) {
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  gain.connect(master);
  return gain;
}

function tone(type, from, to, duration, volume, delay = 0, attack = 0.006) {
  const start = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(from, start);
  osc.frequency.exponentialRampToValueAtTime(to, start + duration);
  osc.connect(envelope(start, duration, volume, attack));
  osc.start(start);
  osc.stop(start + duration);
}

function noise(duration, from, to, volume, delay = 0, attack = 0.006) {
  const start = ctx.currentTime + delay;
  const source = ctx.createBufferSource();
  source.buffer = noiseBuffer;
  source.loop = true; // the buffer is one second long
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(from, start);
  filter.frequency.exponentialRampToValueAtTime(to, start + duration);
  source.connect(filter).connect(envelope(start, duration, volume, attack));
  source.start(start, Math.random() * 0.25, duration);
}
