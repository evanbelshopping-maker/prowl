/* Prowl: real-world hide and seek.
 * No server of our own: every phone talks through public MQTT brokers, and every
 * message is end-to-end encrypted with a key derived from the hunt code. The code
 * travels only in the invite link's #fragment, which browsers never send to a server.
 */
{
'use strict';

/* ---------- config ---------- */
const qs = new URLSearchParams(location.search);
const BROKERS = (qs.get('broker') || 'wss://broker.emqx.io:8084/mqtt,wss://broker.hivemq.com:8884/mqtt').split(',');
const MIN = qs.has('fast') ? 6000 : 60000;          // ?fast makes a "minute" 6 s, for testing
// OpenStreetMap's own tiles: free, no API key. CSS turns them into a night map.
const TILES = qs.has('notiles') ? null : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const MODES = {
  pack: { name: 'Pack', desc: 'Caught runners switch sides. The pack keeps growing.', convert: true },
  elim: { name: 'Elimination', desc: 'Caught runners are out and watch the rest.', convert: false },
  fog:  { name: 'Fog', desc: 'Pings show a 150 m area, not an exact spot.', convert: true, fog: 150 },
  duel: { name: 'Two-way', desc: 'Hunters get pinged to runners too.', convert: true, twoWay: true },
  squads: { name: 'Squads', desc: 'Runners split into teams and only see their own squad. The squad with the most runners left wins.', convert: true, squads: true },
};
const SQUADS = ['Blue', 'Green', 'Purple', 'Pink'];
const OPTS = [
  { k: 'head', label: 'Head start', vals: [1, 2, 3, 5, 10], unit: 'min' },
  { k: 'ping', label: 'Ping every', vals: [1, 2, 3, 5, 10], unit: 'min' },
  { k: 'dur',  label: 'Hunt length', vals: [15, 20, 30, 45, 60, 90], unit: 'min' },
  { k: 'r0',   label: 'Starting zone (radius)', vals: [200, 400, 700, 1000, 1500, 2500], unit: 'm', shapes: ['circle'] },
  { k: 'r1',   label: 'Final zone (radius)', vals: [50, 100, 150, 250, 400, 600], unit: 'm', shapes: ['circle'] },
  { k: 'nsq',  label: 'Number of squads', vals: [2, 3, 4], unit: 'squads', only: 'squads' },
  { k: 'sq',   label: 'Square size (each side)', vals: [200, 400, 600, 1000, 1500, 2500], unit: 'm', shapes: ['square'] },
  { k: 'fin',  label: 'Final zone size', vals: [1, .75, .5, .33, .2], shapes: ['square', 'draw'], lab: x => x === 1 ? 'No shrink' : Math.round(x * 100) + '%' },
];
const SHAPES = [['circle', 'Circle'], ['square', 'Square'], ['draw', 'Draw your own']];
const DEFAULTS = { mode: 'pack', head: 3, ping: 3, dur: 30, r0: 700, r1: 150, nsq: 2, shape: 'circle', poly: null, sq: 600, fin: .5, center: null };

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => Date.now();
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const rid = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
const newCode = () => { const s = [...crypto.getRandomValues(new Uint8Array(8))].map(b => ALPHA[b % ALPHA.length]).join(''); return s.slice(0, 4) + '-' + s.slice(4); };
const normCode = s => { const c = String(s || '').toUpperCase().replace(/O/g, '0').split('').filter(ch => ALPHA.includes(ch)).join(''); return c.length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : null; };
const initials = n => (String(n || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2) || '?').toUpperCase();
const fmt = ms => { ms = Math.max(0, ms); const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const ago = ms => ms < 60000 ? Math.max(0, Math.round(ms / 1000)) + 's ago' : Math.round(ms / 60000) + 'm ago';
const dist = (a, b) => { const R = 6371000, t = Math.PI / 180, la1 = a[0] * t, la2 = b[0] * t, dl = (b[0] - a[0]) * t, dn = (b[1] - a[1]) * t; const h = Math.sin(dl / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const fuzz = (p, r) => { const d = r * Math.sqrt(Math.random()), th = Math.random() * 2 * Math.PI; return [p[0] + d * Math.cos(th) / 111320, p[1] + d * Math.sin(th) / (111320 * Math.cos(p[0] * Math.PI / 180))]; };
const mLabel = m => m >= 1000 ? (m / 1000).toFixed(m % 1000 ? 1 : 0) + ' km' : Math.round(m) + ' m';
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const enc = new TextEncoder(), dec = new TextDecoder();

/* ---------- state ---------- */
const S = {
  code: null, key: null, base: null, me: null, name: LS.get('prowl.name', ''),
  room: null, players: {}, caught: {}, seen: new Set(),
  loc: null, locErr: null, watch: null, lastPub: 0, lastPing: null, warned: null,
  clients: [], view: null, wake: null, mk: {}, mapFit: null, waitTimer: null, outBeep: 0,
};

/* ---------- crypto ---------- */
async function deriveRoom(code) {
  const raw = await crypto.subtle.importKey('raw', enc.encode(code.replace('-', '')), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode('prowl-hunt-v1'), iterations: 150000, hash: 'SHA-256' }, raw, 384));
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const base = 'prowlhunt/v1/' + [...bits.slice(32, 44)].map(b => b.toString(16).padStart(2, '0')).join('');
  return { key, base };
}
async function seal(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, S.key, enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return b64(out);
}
async function unseal(str) {
  const u = unb64(str);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, S.key, u.slice(12));
  return JSON.parse(dec.decode(pt));
}

/* ---------- network ---------- */
function connect() {
  disconnect();
  const base = S.base;
  S.clients = BROKERS.map(url => {
    const c = mqtt.connect(url, { clientId: 'prowl_' + rid(12), keepalive: 30, reconnectPeriod: 3000, connectTimeout: 10000, clean: true, protocolVersion: 4 });
    c.on('connect', () => { c.subscribe(base + '/#', { qos: 1 }); netState(); if (S.base === base && S.players[S.me]) pubMe({}); });
    c.on('message', (t, buf) => recv(base, t, buf));
    for (const e of ['close', 'offline', 'reconnect']) c.on(e, netState);
    c.on('error', () => {});
    return c;
  });
}
function disconnect() { S.clients.forEach(c => { try { c.end(true); } catch {} }); S.clients = []; }
function netState() {
  const ok = S.clients.some(c => c.connected);
  document.body.classList.toggle('offline', !ok);
  document.querySelectorAll('.net').forEach(e => { e.textContent = ok ? 'Connected' : 'Reconnecting…'; });
}
async function pub(sub, obj, retain) {
  if (!S.base) return;
  const base = S.base, p = await seal(obj);
  S.clients.forEach(c => { try { c.publish(base + '/' + sub, p, { qos: 1, retain }); } catch {} });
}
async function recv(base, topic, buf) {
  if (base !== S.base || !topic.startsWith(base + '/')) return;
  const sub = topic.slice(base.length + 1);
  let m; try { const s = dec.decode(buf); if (!s) return; m = await unseal(s); } catch { return; }
  if (base !== S.base) return;
  if (sub === 's') onState(m);
  else if (sub.startsWith('p/')) onPlayer(m);
  else if (sub === 'e') onEvent(m);
  render();
}

/* ---------- message handling ---------- */
function onState(m) {
  if (S.room && m.t <= S.room.t) return;
  const fresh = !S.room || S.room.round !== m.round;
  S.room = m;
  clearTimeout(S.waitTimer);
  if (fresh) { S.caught = {}; S.lastPing = null; S.warned = null; S.mapFit = null; }
  for (const [id, c] of Object.entries(m.caught || {})) addCatch(id, c.by, c.at, m.round);
  for (const p of Object.values(S.players)) mergeFromPlayer(p);
}
function onPlayer(m) {
  if (!m || !m.id) return;
  const old = S.players[m.id];
  if (m.id === S.me) { if (!old) S.players[S.me] = m; return; }  // this device is the source of truth for itself
  if (old && old.t >= m.t) return;
  S.players[m.id] = m;
  mergeFromPlayer(m);
}
function mergeFromPlayer(p) {
  if (!S.room) return;
  if (p.caught) addCatch(p.id, p.caught.by, p.caught.at, p.caught.round);
  for (const c of p.claims || []) addCatch(c.target, p.id, c.at, c.round);
}
function onEvent(m) {
  if (!m || !m.eid || S.seen.has(m.eid)) return;
  S.seen.add(m.eid);
  if (m.k === 'catch') addCatch(m.target, m.by, m.at, m.round);
}
function addCatch(target, by, at, round) {
  const r = S.room;
  if (!r || round !== r.round || S.caught[target]) return;
  if (r.roles && r.roles[target] && r.roles[target] !== 'r') return;
  S.caught[target] = { by, at };
  const recent = now() - at < 90000;
  if (target === S.me) {
    pubMe({ caught: { by, at, round } });
    if (recent) {
      pocket(false);
      const who = by && S.players[by] ? S.players[by].name : 'a hunter';
      beep(330, .5);
      modal({
        title: 'You got caught',
        body: `<p>${esc(who)} got you.${mode().convert ? ' You\u2019re a hunter now. Go find the others.' : ' You\u2019re out, but you can watch the rest of the hunt.'}</p>`,
        actions: [{ label: 'Got it', cls: 'btn primary' }],
      });
    }
  } else if (recent) {
    toast(`${nameOf(target)} was caught${by && by !== target ? ' by ' + nameOf(by) : ''}`, 'h');
    beep(520, .2);
  }
  if (isHost()) queueStatePub();
}
let stateQ = null;
function queueStatePub() { clearTimeout(stateQ); stateQ = setTimeout(() => pubState({ caught: { ...S.caught } }), 400); }

/* ---------- publishing ---------- */
function pubMe(patch) {
  if (!S.me) return;
  const prev = S.players[S.me] || {};
  const r = { ...prev, ...patch, id: S.me, name: S.name, loc: S.loc || prev.loc || null, t: now() };
  S.players[S.me] = r; S.lastPub = now();
  pub('p/' + S.me, r, true);
}
function pubState(patch) {
  const t = Math.max(now(), (S.room?.t || 0) + 1);
  S.room = { ...S.room, ...patch, t };
  pub('s', S.room, true);
  render();
}

/* ---------- derived game logic ---------- */
const isHost = () => !!S.room && S.room.host === S.me;
const mode = () => MODES[S.room?.settings?.mode] || MODES.pack;
const nameOf = id => S.players[id]?.name || 'Someone';
function T() {
  const r = S.room, s = r.settings, start = r.startAt || now();
  const hunt = start + s.head * MIN, every = s.ping * MIN, end = hunt + s.dur * MIN;
  return { start, hunt, every, end, steps: Math.max(1, Math.floor(s.dur / s.ping)) };
}
function pingIdx(n) { const t = T(); return n < t.hunt ? -1 : Math.floor((Math.min(n, t.end - 1) - t.hunt) / t.every); }
function radiusAt(n) {
  const s = S.room.settings, t = T();
  if (S.room.phase === 'lobby' || n < t.hunt) return s.r0;
  const k = Math.min(t.steps, pingIdx(n));
  return s.r0 - (s.r0 - Math.min(s.r1, s.r0)) * (k / t.steps);
}
function nextRadius(n) {
  const s = S.room.settings, t = T();
  const k = n < t.hunt ? 0 : Math.min(t.steps, pingIdx(n) + 1);
  return s.r0 - (s.r0 - Math.min(s.r1, s.r0)) * (k / t.steps);
}
/* Square and drawn zones shrink toward their middle, keeping their shape. */
function scaleAt(n) {
  const s = S.room.settings, t = T();
  if (S.room.phase === 'lobby' || n < t.hunt) return 1;
  return 1 - (1 - (s.fin ?? .5)) * (Math.min(t.steps, pingIdx(n)) / t.steps);
}
function nextScale(n) {
  const s = S.room.settings, t = T();
  if (S.room.phase === 'lobby') return s.fin ?? .5;
  const k = n < t.hunt ? 0 : Math.min(t.steps, pingIdx(n) + 1);
  return 1 - (1 - (s.fin ?? .5)) * (k / t.steps);
}
function centroid(pts) {
  let a = 0, x = 0, y = 0;
  for (let i = 0; i < pts.length; i++) {
    const [y1, x1] = pts[i], [y2, x2] = pts[(i + 1) % pts.length], f = x1 * y2 - x2 * y1;
    a += f; x += (x1 + x2) * f; y += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-14) return [pts.reduce((t, p) => t + p[0], 0) / pts.length, pts.reduce((t, p) => t + p[1], 0) / pts.length];
  return [y / (3 * a), x / (3 * a)];
}
function inPoly(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [yi, xi] = pts[i], [yj, xj] = pts[j];
    if ((yi > p[0]) !== (yj > p[0]) && p[1] < (xj - xi) * (p[0] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// rot: degrees clockwise from north, so the square can sit square to the (rotated) screen
function squarePts(c, side, rot = 0) {
  const h = side / 2, a = rot * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a), k = 111320, kc = k * Math.cos(c[0] * Math.PI / 180);
  return [[-h, h], [h, h], [h, -h], [-h, -h]].map(([x, y]) => {
    const xr = x * cs + y * sn, yr = -x * sn + y * cs;
    return [+(c[0] + yr / k).toFixed(6), +(c[1] + xr / kc).toFixed(6)];
  });
}
const isPoly = () => { const s = S.room?.settings; return !!s && !!s.shape && s.shape !== 'circle' && (s.poly?.length || 0) >= 3; };
function polyAt(f) { const pts = S.room.settings.poly, c = centroid(pts); return pts.map(p => [c[0] + (p[0] - c[0]) * f, c[1] + (p[1] - c[1]) * f]); }
function polySize(pts) {
  const la = pts.map(p => p[0]), ln = pts.map(p => p[1]), mid = (Math.max(...la) + Math.min(...la)) / 2;
  const h = (Math.max(...la) - Math.min(...la)) * 111320, w = (Math.max(...ln) - Math.min(...ln)) * 111320 * Math.cos(mid * Math.PI / 180);
  return `about ${mLabel(w)} \u00d7 ${mLabel(h)}`;
}
function roleOf(id) {
  const r = S.room; if (!r) return 'r';
  const b = r.roles?.[id];
  if (r.phase === 'lobby') return b || 'r';
  if (!b) return mode().convert ? 'h' : 'x';            // joined after the start
  if (b === 'r' && S.caught[id]) return mode().convert ? 'h' : 'x';
  return b;
}
const fresh = p => p && (p.id === S.me || now() - p.t < 90000);
/* Squads: in the lobby, the newest choice wins (a player's own pick or the host's);
   at the start the host freezes them into room.squad. */
const nsq = () => S.room?.settings?.nsq || 2;
function squadOf(id) {
  const r = S.room; if (!r || !mode().squads) return null;
  if (r.phase !== 'lobby' && r.squad) return r.squad[id] ?? null;
  const a = r.teams?.[id], b = S.players[id]?.team;
  const pick = a && b ? (a.at >= b.at ? a : b) : (a || b);
  if (pick) return pick.n % nsq();
  const rs = lobbyPlayers().filter(p => roleOf(p.id) === 'r');   // no pick yet: deal round-robin by join order
  const i = rs.findIndex(p => p.id === id);
  return (i < 0 ? 0 : i) % nsq();
}
const sqName = n => SQUADS[n] + ' squad';
const tcls = id => { const n = roleOf(id) === 'r' || (S.room?.roles?.[id] === 'r') ? squadOf(id) : null; return n == null ? '' : ' t' + n; };
function lobbyPlayers() {
  return Object.values(S.players).filter(p => !p.left && (p.id === S.me || now() - p.t < 120000))
    .sort((a, b) => (a.joined || 0) - (b.joined || 0));
}
function gamePlayers() {
  const ids = new Set(Object.keys(S.room?.roles || {}));
  for (const p of Object.values(S.players)) if (!p.left && fresh(p)) ids.add(p.id);
  return [...ids].map(id => S.players[id] || { id, name: 'Player' });
}
function initialRunners() { return Object.keys(S.room.roles || {}).filter(id => S.room.roles[id] === 'r'); }
function outcome() {
  const r = S.room;
  if (!r || r.phase === 'lobby') return null;
  if (r.phase === 'over') return { winner: r.winner, at: r.overAt };
  const runners = initialRunners(), left = runners.filter(id => !S.caught[id]);
  if (runners.length && !left.length) return { winner: 'h', at: Math.max(...runners.map(id => S.caught[id].at)) };
  if (now() >= T().end) return { winner: 'r', at: T().end };
  return null;
}
const center = () => isPoly() ? centroid(S.room.settings.poly) : (S.room?.settings?.center || (S.loc ? [S.loc.lat, S.loc.lng] : null));
const outside = pos => {
  if (isPoly()) return !inPoly(pos, polyAt(scaleAt(now())));
  const c = center(); return !!c && dist(pos, c) > radiusAt(now());
};

/* What can I see of player p right now? */
function seen(p) {
  const r = S.room, n = now();
  if (p.id === S.me) return S.loc ? { kind: 'me', pos: [S.loc.lat, S.loc.lng] } : null;
  const live = p.loc && fresh(p) ? [p.loc.lat, p.loc.lng] : null;
  const my = roleOf(S.me), their = roleOf(p.id);
  if (!r || r.phase === 'lobby' || outcome() || my === 'x') return live && { kind: 'live', pos: live };
  if (their === 'x') return null;
  if (my === their) return my === 'r' && mode().squads && squadOf(p.id) !== squadOf(S.me) ? null : live && { kind: 'live', pos: live };
  if (n < T().hunt) return null;
  if (my === 'h' && live && outside(live)) return { kind: 'live', pos: live, out: true };
  if ((my === 'h') || (my === 'r' && mode().twoWay)) {
    if (p.pr === r.round && p.pl) return { kind: 'ping', pos: p.pl, age: n - p.pt, fog: their === 'r' ? mode().fog || 0 : 0 };
  }
  return null;
}

/* ---------- location ---------- */
function startLocation() {
  if (S.watch != null) return;
  if (!('geolocation' in navigator)) { S.locErr = 'This browser can\u2019t share your location.'; return; }
  S.watch = navigator.geolocation.watchPosition(pos => {
    const c = pos.coords, prev = S.loc;
    S.loc = { lat: c.latitude, lng: c.longitude, acc: Math.round(c.accuracy), t: now() };
    S.locErr = null;
    const moved = !prev || dist([prev.lat, prev.lng], [S.loc.lat, S.loc.lng]) > 6;
    if ((moved && now() - S.lastPub > 2500) || now() - S.lastPub > 10000) pubMe({});
    else if (moved && !S.locT) S.locT = setTimeout(() => { S.locT = null; pubMe({}); }, Math.max(200, 2600 - (now() - S.lastPub)));   // send the move as soon as allowed
    if (S.mapFit == null && S.view === 'lobby' && !S.room?.settings?.center) { map.setView([S.loc.lat, S.loc.lng], 16); S.mapFit = 'me'; }
    render();
  }, err => {
    S.locErr = err.code === 1
      ? 'Location is blocked. On iPhone: Settings \u203a Privacy & Security \u203a Location Services \u203a Safari Websites \u203a While Using the App. Then reload this page.'
      : 'Waiting for a GPS fix\u2026 Step outside if you\u2019re indoors.';
    render();
  }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
}
function stopLocation() { if (S.watch != null) navigator.geolocation.clearWatch(S.watch); S.watch = null; }

/* ---------- sound, toast, modal, wake lock ---------- */
let actx = null;
addEventListener('pointerdown', () => { if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} } else if (actx.state === 'suspended') actx.resume(); }, { capture: true });
function beep(freq = 660, dur = .18) {
  try { navigator.vibrate?.(dur * 1000); } catch {}
  if (!actx) return;
  const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
  o.type = 'square'; o.frequency.value = freq; g.gain.setValueAtTime(.08, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur);
}
let toastT;
function toast(msg, cls = '') {
  const el = $('#toast'); el.textContent = msg; el.className = 'show ' + cls;
  clearTimeout(toastT); toastT = setTimeout(() => { el.className = cls; }, 3800);
}
function modal({ title, body = '', actions = [] }) {
  $('#m-title').textContent = title; $('#m-body').innerHTML = body;
  const act = $('#m-act'); act.innerHTML = '';
  for (const a of actions) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = a.label; b.className = a.cls || 'btn';
    b.onclick = () => { if (a.run?.() !== false) closeModal(); };
    act.append(b);
  }
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; }
async function keepAwake(on) {
  if (on && !S.wake && 'wakeLock' in navigator && document.visibilityState === 'visible') {
    try { S.wake = await navigator.wakeLock.request('screen'); S.wake.addEventListener('release', () => { S.wake = null; }); } catch {}
  } else if (!on && S.wake) { try { S.wake.release(); } catch {} S.wake = null; }
}

/* ---------- pocket mode ---------- */
// A black screen that keeps the app (and its GPS) running, ignores pocket taps, and wakes on a double-tap.
let pkTap = 0, pkMove = null;
function pocket(on) {
  if (!!S.pocket === on) return;
  S.pocket = on;
  $('#pocket').hidden = !on;
  clearInterval(pkMove);
  if (on) {
    keepAwake(true); render();
    // nudge the text now and then so nothing sits still on the screen
    pkMove = setInterval(() => { $('.pk-in').style.transform = `translate(${Math.round(Math.random() * 60 - 30)}px,${Math.round(Math.random() * 120 - 60)}px)`; }, 20000);
  }
}
for (const ev of ['click', 'touchstart', 'touchmove', 'contextmenu']) $('#pocket').addEventListener(ev, e => e.preventDefault(), { passive: false });
$('#pocket').addEventListener('pointerdown', e => {
  e.preventDefault();
  const n = now();
  if (n - pkTap < 450) { pkTap = 0; pocket(false); } else pkTap = n;
});

/* ---------- map ---------- */
const map = L.map('map', { zoomControl: false, attributionControl: true, zoomSnap: .25, zoomDelta: .5, wheelPxPerZoomLevel: 120, rotate: true, rotateControl: false, touchRotate: false, shiftKeyRotate: true, pitchDrag: false, touchPitch: false }).setView([40.7128, -74.006], 3);
// Use the map's own pinch-zoom instead of the rotate add-on's version (smoother on phones).
if (window.__LTouchZoom && map.touchGestures) {
  map.touchZoom.disable(); map.touchGestures.disable();
  map.addHandler('touchZoom', window.__LTouchZoom);
  if (L.Browser.touch) map.touchZoom.enable();
}
/* rotation: slider and buttons in the border editor, compass buttons to go back to north-up (two-finger twist is off: it lagged on phones) */
const bearing = () => { const b = ((map.getBearing?.() || 0) % 360 + 360) % 360; return b > 180 ? b - 360 : b; };
function syncCompass() {
  const b = bearing();
  document.querySelectorAll('.needle').forEach(n => { n.style.transform = `rotate(${b}deg)`; });
  document.querySelectorAll('.northbtn').forEach(n => n.classList.toggle('off', Math.abs(b) < .5));
  const r = $('#e-rot'); if (r && document.activeElement !== r) r.value = Math.round(b);
  if ($('#e-rotv')) $('#e-rotv').textContent = Math.round(b) + '\u00b0';
  if (S.view === 'edit' && S.editShape === 'square' && S.sqFollow && S.draft.length === 4) {   // square turns with the screen until you drag a corner
    S.draft = squarePts(centroid(S.draft), S.room.settings.sq || 600, -b);
    S.sqRot = -b; render();
  }
}
map.on('rotate', () => { map.options.touchZoom = Math.abs(bearing()) > .5 ? 'center' : true; syncCompass(); });
const north = () => map.setBearing ? (map.resetNorth ? map.resetNorth() : map.setBearing(0)) : null;
if (TILES) L.tileLayer(TILES, { maxZoom: 19, attribution: '\u00a9 <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
const zoneMask = L.polygon([], { stroke: false, fillColor: '#000', fillOpacity: .42, interactive: false }).addTo(map);
const zoneNow = L.circle([0, 0], { radius: 1, color: '#ffd400', weight: 3, fill: false, interactive: false });
const zoneNext = L.circle([0, 0], { radius: 1, color: '#ffd400', weight: 2, dashArray: '6 8', opacity: .7, fill: false, interactive: false });
const zonePolyNow = L.polygon([], { color: '#ffd400', weight: 3, fill: false, interactive: false });
const zonePolyNext = L.polygon([], { color: '#ffd400', weight: 2, dashArray: '6 8', opacity: .7, fill: false, interactive: false });
const fogs = {};
map.on('click', e => {
  const pt = [+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)];
  if (S.view === 'edit') { if (S.editShape === 'draw') { S.draft.push(pt); render(); } return; }
  if (S.view === 'lobby' && isHost()) { if (isPoly()) toast('Tap Edit border to change the zone'); else setSetting('center', pt); }
});

/* border editor: full-screen map, tap to drop corners, drag corners to move them */
const edLine = L.polygon([], { color: '#ffd400', weight: 3, dashArray: '6 6', fillColor: '#ffd400', fillOpacity: .08, interactive: false });
let edMk = [];
function openEditor(shape, pts, follow = false) {
  S.editing = true; S.editShape = shape; S.draft = (pts || []).map(p => [...p]); S.sqFollow = follow;
  render();
  setTimeout(() => {
    map.invalidateSize();
    if (S.draft.length >= 2) fitPts(S.draft, 140, 190, 18, 1.7);   // leave room to drag corners outward and to turn the map
    else { const c = S.loc ? [S.loc.lat, S.loc.lng] : center(); if (c) map.setView(c, Math.max(map.getZoom(), 16)); }
  }, 80);
}
function closeEditor() { S.editing = false; edLine.remove(); edMk.forEach(m => m.remove()); edMk = []; render(); }
function drawEdit() {
  const d = S.draft, draw = S.editShape === 'draw';
  edLine.setLatLngs(d).addTo(map);
  if (edMk.length !== d.length) {
    edMk.forEach(m => m.remove());
    edMk = d.map((p, i) => {
      const m = L.marker(p, { draggable: true, keyboard: false, icon: L.divIcon({ className: 'vtx', html: '<i></i>', iconSize: [30, 30], iconAnchor: [15, 15] }) }).addTo(map);
      m.on('drag', e => { S.sqFollow = false; const ll = e.target.getLatLng(); S.draft[i] = [+ll.lat.toFixed(6), +ll.lng.toFixed(6)]; edLine.setLatLngs(S.draft); });
      return m;
    });
  } else edMk.forEach((m, i) => m.setLatLng(d[i]));
  $('#e-title').textContent = draw ? 'Draw your border' : 'Adjust your square';
  $('#e-hint').textContent = draw
    ? (d.length < 3 ? `Tap the map to drop corners around your play area (${d.length} so far, need at least 3).` : `${d.length} corners. Tap to add more, or drag any corner to move it.`)
    : S.sqFollow ? 'Turn the map with the slider so the streets run straight up. The square turns with it. Then drag corners to fine-tune.'
    : 'Drag the corners to line the border up with streets, fences or paths.';
  $('#e-undo').hidden = !draw; $('#e-clear').hidden = !draw;
  $('#e-undo').disabled = !d.length; $('#e-clear').disabled = !d.length;
  $('#e-save').disabled = d.length < 3;
}
function circlePts(c, r) {
  const pts = [], k = 111320, cos = Math.cos(c[0] * Math.PI / 180);
  for (let i = 0; i < 72; i++) { const a = i / 72 * 2 * Math.PI; pts.push([c[0] + r * Math.cos(a) / k, c[1] + r * Math.sin(a) / (k * cos)]); }
  return pts;
}
function drawZone() {
  const r = S.room, c = r && center();
  if (!c || S.view === 'home' || S.view === 'wait' || S.view === 'edit') { zoneMask.setLatLngs([]); zoneNow.remove(); zoneNext.remove(); zonePolyNow.remove(); zonePolyNext.remove(); return; }
  const world = [[85, -180], [85, 180], [-85, 180], [-85, -180]], n = now();
  if (isPoly()) {
    zoneNow.remove(); zoneNext.remove();
    const f = scaleAt(n), nf = nextScale(n), cur = polyAt(f);
    zoneMask.setLatLngs([world, cur]);
    zonePolyNow.setLatLngs(cur).addTo(map);
    if (nf < f - .001 && !outcome()) zonePolyNext.setLatLngs(polyAt(nf)).addTo(map); else zonePolyNext.remove();
    return;
  }
  zonePolyNow.remove(); zonePolyNext.remove();
  const rad = radiusAt(n), nx = r.phase === 'lobby' ? Math.min(r.settings.r1, r.settings.r0) : nextRadius(n);
  zoneMask.setLatLngs([world, circlePts(c, rad)]);
  zoneNow.setLatLng(c).setRadius(rad).addTo(map);
  if (nx < rad - 1 && !outcome()) zoneNext.setLatLng(c).setRadius(nx).addTo(map); else zoneNext.remove();
}
function drawPlayers() {
  const show = S.view === 'lobby' || S.view === 'edit' || S.view === 'game' || S.view === 'over';
  const list = show ? (S.room?.phase === 'lobby' ? lobbyPlayers() : gamePlayers()) : [];
  const keep = new Set();
  for (const p of list) {
    const v = seen(p); if (!v) continue;
    keep.add(p.id);
    const role = roleOf(p.id);
    const cls = ['pin', role, v.kind === 'me' ? 'me' : '', v.kind === 'ping' ? 'ping' : '', v.out ? 'out' : ''].join(' ') + (role === 'r' ? tcls(p.id) : '');
    const label = v.kind === 'me' ? 'You' : v.kind === 'ping' ? `${p.name} \u00b7 ${ago(v.age)}` : v.out ? `${p.name} \u00b7 outside zone` : p.name;
    const html = `<div class="${cls}">${esc(initials(p.name))}<span class="plabel">${esc(label)}</span></div>`;
    let m = S.mk[p.id];
    if (!m) { m = S.mk[p.id] = L.marker(v.pos, { icon: L.divIcon({ className: 'pinw', html, iconSize: [34, 34], iconAnchor: [17, 17] }), zIndexOffset: v.kind === 'me' ? 1000 : 0, keyboard: false }).addTo(map); m._h = html; }
    else { m.setLatLng(v.pos); if (m._h !== html) { m.setIcon(L.divIcon({ className: 'pinw', html, iconSize: [34, 34], iconAnchor: [17, 17] })); m._h = html; } }
    if (v.fog) { (fogs[p.id] ||= L.circle(v.pos, { radius: v.fog, color: '#2fc4ff', weight: 2, dashArray: '4 6', fillOpacity: .12, interactive: false }).addTo(map)).setLatLng(v.pos).setRadius(v.fog); }
    else if (fogs[p.id]) { fogs[p.id].remove(); delete fogs[p.id]; }
  }
  for (const id of Object.keys(S.mk)) if (!keep.has(id)) { S.mk[id].remove(); delete S.mk[id]; }
  for (const id of Object.keys(fogs)) if (!keep.has(id)) { fogs[id].remove(); delete fogs[id]; }
}
/* Zoom to show these points in the visible part of the map, taking the map's turn into account. */
function fitPts(pts, padTop, padBottom, maxZoom = 18, room = 1) {
  if (!pts.length) return;
  const z = map.getZoom(), a = bearing() * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
  const P = pts.map(p => { const q = map.project(p, z); return [q.x * cs - q.y * sn, q.x * sn + q.y * cs]; });
  const xs = P.map(p => p[0]), ys = P.map(p => p[1]);
  const w = Math.max(1, Math.max(...xs) - Math.min(...xs)) * room, h = Math.max(1, Math.max(...ys) - Math.min(...ys)) * room;
  const size = map.getSize(), aw = Math.max(80, size.x - 40), ah = Math.max(80, size.y - padTop - padBottom - 20);
  const nz = Math.max(2, Math.min(maxZoom, Math.floor((z + Math.log2(Math.min(aw / w, ah / h))) * 4) / 4));
  const mx = (Math.max(...xs) + Math.min(...xs)) / 2, my = (Math.max(...ys) + Math.min(...ys)) / 2;
  const mid = map.unproject(L.point(mx * cs + my * sn, -mx * sn + my * cs), z);
  map.setView(mid, nz, { animate: false });
  map.panBy([0, (padBottom - padTop) / 2], { animate: false });   // centre it between the top bar and the bottom panel
}
function fitZone() {
  const c = center(); if (!c || !S.room) return;
  const h = map.getSize().y;
  const bottom = S.view === 'game' ? 200 : (S.view === 'lobby' || S.view === 'over') ? Math.round(h * .66) + 10 : 40;
  const top = S.view === 'game' ? 90 : 20;
  fitPts(isPoly() ? polyAt(scaleAt(now())) : circlePts(c, radiusAt(now())), top, bottom);
}

/* ---------- rendering ---------- */
let rq = false;
function render() { if (!rq) { rq = true; requestAnimationFrame(() => { rq = false; draw(); }); } }
function pickView() {
  if (!S.code) return 'home';
  if (!S.room) return 'wait';
  if (S.room.phase === 'lobby') return S.editing && isHost() ? 'edit' : 'lobby';
  return outcome() ? 'over' : 'game';
}
function draw() {
  const v = pickView();
  if (v !== S.view) {
    S.view = v;
    for (const id of ['home', 'wait', 'lobby', 'edit', 'game', 'over']) $('#' + id).hidden = id !== v;
    $('#l-north').hidden = v !== 'lobby';
    if (v !== 'edit' && edMk.length) { edLine.remove(); edMk.forEach(m => m.remove()); edMk = []; S.editing = false; }
    if (v !== 'edit') setTimeout(() => { map.invalidateSize(); if (v === 'game' || v === 'over' || (v === 'lobby' && center())) fitZone(); }, 60);
    keepAwake(v === 'game');
  }
  if (S.pocket && v !== 'game') pocket(false);
  if (v === 'home') drawHome();
  if (v === 'lobby') drawLobby();
  if (v === 'edit') drawEdit();
  if (v === 'game') drawGame();
  if (v === 'over') drawOver();
  drawZone(); drawPlayers(); syncCompass();
}
function drawHome() {
  const inst = $('#h-install');
  inst.hidden = !!(navigator.standalone || matchMedia('(display-mode: standalone)').matches);
}
function playerRow(p, extra) {
  const role = roleOf(p.id);
  const tags = (p.id === S.me ? '<span class="tag">you</span>' : '') + (S.room?.host === p.id ? '<span class="tag">host</span>' : '');
  return `<li><div class="av ${role}${role === 'r' ? tcls(p.id) : ''}">${esc(initials(p.name))}</div><div class="pinfo"><b>${esc(p.name)}${tags}</b>${extra}</div></li>`;
}
function drawLobby() {
  const r = S.room, host = isHost(), ps = lobbyPlayers();
  $('#l-code').textContent = S.code;
  $('#l-count').textContent = ps.length;
  $('#l-locwarn').hidden = !S.locErr; $('#l-locwarn').textContent = S.locErr || '';
  const hostRec = S.players[r.host];
  $('#l-takeover').hidden = host || (hostRec && now() - hostRec.t < 75000 && !hostRec.left);
  $('#l-players').innerHTML = ps.map(p => {
    const role = roleOf(p.id);
    const status = p.loc ? `<span>Location on${p.loc.acc ? ' \u00b7 \u00b1' + p.loc.acc + ' m' : ''}</span>` : '<span class="bad">No location yet</span>';
    let chip = `<button class="chip ${role}" data-role="${esc(p.id)}" ${host ? '' : 'disabled'} aria-label="Role for ${esc(p.name)}">${role === 'h' ? 'Hunter' : 'Runner'}</button>`;
    if (role === 'r' && mode().squads) {
      const n = squadOf(p.id);
      chip = `<button class="chip sq t${n}" data-team="${esc(p.id)}" ${host || p.id === S.me ? '' : 'disabled'} aria-label="Squad for ${esc(p.name)}">${SQUADS[n]}</button>` + chip;
    }
    return playerRow(p, status).replace('</li>', `<div class="chips">${chip}</div></li>`);
  }).join('');
  $('#l-hosttools').hidden = !host;
  $('#l-even').hidden = !mode().squads;
  $('#l-sqtip').hidden = !mode().squads;
  const s = r.settings;
  const dis = host ? '' : 'disabled';
  const modeHtml = `<div class="setting"><small>Game mode</small><div class="modes">${Object.entries(MODES).map(([k, m]) =>
    `<button class="mode ${s.mode === k ? 'on' : ''}" data-set="mode" data-val="${k}" ${dis}><b>${m.name}</b><span>${m.desc}</span></button>`).join('')}</div></div>`;
  const shape = s.shape || 'circle';
  const shapeHtml = `<div class="setting"><small>Zone shape</small><div class="opts">${SHAPES.map(([k, l]) =>
    `<button class="opt ${shape === k ? 'on' : ''}" data-set="shape" data-val="${k}" ${dis}>${l}</button>`).join('')}</div></div>`;
  const optHtml = shapeHtml + OPTS.filter(o => (!o.only || o.only === s.mode) && (!o.shapes || o.shapes.includes(shape))).map(o => `<div class="setting"><small>${o.label}</small><div class="opts">${o.vals.map(x =>
    `<button class="opt ${(s[o.k] ?? DEFAULTS[o.k]) === x ? 'on' : ''}" data-set="${o.k}" data-val="${x}" ${dis}>${o.lab ? o.lab(x) : o.unit === 'm' ? mLabel(x) : x + ' ' + o.unit}</button>`).join('')}</div></div>`).join('');
  const html = modeHtml + optHtml;
  if ($('#l-settings')._h !== html) { $('#l-settings').innerHTML = html; $('#l-settings')._h = html; }
  const poly = shape !== 'circle';
  $('#l-zlabel').textContent = poly ? 'Zone border' : 'Zone center';
  $('#l-center').textContent = poly
    ? (isPoly() ? `${s.poly.length} corners, ${polySize(s.poly)}` : (host ? 'Not drawn yet. Tap Draw border.' : 'The host is drawing it'))
    : s.center ? (host ? 'Set. Tap the map to move it.' : 'Set by the host') : (host ? 'Your location at start, or tap the map' : 'The host\u2019s location at start');
  $('#l-centerme').hidden = !host || poly;
  $('#l-editzone').hidden = !host || !poly;
  $('#l-editzone').textContent = isPoly() ? 'Edit border' : 'Draw border';
  $('#l-start').hidden = !host; $('#l-wait').hidden = host;
  if (shape === 'circle' && s.r1 >= s.r0) { $('#l-err').hidden = false; $('#l-err').textContent = 'The final zone is as big as the starting zone, so it won\u2019t shrink.'; }
  else if ($('#l-err').dataset.sticky !== '1') $('#l-err').hidden = true;
}
function drawGame() {
  const r = S.room, n = now(), t = T(), my = roleOf(S.me), M = mode();
  const roleEl = $('#g-role');
  const mySq = my === 'r' ? squadOf(S.me) : null;
  roleEl.className = 'role ' + my + (mySq != null ? ' t' + mySq : '');
  roleEl.innerHTML = `<small>${mySq != null ? esc(sqName(mySq)) : 'You are'}</small>${my === 'h' ? 'Hunter' : my === 'r' ? 'Runner' : 'Out'}`;
  const pre = n < t.hunt;
  $('#g-phase').textContent = pre ? (my === 'h' ? 'Released in' : 'Head start') : 'Hunt ends in';
  $('#g-time').textContent = fmt((pre ? t.hunt : t.end) - n);
  const nextP = pre ? t.hunt : t.hunt + (pingIdx(n) + 1) * t.every;
  const pingEl = $('#g-ping');
  pingEl.textContent = nextP < t.end ? fmt(nextP - n) : '\u2014';
  pingEl.classList.toggle('hot', nextP - n <= 30000 && nextP < t.end);
  if (S.pocket) $('#pk-ping').textContent = nextP < t.end ? (pre ? 'Hunt starts in ' : 'Next ping in ') + fmt(nextP - n) : 'Hunt ends in ' + fmt(t.end - n);

  const runners = initialRunners();
  const left = runners.filter(id => !S.caught[id]).length;
  const hunters = gamePlayers().filter(p => roleOf(p.id) === 'h').length;
  $('#g-runners').textContent = left; $('#g-hunters').textContent = hunters;
  const sqEl = $('#g-squads');
  sqEl.hidden = !M.squads;
  if (M.squads) sqEl.innerHTML = squadStandings().map(q => `<span class="sqp t${q.n}">${SQUADS[q.n]} ${q.left}</span>`).join('');
  $('#g-zoneinfo').textContent = isPoly()
    ? 'Zone ' + Math.round(scaleAt(n) * 100) + '%' + (nextScale(n) < scaleAt(n) - .001 ? ' \u2192 ' + Math.round(nextScale(n) * 100) + '%' : '')
    : 'Zone ' + mLabel(radiusAt(n)) + (nextRadius(n) < radiusAt(n) - 1 ? ' \u2192 ' + mLabel(nextRadius(n)) : '');

  // alerts
  let alert = null, cls = '';
  if (S.locErr) { alert = S.locErr; cls = 'info'; }
  else if (S.loc && my !== 'x' && outside([S.loc.lat, S.loc.lng])) {
    alert = my === 'r' ? 'You\u2019re outside the zone. Hunters can see you live. Get back in!' : 'You\u2019re outside the zone. Head back in.';
    if (n - S.outBeep > 12000) { S.outBeep = n; beep(220, .35); }
  } else if (pre) {
    alert = my === 'h' ? 'Stay where you are and let the runners get away.' : my === 'r' ? 'Run! Get away from the hunters and find a hiding spot.' : null; cls = 'info';
  }
  const al = $('#g-alert'); al.hidden = !alert; al.textContent = alert || ''; al.className = 'alert ' + cls;

  const btn = $('#g-catch');
  btn.hidden = my === 'x';
  btn.className = 'btn big ' + (my === 'h' ? 'hunt' : 'run');
  btn.textContent = my === 'h' ? 'I caught someone' : 'I got caught';

  $('#g-end').hidden = !isHost();
  const list = gamePlayers().sort((a, b) => roleOf(a.id).localeCompare(roleOf(b.id)) || (squadOf(a.id) ?? 9) - (squadOf(b.id) ?? 9));
  const html = list.map(p => {
    const role = roleOf(p.id), c = S.caught[p.id];
    let st;
    if (c) st = `Caught by ${esc(nameOf(c.by))} at ${fmt(c.at - t.hunt)}`;
    else if (role === 'r') st = (M.squads ? esc(sqName(squadOf(p.id))) + ' \u00b7 ' : '') + (p.pr === r.round && p.pt ? `Last ping ${ago(n - p.pt)}` : 'Not pinged yet');
    else st = `${((S.players[p.id]?.claims) || []).filter(x => x.round === r.round).length} catches`;
    if (!fresh(p)) st += ' \u00b7 <span class="bad">offline</span>';
    return playerRow(p, `<span>${st}</span>`);
  }).join('');
  if ($('#g-players')._h !== html) { $('#g-players').innerHTML = html; $('#g-players')._h = html; }
}
function squadStandings() {
  const out = [];
  for (let n = 0; n < nsq(); n++) {
    const ids = initialRunners().filter(id => squadOf(id) === n);
    if (!ids.length) continue;
    const left = ids.filter(id => !S.caught[id]).length;
    const last = Math.max(0, ...ids.map(id => S.caught[id]?.at || 0));   // tie-break: who held on longest
    out.push({ n, ids, left, last });
  }
  return out.sort((a, b) => b.left - a.left || b.last - a.last);
}
function drawOver() {
  const r = S.room, o = outcome(), t = T();
  const runners = initialRunners(), safe = runners.filter(id => !S.caught[id]);
  $('#o-title').textContent = o.winner === 'h' ? 'The hunters win' : o.winner === 'r' ? 'The runners win' : 'Hunt ended';
  $('#o-sub').textContent = o.winner === 'h' ? `Every runner was caught, ${fmt(o.at - t.hunt)} into the hunt.`
    : o.winner === 'r' ? `${safe.length} runner${safe.length === 1 ? '' : 's'} made it to the end.` : 'The host ended the hunt early.';
  if (mode().squads && o.winner !== 'none') {
    const st = squadStandings(), top = st[0];
    if (top) {
      const tied = st.filter(q => q.left === top.left && q.left > 0);
      if (o.winner === 'r') {
        $('#o-title').textContent = tied.length > 1 ? 'Tie: ' + tied.map(q => SQUADS[q.n]).join(' and ') : sqName(top.n) + ' wins';
        $('#o-sub').textContent = `${top.left} runner${top.left === 1 ? '' : 's'} left standing${tied.length > 1 ? ' on each squad' : ''}. ` + st.map(q => `${SQUADS[q.n]}: ${q.left} of ${q.ids.length}`).join(' \u00b7 ');
      } else $('#o-sub').textContent += ` ${sqName(top.n)} held out the longest.`;
    }
  }
  const byCatches = {};
  for (const [id, c] of Object.entries(S.caught)) if (c.by && c.by !== id) byCatches[c.by] = (byCatches[c.by] || 0) + 1;
  const rows = runners.map(id => {
    const p = S.players[id] || { id, name: 'Player' }, c = S.caught[id];
    const sq = mode().squads ? sqName(squadOf(id)) + ' \u00b7 ' : '';
    return { p, sort: c ? c.at : 9e15, st: c ? `${sq}Runner \u00b7 lasted ${fmt(c.at - t.hunt)}${c.by && c.by !== id ? ', caught by ' + esc(nameOf(c.by)) : ''}` : `${sq}Runner \u00b7 never caught` };
  }).sort((a, b) => b.sort - a.sort);
  const hs = Object.keys(r.roles || {}).filter(id => r.roles[id] === 'h').map(id => ({ p: S.players[id] || { id, name: 'Player' }, st: `Hunter \u00b7 ${byCatches[id] || 0} catch${byCatches[id] === 1 ? '' : 'es'}` }));
  const html = [...rows, ...hs].map(x => `<li><div class="av ${r.roles[x.p.id]}${r.roles[x.p.id] === 'r' ? tcls(x.p.id) : ''}">${esc(initials(x.p.name))}</div><div class="pinfo"><b>${esc(x.p.name)}</b><span>${x.st}</span></div></li>`).join('');
  if ($('#o-list')._h !== html) { $('#o-list').innerHTML = html; $('#o-list')._h = html; }
  const hostRec = S.players[r.host];
  $('#o-again').hidden = !isHost(); $('#o-wait').hidden = isHost();
  $('#o-takeover').hidden = isHost() || (hostRec && fresh(hostRec) && !hostRec.left);
}

/* ---------- game clock ---------- */
function tick() {
  if (!S.code) return;
  const n = now();
  if (n - S.lastPub > 10000) pubMe({});
  const r = S.room;
  if (r && r.phase === 'live') {
    const t = T(), o = outcome();
    if (o) { if (isHost() && r.phase !== 'over') pubState({ phase: 'over', winner: o.winner, overAt: o.at }); }
    else if (n >= t.hunt) {
      const k = pingIdx(n), key = r.round + ':' + k;
      if (S.lastPing !== key) { const first = S.lastPing == null; S.lastPing = key; doPing(k, first); }
      const next = t.hunt + (k + 1) * t.every, wkey = r.round + ':' + (k + 1);
      if (next < t.end && next - n <= 30000 && next - n > 25000 && S.warned !== wkey && roleOf(S.me) === 'r') { S.warned = wkey; toast('Ping in 30 seconds'); beep(880, .1); }
    }
  }
  render();
}
function doPing(k, first) {
  const role = roleOf(S.me), M = mode();
  if (S.loc && role !== 'x') {
    let pl = [S.loc.lat, S.loc.lng];
    if (M.fog && role === 'r') pl = fuzz(pl, M.fog * 0.85);
    pubMe({ pk: k, pr: S.room.round, pl, pt: now() });
  }
  if (first && now() - (T().hunt + k * T().every) > 15000) return;   // reopened the app mid-interval: no fanfare
  if (k === 0) { toast(role === 'h' ? 'Go! The hunt is on.' : 'The hunters are out. First ping!', 'h'); beep(440, .4); return; }
  toast(role === 'r' ? 'Ping! The hunters just saw where you are.' : role === 'h' ? (M.twoWay ? 'Ping! Runners updated, and they can see you.' : 'Ping! Runner locations updated.') : 'Ping!');
  beep(role === 'r' ? 880 : 660, .25);
}

/* ---------- actions ---------- */
async function enter(code, create) {
  S.code = code; LS.set('prowl.last', code);
  let me = LS.get('prowl.id.' + code); if (!me) { me = rid(10); LS.set('prowl.id.' + code, me); }
  S.me = me; S.room = null; S.players = {}; S.caught = {}; S.seen = new Set(); S.lastPing = null; S.mapFit = null;
  history.replaceState(null, '', location.pathname + location.search + '#join=' + code);
  render();
  const { key, base } = await deriveRoom(code);
  if (S.code !== code) return;
  S.key = key; S.base = base;
  startLocation();
  connect();
  pubMe({ joined: LS.get('prowl.joined.' + code, now()), left: false });
  LS.set('prowl.joined.' + code, S.players[S.me].joined);
  if (create) {
    S.room = { v: 1, host: me, phase: 'lobby', round: rid(6), settings: { ...DEFAULTS }, roles: { [me]: 'h' }, caught: {}, t: now() };
    pub('s', S.room, true);
  } else {
    $('#w-msg').textContent = 'Finding your hunt\u2026';
    S.waitTimer = setTimeout(() => { if (!S.room && S.code === code) { $('#w-msg').textContent = 'Still looking. Check the code is right, and that the host has Prowl open.'; } }, 9000);
  }
  render();
}
function leave() {
  if (S.me && S.base) pubMe({ left: true });
  const cl = S.clients; S.clients = [];
  setTimeout(() => cl.forEach(c => { try { c.end(); } catch {} }), 800);
  stopLocation(); keepAwake(false); clearTimeout(S.waitTimer);
  LS.del('prowl.last');
  Object.assign(S, { code: null, key: null, base: null, me: null, room: null, players: {}, caught: {} });
  history.replaceState(null, '', location.pathname + location.search);
  closeModal(); render();
}
function setSetting(k, v) {
  if (!isHost()) return;
  const cur = S.room.settings;
  if (k === 'shape') {
    if (v === 'draw') return openEditor('draw', cur.shape === 'draw' ? cur.poly : []);
    if (v === 'square') {
      const c = isPoly() ? centroid(cur.poly) : cur.center || (S.loc ? [S.loc.lat, S.loc.lng] : null);
      if (!c) return toast('Waiting for your location to place the square');
      const rot = -bearing(), poly = squarePts(c, cur.sq || 600, rot);
      pubState({ settings: { ...cur, shape: 'square', poly, sqRot: rot } });
      return openEditor('square', poly, true);
    }
  }
  if (k === 'sq' && cur.shape === 'square') {
    const c = isPoly() ? centroid(cur.poly) : cur.center || (S.loc ? [S.loc.lat, S.loc.lng] : null);
    if (c) { pubState({ settings: { ...cur, sq: v, poly: squarePts(c, v, cur.sqRot || 0) } }); setTimeout(fitZone, 50); return; }
  }
  const s = { ...cur, [k]: v };
  if (k === 'r0' && s.r1 >= v) s.r1 = OPTS[4].vals.filter(x => x < v).pop() || s.r1;
  pubState({ settings: s });
  if (k === 'center' || k === 'shape') setTimeout(fitZone, 50);
}
function saveBorder() {
  if (S.draft.length < 3) return toast('A border needs at least 3 corners');
  const poly = S.draft.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]);
  pubState({ settings: { ...S.room.settings, shape: S.editShape, poly, ...(S.editShape === 'square' && S.sqRot != null ? { sqRot: S.sqRot } : {}) } });
  closeEditor();
  setTimeout(fitZone, 120);
}
function setRole(id) {
  if (!isHost()) return;
  const roles = { ...S.room.roles }; roles[id] = roleOf(id) === 'h' ? 'r' : 'h';
  pubState({ roles });
}
function startHunt() {
  const err = $('#l-err'); err.dataset.sticky = '1';
  const fail = m => { err.hidden = false; err.textContent = m; setTimeout(() => { err.dataset.sticky = ''; }, 5000); };
  const ps = lobbyPlayers().filter(p => p.id === S.me || now() - p.t < 60000);
  const roles = {}; for (const p of ps) roles[p.id] = roleOf(p.id);
  const hs = ps.filter(p => roles[p.id] === 'h').length, rs = ps.length - hs;
  if (ps.length < 2) return fail('You need at least 2 players. Send your crew the invite link.');
  if (!hs) return fail('Pick at least one hunter: tap a player\u2019s role to switch it.');
  if (!rs) return fail('Somebody has to run. Tap a hunter to make them a runner.');
  let squad = null;
  if (mode().squads) {
    squad = {}; for (const p of ps) if (roles[p.id] === 'r') squad[p.id] = squadOf(p.id);
    if (new Set(Object.values(squad)).size < 2) return fail('Squads needs runners on at least 2 squads. Tap a runner\u2019s squad to switch it, or tap Even squads.');
  }
  const shp = S.room.settings.shape || 'circle';
  if (shp !== 'circle' && !isPoly()) return fail('Draw your border first. It needs at least 3 corners.');
  const c = shp !== 'circle' ? centroid(S.room.settings.poly).map(x => +x.toFixed(6)) : S.room.settings.center || (S.loc ? [+S.loc.lat.toFixed(6), +S.loc.lng.toFixed(6)] : null);
  if (!c) return fail('Prowl needs your location (or tap the map) to place the zone.');
  err.hidden = true; err.dataset.sticky = '';
  pubState({ phase: 'live', roles, squad, caught: {}, startAt: now(), settings: { ...S.room.settings, center: c } });
}
function catchFlow() {
  const my = roleOf(S.me), r = S.room;
  if (my === 'h') {
    const targets = initialRunners().filter(id => !S.caught[id]);
    if (!targets.length) return toast('No runners left to catch');
    modal({
      title: 'Who did you catch?',
      body: `<p>Only mark a catch once you\u2019ve actually tagged them.</p><div class="pick">${targets.map(id => `<label><input type="radio" name="pk" value="${esc(id)}"><span class="av r${tcls(id)}">${esc(initials(nameOf(id)))}</span>${esc(nameOf(id))}${mode().squads ? ' <small>' + esc(SQUADS[squadOf(id)]) + '</small>' : ''}</label>`).join('')}</div>`,
      actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'Confirm catch', cls: 'btn hunt', run: () => {
        const sel = document.querySelector('input[name=pk]:checked'); if (!sel) { toast('Pick a runner first'); return false; }
        reportCatch(sel.value, S.me);
      } }],
    });
  } else if (my === 'r') {
    const hs = gamePlayers().filter(p => roleOf(p.id) === 'h');
    modal({
      title: 'Got tagged?',
      body: `<p>${mode().convert ? 'You\u2019ll switch sides and become a hunter.' : 'You\u2019ll be out for the rest of this hunt.'} Who got you?</p><div class="pick">${hs.map(p => `<label><input type="radio" name="pk" value="${esc(p.id)}"><span class="av h">${esc(initials(p.name))}</span>${esc(p.name)}</label>`).join('')}<label><input type="radio" name="pk" value=""><span class="av x">?</span>Not sure</label></div>`,
      actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'I\u2019m caught', cls: 'btn hunt', run: () => {
        const sel = document.querySelector('input[name=pk]:checked'); if (!sel) { toast('Pick who caught you'); return false; }
        reportCatch(S.me, sel.value || null);
      } }],
    });
  }
}
function reportCatch(target, by) {
  const r = S.room, ev = { k: 'catch', eid: rid(10), target, by, at: now(), round: r.round };
  if (by === S.me) { const claims = [...(S.players[S.me]?.claims || []).filter(c => c.round === r.round), { target, at: ev.at, round: r.round }]; pubMe({ claims }); }
  pub('e', ev, false);
  onEvent(ev);
  render();
}
async function share() {
  const url = location.origin + location.pathname + '#join=' + S.code;
  const text = `Join my hunt on Prowl. Code ${S.code}`;
  if (navigator.share) { try { await navigator.share({ title: 'Join my Prowl hunt', text, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  copyLink();
}
async function copyLink() {
  const url = location.origin + location.pathname + '#join=' + S.code;
  try { await navigator.clipboard.writeText(url); toast('Invite link copied'); }
  catch { modal({ title: 'Invite link', body: `<p>Copy this and send it to your crew:</p><input readonly value="${esc(url)}" onfocus="this.select()">`, actions: [{ label: 'Done', cls: 'btn primary' }] }); }
}
function takeOver() { pubState({ host: S.me }); toast('You\u2019re the host now'); }

/* ---------- wiring ---------- */
$('#h-name').value = S.name;
$('#h-name').addEventListener('input', e => { S.name = e.target.value.trim().slice(0, 18); LS.set('prowl.name', S.name); });
function needName() {
  if (S.name) return false;
  const e = $('#h-err'); e.hidden = false; e.textContent = 'Add your name first so your crew knows who you are.'; $('#h-name').focus(); return true;
}
$('#h-create').addEventListener('click', () => { if (!needName()) enter(newCode(), true); });
$('#f-home').addEventListener('submit', e => {
  e.preventDefault();
  if (needName()) return;
  const c = normCode($('#h-code').value);
  if (!c) { const er = $('#h-err'); er.hidden = false; er.textContent = 'That code doesn\u2019t look right. It\u2019s 8 letters and numbers, like ABCD-EFGH.'; return; }
  enter(c, false);
});
$('#h-code').addEventListener('input', e => { $('#h-err').hidden = true; });
$('#w-cancel').addEventListener('click', leave);
$('#l-share').addEventListener('click', share);
$('#l-copy').addEventListener('click', copyLink);
$('#l-leave').addEventListener('click', leave);
$('#o-leave').addEventListener('click', leave);
$('#g-leave').addEventListener('click', () => modal({ title: 'Leave this hunt?', body: '<p>You can rejoin later with the same code.</p>', actions: [{ label: 'Stay', cls: 'btn' }, { label: 'Leave', cls: 'btn hunt', run: leave }] }));
$('#g-end').addEventListener('click', () => modal({ title: 'End the hunt for everyone?', actions: [{ label: 'Keep going', cls: 'btn' }, { label: 'End it', cls: 'btn hunt', run: () => pubState({ phase: 'over', winner: 'none', overAt: now() }) }] }));
$('#l-start').addEventListener('click', startHunt);
$('#l-shuffle').addEventListener('click', () => {
  const ps = lobbyPlayers(); if (ps.length < 2) return toast('Invite at least one more player first');
  const pick = ps[Math.floor(Math.random() * ps.length)].id;
  const roles = {}; ps.forEach(p => { roles[p.id] = p.id === pick ? 'h' : 'r'; });
  pubState({ roles }); toast(`${nameOf(pick)} is the hunter`);
});
$('#l-centerme').addEventListener('click', () => { if (!S.loc) return toast('Waiting for your location'); setSetting('center', [+S.loc.lat.toFixed(6), +S.loc.lng.toFixed(6)]); });
$('#l-players').addEventListener('click', e => {
  const t = e.target.closest('[data-team]');
  if (t && !t.disabled) {
    const id = t.dataset.team, team = { n: (squadOf(id) + 1) % nsq(), at: now() };
    if (isHost()) pubState({ teams: { ...(S.room.teams || {}), [id]: team } }); else { pubMe({ team }); render(); }
    return;
  }
  const b = e.target.closest('[data-role]'); if (b) setRole(b.dataset.role);
});
$('#l-even').addEventListener('click', () => {
  const rs = lobbyPlayers().filter(p => roleOf(p.id) === 'r').sort(() => Math.random() - .5);
  const teams = {}, at = now(); rs.forEach((p, i) => { teams[p.id] = { n: i % nsq(), at }; });
  pubState({ teams }); toast('Runners split into ' + nsq() + ' squads');
});
$('#l-settings').addEventListener('click', e => {
  const b = e.target.closest('[data-set]'); if (!b || b.disabled) return;
  setSetting(b.dataset.set, ['mode', 'shape'].includes(b.dataset.set) ? b.dataset.val : +b.dataset.val);
});
$('#l-take').addEventListener('click', takeOver);
$('#l-editzone').addEventListener('click', () => { const s = S.room.settings; openEditor(s.shape === 'square' ? 'square' : 'draw', isPoly() ? s.poly : []); });
$('#e-undo').addEventListener('click', () => { S.draft.pop(); render(); });
$('#e-clear').addEventListener('click', () => { S.draft = []; render(); });
$('#e-cancel').addEventListener('click', closeEditor);
$('#e-save').addEventListener('click', saveBorder);
$('#e-rot').addEventListener('input', e => { map.setBearing(+e.target.value); });
for (const id of ['#e-north', '#g-north', '#l-north']) $(id).addEventListener('click', north);
$('#e-rl').addEventListener('click', () => map.setBearing(bearing() - 15));
$('#e-rr').addEventListener('click', () => map.setBearing(bearing() + 15));
$('#o-take').addEventListener('click', takeOver);
$('#o-again').addEventListener('click', () => pubState({ phase: 'lobby', round: rid(6), caught: {}, startAt: null, winner: null, overAt: null }));
$('#g-catch').addEventListener('click', catchFlow);
$('#g-pocket').addEventListener('click', () => pocket(true));
$('#g-me').addEventListener('click', () => { if (S.loc) map.setView([S.loc.lat, S.loc.lng], Math.max(map.getZoom(), 17)); else toast('Waiting for your location'); });
$('#g-zone').addEventListener('click', fitZone);
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.code) { pubMe({}); keepAwake(S.view === 'game'); render(); }
});
addEventListener('hashchange', boot);

function boot() {
  const m = location.hash.match(/join=([A-Za-z0-9-]+)/);
  const code = m && normCode(m[1]);
  if (code && code === S.code) return;
  if (code) {
    if (S.name && LS.get('prowl.id.' + code)) { enter(code, false); return; }   // coming back to a hunt
    $('#h-code').value = code;
    if (S.code) leave();
    render();
    setTimeout(() => (S.name ? $('#h-join') : $('#h-name')).focus(), 300);
    return;
  }
  render();
}
setInterval(tick, 1000);
boot();
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // When a new version arrives, reload once so nobody keeps running an old copy (but never mid-hunt).
  const hadSW = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadSW || reloaded || S.view === 'game') return;
    reloaded = true; location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
}

// test hook
window.__prowl = S; window.__map = map;
}
