// Two browsers, one PeerJS data channel.
// Handshake: the host sends { version }, the guest sends { pick }, then snapshots and inputs flow.
// A protocol is { version, prefix, parsePick, parseInput, parseSnapshot }. A parser returns null for bad data.

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0, 1
const CODE_LENGTH = 6;
const CONNECT_TIMEOUT = 15000;
const PICK_TIMEOUT = 5000;
const SILENCE_TIMEOUT = 5000;
const RECONNECT_AFTER = 1000;
const MAX_BACKLOG = 64 * 1024; // bytes; a slow line gets fewer snapshots, not older ones

const NO_PEERJS = 'The online part did not load. Check your connection or ad blocker, then reload the page.';
const NO_SERVER = 'Could not reach the room server. Check your connection or ad blocker, then try again.';
const NO_BROWSER = 'This browser does not support online play.';
const NO_ROOM = 'There is no room with that code. Check the code, or ask your friend to host again.';
const BLOCKED = 'Found the server, but could not connect to your friend. One of your networks may block direct connections. Try another network, such as a phone hotspot.';
const FULL = 'That room already has two players.';
const OLD_VERSION = 'You and your friend have different versions of the game. Both of you, reload the page, then try again.';

export const cleanCode = (text) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

const newCode = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(CODE_LENGTH)), (n) => ALPHABET[n % ALPHABET.length]).join('');

// Shared by both sides: one timeout, one watchdog, and at most one final callback.
function createSession(onError) {
  const s = { peer: null, closed: false };
  let timer, watchdog;
  s.close = () => {
    s.closed = true;
    clearTimeout(timer);
    clearInterval(watchdog);
    s.peer?.destroy();
  };
  s.end = (callback) => {
    if (s.closed) return;
    s.close();
    callback();
  };
  s.fail = (message) => s.end(() => onError(message));
  s.startTimeout = (message) => { timer = setTimeout(() => s.fail(message), CONNECT_TIMEOUT); };
  s.stopTimeout = () => clearTimeout(timer);
  s.watch = (conn, parse, onData, onLeave) => {
    let seen = performance.now();
    conn.on('data', (data) => {
      const value = parse(data);
      if (!value || s.closed) return;
      seen = performance.now();
      onData(value);
    });
    conn.on('close', () => s.end(onLeave));
    watchdog = setInterval(() => {
      if (performance.now() - seen > SILENCE_TIMEOUT) s.end(onLeave);
    }, 1000);
  };
  return s;
}

// onNotice(message) reports a visitor who could not join; the room stays open.
export function host(protocol, { onCode, onJoin, onPick, onInput, onLeave, onNotice, onError }) {
  const s = createSession(onError);
  let guest = null;
  let retries = 5;
  let opened = false;

  function welcome(conn) {
    const outdated = conn.metadata?.version !== protocol.version;
    conn.send(guest ? { full: true } : { version: protocol.version });
    if (guest || outdated) {
      setTimeout(() => conn.close(), 1000); // leaves time for the message to arrive
      if (!guest) onNotice(OLD_VERSION);
      return;
    }
    guest = conn;
    let started = false;
    const timer = setTimeout(() => conn.close(), PICK_TIMEOUT);
    conn.on('close', () => { if (!started) guest = null; });
    conn.on('data', (data) => {
      const pick = protocol.parsePick(data);
      if (!pick || s.closed || !conn.open) return;
      if (started) return onPick(pick);
      started = true;
      clearTimeout(timer);
      s.watch(conn, protocol.parseInput, onInput, onLeave);
      onJoin(pick);
    });
  }

  function open() {
    const code = newCode();
    const peer = s.peer = new Peer(protocol.prefix + code);
    peer.on('open', () => {
      if (s.closed || guest) return;
      opened = true;
      s.stopTimeout();
      onCode(code);
    });
    peer.on('connection', (conn) => conn.on('open', () => {
      if (!s.closed) welcome(conn);
    }));
    // A phone cuts the line to the room server while its owner is in another app, sending the link.
    peer.on('disconnected', () => {
      if (!opened || guest || s.closed) return;
      onNotice('Lost the room server. Reconnecting…');
      setTimeout(() => { if (!guest && !s.closed) peer.reconnect(); }, RECONNECT_AFTER);
    });
    peer.on('error', ({ type }) => {
      if (opened) return; // one visitor failed to connect, or 'disconnected' handles it
      if (type === 'unavailable-id' && retries-- > 0) {
        peer.destroy();
        open();
      } else if (type === 'browser-incompatible') {
        s.fail(NO_BROWSER);
      } else s.fail(NO_SERVER);
    });
  }

  if (window.Peer) {
    s.startTimeout(NO_SERVER);
    open();
  } else s.fail(NO_PEERJS);

  return {
    close: s.close,
    // Returns false when nothing was sent, so the caller can keep the events for the next snapshot.
    send(snapshot) {
      if (s.closed || !guest?.open || guest.dataChannel.bufferedAmount > MAX_BACKLOG) return false;
      guest.send(snapshot);
      return true;
    },
  };
}

export function join(protocol, text, pick, { onOpen, onSnapshot, onLeave, onError }) {
  const s = createSession(onError);
  const code = cleanCode(text);
  let conn = null;

  if (code.length !== CODE_LENGTH) s.fail(`A room code has ${CODE_LENGTH} letters and digits.`);
  else if (!window.Peer) s.fail(NO_PEERJS);
  else {
    let reachedServer = false;
    const peer = s.peer = new Peer();
    s.startTimeout(BLOCKED);
    peer.on('open', () => {
      if (s.closed) return;
      reachedServer = true;
      conn = peer.connect(protocol.prefix + code, { reliable: true, serialization: 'json', metadata: { version: protocol.version } });
      conn.on('error', () => { if (!conn.open) s.fail(BLOCKED); });
      conn.on('open', () => { if (!s.closed) conn.send({ pick }); });
      conn.once('data', (data) => {
        if (data?.full === true) return s.fail(FULL);
        if (data?.version !== protocol.version) return s.fail(OLD_VERSION);
        if (s.closed) return;
        s.stopTimeout();
        s.watch(conn, protocol.parseSnapshot, onSnapshot, onLeave);
        onOpen();
      });
    });
    peer.on('error', ({ type }) => {
      if (conn?.open) return; // the direct link outlives the room server
      if (type === 'peer-unavailable') s.fail(NO_ROOM);
      else if (type === 'browser-incompatible') s.fail(NO_BROWSER);
      else s.fail(reachedServer ? BLOCKED : NO_SERVER);
    });
  }

  const send = (message) => { if (!s.closed && conn?.open) conn.send(message); };
  return { close: s.close, sendInput: send, sendPick: (newPick) => send({ pick: newPick }) };
}
