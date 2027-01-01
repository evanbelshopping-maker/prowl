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
const TILES = qs.has('notiles') ? null : {
  dark: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
  sun: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
  osm: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
};
const sunOn = () => LS.get('prowl.sun', false);
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const MODES = {
  pack: { name: 'Pack', desc: 'Caught runners switch sides. The pack keeps growing.', convert: true },
  elim: { name: 'Elimination', desc: 'Caught runners are out and watch the rest.', convert: false },
  fog:  { name: 'Fog', desc: 'Pings show a 150 m area, not an exact spot.', convert: true, fog: 150 },
  duel: { name: 'Two-way', desc: 'Hunters get pinged to runners too.', convert: true, twoWay: true },
  squads: { name: 'Squads', desc: 'Runners split into teams and only see their own squad. The squad with the most runners left wins.', convert: true, squads: true },
  assassin: { name: 'Assassin', desc: 'Everyone gets a secret target. Catch yours and take over their target. Last one standing wins.', convert: false, assassin: true },
  points: { name: 'Checkpoints', desc: 'Runners must reach every checkpoint before time runs out. Caught runners are out.', convert: false, cps: true },
};
const POWERS = {
  ghost: { name: 'Ghost', side: 'r', desc: 'Vanish from the next ping.' },
  decoy: { name: 'Decoy', side: 'r', desc: 'Your next ping shows a spot you pick on the map.' },
  radar: { name: 'Radar', side: 'h', desc: 'Ping every runner right now.' },
  sniff: { name: 'Sniff', side: 'h', desc: 'See how far the nearest runner is, for 20 seconds.' },
  smoke: { name: 'Smoke screen', side: 'r', desc: 'Your next ping is a big fuzzy circle, not an exact spot.' },
  double: { name: 'Double ping', side: 'r', desc: 'Your next ping shows two pins: the real you and a fake.' },
  scout: { name: 'Scout', side: 'r', desc: 'See every hunter live for 10 seconds.' },
  blackout: { name: 'Blackout', side: 'h', desc: 'Runners lose their map for 60 seconds.' },
  quick: { name: 'Quick ping', side: 'h', desc: 'The next ping comes a minute early.' },
};
const MODE_IC = { pack: 'i-paw', elim: 'i-skull', fog: 'i-fog', duel: 'i-duel', squads: 'i-team', assassin: 'i-target', points: 'i-flag' };
const POW_IC = { ghost: 'i-ghost', decoy: 'i-pin', radar: 'i-radar', sniff: 'i-nose', smoke: 'i-cloud', double: 'i-two', scout: 'i-eye', blackout: 'i-moon', quick: 'i-bolt' };
const POW_SHORT = { ghost: 'Skip your next ping', decoy: 'Fake ping where you tap', radar: 'Ping every runner now', sniff: 'Distance to nearest runner', smoke: 'Next ping is a fuzzy circle', double: 'Real pin plus a fake one', scout: 'See hunters live for 10 s', blackout: 'Runners\u2019 maps go dark for 1 min', quick: 'Next ping a minute early' };
const SMOKE_R = 150, QUICK_WARN = 20000, BLACKOUT = 60000, SCOUT = 10000;
const CP_R = 25, CP_HOLD = 10000, CP_MAX = 8;   // checkpoint radius (m), time to hold it (ms), most checkpoints
const SQUADS = ['Blue', 'Green', 'Purple', 'Pink'];
const OPTS = [
  { k: 'head', label: 'Head start', vals: [1, 2, 3, 5, 10], unit: 'min' },
  { k: 'ping', label: 'Ping every', vals: [1, 2, 3, 5, 10], unit: 'min' },
  { k: 'dur',  label: 'Hunt length', vals: [15, 20, 30, 45, 60, 90], unit: 'min' },
  { k: 'r0',   label: 'Starting zone (radius)', vals: [200, 400, 700, 1000, 1500, 2500], unit: 'm', shapes: ['circle'] },
  { k: 'r1',   label: 'Final zone (radius)', vals: [50, 100, 150, 250, 400, 600], unit: 'm', shapes: ['circle'] },
  { k: 'nsq',  label: 'Number of squads', vals: [2, 3, 4], unit: 'squads', only: 'squads' },
  { k: 'sq',   label: 'Square size (each side)', vals: [200, 400, 600, 1000, 1500, 2500], unit: 'm', shapes: ['square'] },
  { k: 'fin',  label: 'Final zone size', vals: [1, .75, .5, .33, .2, -1], shapes: ['square', 'draw'], lab: x => x === -1 ? 'Draw it' : x === 1 ? 'No shrink' : Math.round(x * 100) + '%' },   // -1: the host draws the final zone
];
const SHAPES = [['circle', 'Circle'], ['square', 'Square'], ['draw', 'Draw your own']];
const DEFAULTS = { mode: 'pack', head: 3, ping: 3, dur: 30, r0: 700, r1: 150, nsq: 2, shape: 'circle', poly: null, sq: 600, fin: .5, center: null, frenzy: 0, range: 0, cps: null, pw: { on: 0, ghost: 1, decoy: 1, radar: 1, sniff: 1, smoke: 1, double: 1, scout: 1, blackout: 1, quick: 1, uses: 1 } };
const COUNTDOWN = 3600;   // 3-2-1 before the head start

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const ico = (id, c = '') => `<svg class="ico ${c}"><use href="#${id}"/></svg>`;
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
const fuzzRing = (p, r0, r1) => { const d = r0 + Math.random() * (r1 - r0), th = Math.random() * 2 * Math.PI; return [p[0] + d * Math.cos(th) / 111320, p[1] + d * Math.sin(th) / (111320 * Math.cos(p[0] * Math.PI / 180))]; };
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
  cpd: {}, hold: {}, picking: null, sniffUntil: 0, scoutUntil: 0, blackUntil: 0, quick: {}, qkey: '',
  track: [], trackRound: null, trPub: 0, tracks: {}, replay: null,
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
    c.on('connect', () => { c.subscribe(base + '/#', { qos: 1 }); netState(); if (S.base === base && S.players[S.me]) pubMe({}); setTimeout(flushOutbox, 1500); });
    c.on('message', (t, buf) => recv(base, t, buf));
    for (const e of ['close', 'offline', 'reconnect']) c.on(e, netState);
    c.on('error', () => {});
    return c;
  });
}
function disconnect() { S.clients.forEach(c => { try { c.end(true); } catch {} }); S.clients = []; }
const netOk = () => S.clients.some(c => c.connected) && navigator.onLine !== false;
function netState() {
  const ok = netOk();
  document.body.classList.toggle('offline', !ok);
  document.querySelectorAll('.net').forEach(e => { e.textContent = ok ? 'Connected' : 'Reconnecting…'; });
  drawNet();
}
/* connection bar: shows after 2.5 s without a connection, then "Back online" for 3 s */
function drawNet() {
  const el = $('#netbar'); if (!el) return;
  const ok = netOk(), n = now();
  if (!S.code || !S.base) { el.hidden = true; document.body.classList.remove('netbar-on'); S.netDown = null; S.netBack = 0; return; }
  if (!ok) { S.netDown ||= n; S.netBack = 0; }
  else if (S.netDown) { if (n - S.netDown > 2500) S.netBack = n; S.netDown = null; }
  const down = !ok && n - S.netDown > 2500, back = ok && S.netBack && n - S.netBack < 3000;
  el.hidden = !down && !back;
  document.body.classList.toggle('netbar-on', !el.hidden);
  el.className = 'netbar ' + (down ? 'down' : 'up');
  let h = '';
  if (down) {
    const ob = outboxPending(), nc = ob.filter(e => e.k === 'catch').length, np = ob.length - nc;
    const saved = [nc && (nc === 1 ? '1 catch' : nc + ' catches'), np && (np === 1 ? '1 checkpoint' : np + ' checkpoints')].filter(Boolean).join(' and ');
    h = `<i class="spin"></i><span><b>No connection.</b> Reconnecting\u2026 ${saved ? `Your ${saved} ${ob.length === 1 ? 'is' : 'are'} saved and will send.` : S.view === 'game' ? 'Keep playing. Your spot updates when you\u2019re back.' : ''}</span>`;
  } else if (back) h = '<span><b>\u2713 Back online</b></span>';
  if (el._h !== h) { el.innerHTML = h; el._h = h; }
}
function nudgeNet() {
  S.clients.forEach(c => { if (!c.connected && !c.reconnecting && !c.disconnecting) { try { c.reconnect(); } catch {} } });
  netState();
}
/* outbox: catches and checkpoints are saved on the phone and re-sent until the host's state shows them */
const obKey = () => 'prowl.outbox.' + S.code;
function queueSend(ev) { const ob = LS.get(obKey(), []); ob.push(ev); LS.set(obKey(), ob.slice(-30)); }
function delivered(ev) {
  const r = S.room; if (!r || ev.round !== r.round) return true;   // another round: no longer needed
  if (ev.k === 'catch') return !!r.caught?.[ev.target];
  if (ev.k === 'cp') return !!r.cpd?.[ev.i];
  return true;
}
function outboxPending() { return S.code && S.room ? LS.get(obKey(), []).filter(ev => !delivered(ev)) : []; }
function flushOutbox() {
  if (!S.code || !S.room) return;
  const all = LS.get(obKey(), []); if (!all.length) return;
  const left = all.filter(ev => !delivered(ev));
  if (left.length !== all.length) LS.set(obKey(), left);
  for (const ev of left) { onEvent(ev); if (netOk()) pub('e', ev, false); }   // re-applies it here too, e.g. after the app was closed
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
  else if (sub.startsWith('tr/')) onTrack(m);
  render();
}

/* ---------- message handling ---------- */
function onState(m) {
  if (S.room && m.t <= S.room.t) return;
  const fresh = !S.room || S.room.round !== m.round;
  S.room = m;
  clearTimeout(S.waitTimer);
  if (fresh) { S.caught = {}; S.cpd = {}; S.hold = {}; S.lastPing = null; S.warned = null; S.mapFit = null; S.picking = null; S.sniffUntil = 0; S.scoutUntil = 0; S.blackUntil = 0; S.quick = {}; S.qkey = ''; schedMemo.key = ''; }
  for (const [id, c] of Object.entries(m.caught || {})) addCatch(id, c.by, c.at, m.round);
  for (const [i, c] of Object.entries(m.cpd || {})) addCp(+i, c.by, c.at, m.round);
  for (const p of Object.values(S.players)) mergeFromPlayer(p);
}
function onPlayer(m) {
  if (!m || !m.id) return;
  const old = S.players[m.id];
  if (m.id === S.me) {   // this device is the source of truth for itself...
    if (!old) S.players[S.me] = m;
    else if (S.selfWait) {   // ...but after the app was closed and reopened, pick up what we'd already done (catches, power-ups used, checkpoints)
      S.selfWait = false; clearTimeout(S.selfT);
      const keep = { id: S.me, name: S.name, loc: S.loc || old.loc || m.loc, joined: old.joined || m.joined, left: false };
      S.players[S.me] = { ...m, ...keep, t: Math.max(old.t || 0, m.t || 0) };
      mergeFromPlayer(S.players[S.me]);
      pubMe({});
    }
    return;
  }
  if (old && old.t >= m.t) return;
  S.players[m.id] = m;
  mergeFromPlayer(m);
}
function mergeFromPlayer(p) {
  if (!S.room) return;
  if (p.caught) addCatch(p.id, p.caught.by, p.caught.at, p.caught.round);
  for (const c of p.claims || []) addCatch(c.target, p.id, c.at, c.round);
  for (const c of p.cps || []) addCp(c.i, p.id, c.at, c.round);
  for (const q of p.qp || []) addQuick(q.i, q.tm, q.round);
}
function addQuick(i, tm, round) {
  if (!S.room || round !== S.room.round || S.quick[i]) return false;
  S.quick[i] = tm; S.qkey = JSON.stringify(S.quick); return true;
}
function onEvent(m) {
  if (!m || !m.eid || S.seen.has(m.eid)) return;
  S.seen.add(m.eid);
  if (m.k === 'catch') addCatch(m.target, m.by, m.at, m.round);
  if (m.k === 'cp') addCp(m.i, m.by, m.at, m.round);
  if (m.k === 'radar' && S.room && m.round === S.room.round) onRadar(m);
  if (m.k === 'quick' && addQuick(m.i, m.tm, m.round) && now() - m.at < 30000) {
    const sec = Math.max(1, Math.round((m.tm - now()) / 1000));
    toast(`Quick ping! The next ping is in ${sec} seconds.`, 'h'); sfx('alarm'); say(`Quick ping. The next ping is in ${sec} seconds.`);
  }
  if (m.k === 'blackout' && S.room && m.round === S.room.round) onBlackout(m);
}
function onBlackout(m) {
  if (now() - m.at > BLACKOUT) return;
  const hit = !S.caught[S.me] && (isAsn() ? targetOf(m.by) === S.me : roleOf(S.me) === 'r');
  if (hit) { S.blackUntil = Math.max(S.blackUntil, m.at + BLACKOUT); toast('Blackout! Your map is jammed for 60 seconds.', 'h'); sfx('blackout'); say('Blackout! Your map is jammed for one minute.'); }
  else if (m.by === S.me) toast(isAsn() ? 'Blackout sent. Your target\u2019s map is jammed.' : 'Blackout sent. Runners can\u2019t see their maps for 60 seconds.');
  else if (roleOf(S.me) === 'h' && !isAsn()) toast(`${nameOf(m.by)} used Blackout. Runners are flying blind for 60 seconds.`);
}
/* each player picks 2 powers per side in the lobby (kept on this phone) */
function loadoutFor(side) {
  const pw = pwSet(), allowed = Object.keys(POWERS).filter(k => pw[k] && (side === 'a' || POWERS[k].side === side));
  const pick = (LS.get('prowl.load', {})[side] || []).filter(k => allowed.includes(k)).slice(0, 2);
  for (const k of allowed) { if (pick.length >= 2) break; if (!pick.includes(k)) pick.push(k); }
  return { pick, allowed };
}
function pickPower(side, k) {
  const all = LS.get('prowl.load', {}), cur = loadoutFor(side).pick;
  if (cur.includes(k)) return toast('Tap a different power to swap it in');
  all[side] = [...cur.slice(-1), k];   // keep the newer of your two, swap out the older
  LS.set('prowl.load', all); render();
}
/* ---------- tracks (for the replay and distance stats) ---------- */
// Each phone records its own path during the hunt: [seconds since start, lat*1e5, lng*1e5]
function onTrack(m) {
  if (!m || !m.id || !Array.isArray(m.p)) return;
  const cur = S.tracks[m.id];
  if (cur && cur.round === m.round && cur.p.length >= m.p.length) return;
  S.tracks[m.id] = m;
  statsDist(m);
}
function recordTrack(n) {
  const r = S.room;
  if (S.trackRound !== r.round) { S.trackRound = r.round; S.track = LS.get('prowl.track.' + r.round, []); }
  if (!S.loc || roleOf(S.me) === 'x' && !S.caught[S.me]) return;
  const sec = Math.round((n - r.startAt) / 1000), last = S.track[S.track.length - 1];
  const pt = [sec, Math.round(S.loc.lat * 1e5), Math.round(S.loc.lng * 1e5)];
  if (last && sec - last[0] < 15 && Math.hypot(pt[1] - last[1], (pt[2] - last[2]) * Math.cos(S.loc.lat * Math.PI / 180)) < 8) return;   // < ~8 m and < 15 s: skip
  if (last && sec - last[0] < 3) return;
  S.track.push(pt);
  LS.set('prowl.track.' + r.round, S.track);
  if (n - S.trPub > 60000) pubTrack();
}
function pubTrack() {
  const r = S.room; if (!r || S.trackRound !== r.round || !S.track.length) return;
  S.trPub = now();
  const m = { id: S.me, round: r.round, s: r.startAt, p: S.track };
  S.tracks[S.me] = m;
  pub('tr/' + S.me, m, true);
}
const trackOf = id => { const t = S.tracks[id]; return t && t.round === S.room?.round ? t : null; };
function trackDist(t) {
  let d = 0; const p = t.p;
  for (let i = 1; i < p.length; i++) d += dist([p[i - 1][1] / 1e5, p[i - 1][2] / 1e5], [p[i][1] / 1e5, p[i][2] / 1e5]);
  return d;
}
function posAt(t, ms) {   // where was this player at time ms (since the start)?
  const p = t.p, s = ms / 1000;
  if (!p.length || s < p[0][0]) return null;
  for (let i = 1; i < p.length; i++) if (p[i][0] >= s) {
    const a = p[i - 1], b = p[i], f = (s - a[0]) / Math.max(1, b[0] - a[0]);
    return [(a[1] + (b[1] - a[1]) * f) / 1e5, (a[2] + (b[2] - a[2]) * f) / 1e5];
  }
  const l = p[p.length - 1]; return [l[1] / 1e5, l[2] / 1e5];
}

/* ---------- crew stats (kept on each phone, per crew code) ---------- */
const statsKey = () => 'prowl.stats.' + S.code;
function recordStats() {
  const r = S.room, o = outcome();
  if (!r || r.phase !== 'over' || !o || o.winner === 'none' || !r.roles || S.statsDone === r.round) return;
  S.statsDone = r.round;
  const st = LS.get(statsKey(), { games: {} });
  if (st.games[r.round]) return;
  const t = T(), M = mode();
  const topLeft = M.squads ? (squadStandings()[0] || {}).left : 0;
  const players = {};
  for (const [id, role] of Object.entries(r.roles)) {
    const c = S.caught[id], tr = trackOf(id);
    let won = M.assassin ? asnWinners().includes(id) : role === o.winner;
    if (won && role === 'r' && !M.cps) won = M.squads ? squadStandings().some(q => q.left === topLeft && q.ids.includes(id)) : !c;
    players[id] = {
      name: S.players[id]?.name || 'Player', role, won: won ? 1 : 0,
      catches: Object.entries(S.caught).filter(([tid, x]) => x.by === id && tid !== id).length,
      caught: c ? 1 : 0,
      surv: role === 'r' ? Math.max(0, (c ? c.at : o.at) - t.hunt) : 0,
      dist: tr ? Math.round(trackDist(tr)) : 0,
      cps: Object.values(S.cpd).filter(x => x.by === id).length,
    };
  }
  st.games[r.round] = { at: o.at, mode: r.settings.mode, winner: o.winner, players };
  const keys = Object.keys(st.games).sort((a, b) => st.games[a].at - st.games[b].at);
  while (keys.length > 60) delete st.games[keys.shift()];
  LS.set(statsKey(), st);
}
function statsDist(tr) {
  if (!S.code) return;
  const st = LS.get(statsKey(), null), g = st?.games?.[tr.round], p = g?.players?.[tr.id];
  if (!p) return;
  const d = Math.round(trackDist(tr));
  if (d > p.dist) { p.dist = d; LS.set(statsKey(), st); }
}
function showStats() {
  const st = LS.get(statsKey(), { games: {} }), games = Object.values(st.games);
  if (!games.length) return modal({ title: 'Leaderboard', body: '<p>No finished hunts yet with this crew. Play a round and the stats show up here.</p>', actions: [{ label: 'Close', cls: 'btn primary' }] });
  const A = {};
  for (const g of games) for (const [id, p] of Object.entries(g.players)) {
    const a = A[id] ||= { name: p.name, games: 0, wins: 0, catches: 0, runs: 0, surv: 0, dist: 0, cps: 0 };
    a.name = p.name; a.games++; a.wins += p.won; a.catches += p.catches; a.dist += p.dist; a.cps += p.cps;
    if (p.role === 'r') { a.runs++; a.surv += p.surv; }
  }
  const rows = Object.values(A).sort((a, b) => b.wins - a.wins || b.catches - a.catches || b.surv - a.surv);
  const best = (f, ok = () => true) => { const xs = rows.filter(ok).sort((a, b) => f(b) - f(a)); return xs.length && f(xs[0]) > 0 ? xs[0] : null; };
  const awards = [
    ['Most catches', best(a => a.catches), a => a.catches + (a.catches === 1 ? ' catch' : ' catches')],
    ['Slipperiest runner', best(a => a.runs ? a.surv / a.runs : 0), a => fmt(a.surv / a.runs) + ' average survival'],
    ['Marathon', best(a => a.dist), a => mLabel(a.dist) + ' covered'],
    ['Checkpoint king', best(a => a.cps), a => a.cps + ' checkpoints'],
  ].filter(x => x[1]);
  modal({
    title: 'Crew leaderboard',
    body: `<p class="mut">${games.length} hunt${games.length === 1 ? '' : 's'} with this crew, saved on this phone.</p>` +
      (awards.length ? `<div class="awards">${awards.map(([t, a, f]) => `<div><small>${t}</small><b>${esc(a.name)}</b><span>${esc(f(a))}</span></div>`).join('')}</div>` : '') +
      `<table class="lb"><tr><th>Player</th><th>Wins</th><th>Played</th><th>Catches</th><th>Distance</th></tr>${rows.map(a => `<tr><td>${esc(a.name)}</td><td>${a.wins}</td><td>${a.games}</td><td>${a.catches}</td><td>${mLabel(a.dist)}</td></tr>`).join('')}</table>`,
    actions: [{ label: 'Reset', cls: 'btn', run: () => { modal({ title: 'Reset this crew\u2019s stats?', body: '<p>This only clears them on this phone.</p>', actions: [{ label: 'Keep', cls: 'btn' }, { label: 'Reset', cls: 'btn hunt', run: () => { LS.del(statsKey()); toast('Stats reset'); } }] }); return false; } }, { label: 'Close', cls: 'btn primary' }],
  });
}

/* ---------- saved rule presets (on the host's phone) ---------- */
function showPresets() {
  const list = LS.get('prowl.presets', []);
  modal({
    title: 'Saved rules',
    body: `<p class="mut">Save this round\u2019s rules (mode, times, zone, checkpoints, power-ups) and load them any time.</p>` +
      (list.length ? `<ul class="presets">${list.map((p, i) => `<li><div><b>${esc(p.name)}</b><span>${esc((MODES[p.s.mode] || MODES.pack).name)} \u00b7 ${p.s.dur} min${p.s.pw?.on ? ' \u00b7 power-ups' : ''}${p.s.frenzy ? ' \u00b7 frenzy' : ''}</span></div><button class="btn sm primary" data-pload="${i}">Load</button><button class="btn sm" data-pdel="${i}" aria-label="Delete ${esc(p.name)}">\u2715</button></li>`).join('')}</ul>` : '<p>No saved rules yet.</p>') +
      `<div class="row"><input id="p-name" maxlength="24" placeholder="Name, like Park after school"></div>`,
    actions: [{ label: 'Close', cls: 'btn' }, { label: 'Save current rules', cls: 'btn primary', run: () => {
      const name = $('#p-name').value.trim() || 'Rules ' + (list.length + 1);
      const s = { ...S.room.settings };
      const next = [{ name, s, at: now() }, ...list.filter(p => p.name !== name)].slice(0, 20);
      LS.set('prowl.presets', next); toast(`Saved \u201c${name}\u201d`);
    } }],
  });
  $('#m-body').onclick = e => {
    const l = e.target.closest('[data-pload]'), d = e.target.closest('[data-pdel]');
    if (l) { const p = list[+l.dataset.pload]; pubState({ settings: { ...DEFAULTS, ...p.s, pw: { ...DEFAULTS.pw, ...(p.s.pw || {}) } } }); closeModal(); toast(`Loaded \u201c${p.name}\u201d`); setTimeout(fitZone, 80); }
    if (d) { list.splice(+d.dataset.pdel, 1); LS.set('prowl.presets', list); showPresets(); }
  };
}

function addCp(i, by, at, round) {
  const r = S.room;
  if (!r || round !== r.round || S.cpd[i] || !(r.settings.cps || [])[i]) return;
  S.cpd[i] = { by, at };
  if (now() - at < 90000) {
    const total = r.settings.cps.length, got = Object.keys(S.cpd).length;
    toast(`${by === S.me ? 'You' : nameOf(by)} captured checkpoint ${i + 1} (${got} of ${total})`, by === S.me ? '' : 'h');
    sfx(by === S.me ? 'cp' : 'cpOther');
    say(`${by === S.me ? 'You' : nameOf(by)} captured checkpoint ${i + 1}. ${total - got ? (total - got) + ' to go.' : 'That was the last one!'}`);
  }
  if (isHost()) queueStatePub();
}
function onRadar(m) {
  const my = roleOf(S.me), recent = now() - m.at < 60000;
  if (isAsn()) {
    if (m.by === S.me) { if (recent) toast('Radar sent. Your target\u2019s location is coming in.'); return; }
    if (targetOf(m.by) !== S.me || S.caught[S.me] || !S.loc || !recent) return;
    pubMe({ pl: [S.loc.lat, S.loc.lng], plr: S.room.round, pt: now(), pr: S.room.round, pgk: null });
    toast('Radar! Your hunter just pinged you.', 'h'); sfx('radar'); say('Radar! Your hunter just pinged your location.');
    return;
  }
  if (my === 'r' && !S.caught[S.me] && S.loc && recent) {
    let pl = [S.loc.lat, S.loc.lng];
    if (mode().fog) pl = fuzz(pl, mode().fog * .85);
    pubMe({ pl, plr: S.room.round, pt: now(), pr: S.room.round, pgk: null });
    toast('Radar! The hunters just pinged you.', 'h'); sfx('radar'); say('Radar! The hunters just pinged your location.');
  } else if (recent && my === 'h') {
    toast(m.by === S.me ? 'Radar sent. Fresh runner pings incoming.' : `${nameOf(m.by)} used Radar. Fresh runner pings incoming.`);
    if (m.by !== S.me) say(`${nameOf(m.by)} used Radar.`);
  }
}
function addCatch(target, by, at, round) {
  const r = S.room;
  if (!r || round !== r.round || S.caught[target]) return;
  if (r.roles && r.roles[target] && r.roles[target] !== 'r') return;
  S.caught[target] = { by, at };
  const recent = now() - at < 90000;
  if (target === S.me) {
    S.blackUntil = 0; S.scoutUntil = 0;
    pubMe({ caught: { by, at, round } });
    if (recent) {
      pocket(false);
      const who = by && S.players[by] ? S.players[by].name : 'a hunter';
      sfx('caught'); say(`You got caught by ${who}.`);
      modal({
        title: 'You got caught',
        body: `<p>${esc(who)} got you.${mode().convert ? ' You\u2019re a hunter now. Go find the others.' : ' You\u2019re out, but you can watch the rest of the hunt.'}</p>`,
        actions: [{ label: 'Got it', cls: 'btn primary' }],
      });
    }
  } else if (recent && isAsn()) {
    const left = S.room.ring.filter(id => !S.caught[id]).length;
    toast(by === S.me ? `You got ${nameOf(target)}! Your new target: ${nameOf(targetOf(S.me)) }` : `${nameOf(target)} is out. ${left} left.`, 'h');
    sfx(by === S.me ? 'catch' : 'out'); if (by === S.me) confetti(); say(by === S.me ? `You got ${nameOf(target)}. Your new target is ${nameOf(targetOf(S.me))}.` : `${nameOf(target)} is out. ${left} left.`);
  } else if (recent) {
    toast(`${nameOf(target)} was caught${by && by !== target ? ' by ' + nameOf(by) : ''}`, 'h');
    sfx(by === S.me ? 'catch' : 'out'); if (by === S.me) confetti(); say(`${nameOf(target)} was caught${by && by !== target ? ' by ' + nameOf(by) : ''}.`);
  }
  if (isHost()) queueStatePub();
}
let stateQ = null;
function queueStatePub() { clearTimeout(stateQ); stateQ = setTimeout(() => pubState({ caught: { ...S.caught }, cpd: { ...S.cpd } }), 400); }

/* ---------- publishing ---------- */
function pubMe(patch) {
  if (!S.me) return;
  const prev = S.players[S.me] || {};
  const r = { ...prev, ...patch, id: S.me, name: S.name, loc: S.loc || prev.loc || null, t: Math.max(now(), (prev.t || 0) + 1) };   // always newer, so two updates in the same millisecond can't cancel out
  S.players[S.me] = r;
  if (S.selfWait) return;   // reopening: don't overwrite our saved record before we've read it back
  S.lastPub = now();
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
/* Timeline: countdown (start) -> head start -> hunt -> end. Pings every few minutes; with
   Final frenzy on, the last 5 minutes (or last third of a short hunt) ping every 30 s and the zone
   jumps to its final size. */
let schedMemo = { key: '', v: null };
function T() {
  const r = S.room, s = r.settings, start = r.startAt || now();
  const key = start + '|' + s.head + '|' + s.ping + '|' + s.dur + '|' + (s.frenzy ? 1 : 0) + '|' + S.qkey;
  if (schedMemo.key === key) return schedMemo.v;
  const hunt = start + s.head * MIN, every = s.ping * MIN, end = hunt + s.dur * MIN;
  const fs = s.frenzy ? Math.max(hunt + every, end - Math.min(5, s.dur / 3) * MIN) : null;
  const pings = [], reg = [];
  for (let x = hunt; x < (fs ?? end) - 500; x += every) { pings.push(x); reg.push(x); }
  if (fs) for (let x = fs; x < end - 500; x += .5 * MIN) if (!pings.length || x - pings[pings.length - 1] > 1000) pings.push(x);
  const steps = fs ? Math.max(1, reg.length) : Math.max(1, reg.length - 1);   // the last regular ping reaches the final size
  for (const [i, tm] of Object.entries(S.quick)) {   // Quick ping: that ping (and its zone step) happens early
    const old = pings[i]; if (old == null || tm >= old) continue;
    pings[i] = tm; const j = reg.indexOf(old); if (j >= 0) reg[j] = tm;
  }
  const v = { start, hunt, every, end, fs, pings, reg, steps };
  schedMemo = { key, v };
  return v;
}
function pingIdx(n) { const p = T().pings; let k = -1; for (let i = 0; i < p.length && p[i] <= n; i++) k = i; return k; }
function nextPingAt(n) { return T().pings.find(x => x > n) ?? null; }
function shrinkAt(n) {   // 0 = starting size, 1 = final size
  const t = T();
  if (S.room.phase === 'lobby' || n < t.hunt) return 0;
  if (t.fs && n >= t.fs) return 1;
  let k = -1; for (let i = 0; i < t.reg.length && t.reg[i] <= n; i++) k = i;
  return Math.min(1, Math.max(0, k) / t.steps);
}
function radiusAt(n) { const s = S.room.settings; return s.r0 - (s.r0 - Math.min(s.r1, s.r0)) * shrinkAt(n); }
function nextRadius(n) { const s = S.room.settings; if (S.room.phase === 'lobby') return Math.min(s.r1, s.r0); const x = nextPingAt(n); return radiusAt(x ?? n); }
/* Square and drawn zones shrink toward their middle, keeping their shape. */
function scaleAt(n) { return 1 - (1 - finF()) * shrinkAt(n); }
const finF = () => { const f = S.room.settings.fin ?? .5; return f > 0 ? f : .5; };
/* A drawn final zone: the border morphs into it step by step. */
const drawnFinal = () => { const s = S.room?.settings; return !!s && s.fin === -1 && (s.fpoly?.length || 0) >= 3 && isPoly(); };
function zonePolyAt(n) { return drawnFinal() ? morphAt(shrinkAt(n)) : polyAt(scaleAt(n)); }
function nextZonePoly(n) {
  if (S.room.phase === 'lobby') return drawnFinal() ? S.room.settings.fpoly : polyAt(finF());
  const x = nextPingAt(n); return zonePolyAt(x ?? n);
}
const nextShrink = n => S.room.phase === 'lobby' ? 1 : shrinkAt(nextPingAt(n) ?? n);
function areaOf(pts) {   // square metres, roughly
  const k = 111320, cos = Math.cos(pts[0][0] * Math.PI / 180); let a = 0;
  for (let i = 0; i < pts.length; i++) { const [y1, x1] = pts[i], [y2, x2] = pts[(i + 1) % pts.length]; a += (x1 * y2 - x2 * y1); }
  return Math.abs(a / 2) * k * k * cos;
}
let morphMemo = { key: '', A: null, B: null };
function morphPair() {
  const s = S.room.settings, key = JSON.stringify([s.poly, s.fpoly]);
  if (morphMemo.key === key) return morphMemo;
  const N = 144, cos = Math.cos(s.poly[0][0] * Math.PI / 180);
  const resample = pts => {   // N points evenly spaced along the outline
    const segs = pts.map((p, i) => { const q = pts[(i + 1) % pts.length]; return Math.hypot(q[0] - p[0], (q[1] - p[1]) * cos); });
    const total = segs.reduce((a, b) => a + b, 0) || 1, out = [];
    let i = 0, acc = 0;
    for (let j = 0; j < N; j++) {
      const d = j / N * total;
      while (i < pts.length - 1 && acc + segs[i] < d) acc += segs[i++];
      const p = pts[i], q = pts[(i + 1) % pts.length], f = segs[i] ? (d - acc) / segs[i] : 0;
      out.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]);
    }
    return out;
  };
  const signed = pts => { let a = 0; for (let i = 0; i < pts.length; i++) { const [y1, x1] = pts[i], [y2, x2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; } return a; };
  const A = resample(s.poly);
  let B = resample(signed(s.poly) * signed(s.fpoly) < 0 ? [...s.fpoly].reverse() : s.fpoly);
  let best = 0, bestD = Infinity;   // line the two outlines up so corners travel the shortest way
  for (let sh = 0; sh < N; sh++) {
    let d = 0; for (let i = 0; i < N; i++) { const a = A[i], b = B[(i + sh) % N]; d += (a[0] - b[0]) ** 2 + ((a[1] - b[1]) * cos) ** 2; }
    if (d < bestD) { bestD = d; best = sh; }
  }
  B = A.map((_, i) => B[(i + best) % N]);
  return (morphMemo = { key, A, B });
}
function morphAt(f) {
  if (f <= 0) return S.room.settings.poly;
  if (f >= 1) return S.room.settings.fpoly;
  const { A, B } = morphPair(); return A.map((a, i) => [a[0] + (B[i][0] - a[0]) * f, a[1] + (B[i][1] - a[1]) * f]); }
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
  if (r.phase === 'lobby') return MODES[r.settings?.mode]?.assassin ? 'r' : (b || 'r');
  if (!b) return mode().convert ? 'h' : 'x';            // joined after the start
  if (b === 'r' && S.caught[id]) return mode().convert ? 'h' : 'x';
  return b;
}
const fresh = p => p && (p.id === S.me || now() - p.t < 90000);
/* Assassin: players sit in a secret circle; your target is the next player still in, your hunter the one before. */
const isAsn = () => !!mode().assassin && S.room?.phase !== 'lobby' && Array.isArray(S.room?.ring);
function targetOf(id) {
  const ring = S.room?.ring || [], i = ring.indexOf(id); if (i < 0) return null;
  for (let k = 1; k < ring.length; k++) { const t = ring[(i + k) % ring.length]; if (!S.caught[t]) return t === id ? null : t; }
  return null;
}
function hunterOf(id) {
  const ring = S.room?.ring || [], i = ring.indexOf(id); if (i < 0) return null;
  for (let k = 1; k < ring.length; k++) { const h = ring[(i - k + ring.length) % ring.length]; if (!S.caught[h]) return h === id ? null : h; }
  return null;
}
const asnCatches = id => Object.entries(S.caught).filter(([t, c]) => c.by === id && t !== id).length;
function asnWinners() {   // last one standing, or (when time runs out) the survivors with the most catches
  const alive = (S.room.ring || []).filter(id => !S.caught[id]);
  if (alive.length <= 1) return alive;
  const best = Math.max(...alive.map(asnCatches));
  return alive.filter(id => asnCatches(id) === best);
}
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
  if (isAsn()) {
    const alive = r.ring.filter(id => !S.caught[id]);
    if (alive.length <= 1) return { winner: 'a', at: Math.max(r.startAt, ...Object.values(S.caught).map(c => c.at)) };
    if (now() >= T().end) return { winner: 'a', at: T().end, timeUp: true };
    return null;
  }
  if (mode().cps) {
    const total = (r.settings.cps || []).length, got = Object.values(S.cpd);
    if (total && got.length >= total) return { winner: 'r', at: Math.max(...got.map(c => c.at)) };
  }
  if (runners.length && !left.length) return { winner: 'h', at: Math.max(...runners.map(id => S.caught[id].at)) };
  if (now() >= T().end) return { winner: mode().cps ? 'h' : 'r', at: T().end, timeUp: true };
  return null;
}
/* power-ups */
const pwSet = () => ({ ...DEFAULTS.pw, ...(S.room?.settings?.pw || {}) });
function pwUsed(k) { const m = S.players[S.me] || {}; return m.pu && m.pu.round === S.room.round ? m.pu[k] || 0 : 0; }
const pwLeft = k => pwSet().uses - pwUsed(k);
function pwSpend(k, extra) { const m = S.players[S.me] || {}, rd = S.room.round; const pu = m.pu && m.pu.round === rd ? { ...m.pu } : { round: rd }; pu[k] = (pu[k] || 0) + 1; pubMe({ ...extra, pu }); sfx('power'); }
function usePower(k) {
  const n = now(), t = T(), rd = S.room.round, me = S.players[S.me] || {};
  if (pwLeft(k) <= 0) return toast('No uses left');
  if (n < t.start) return toast('Wait for the countdown');
  const kNext = n < t.hunt ? 0 : pingIdx(n) + 1;
  if (k === 'ghost') {
    if (nextPingAt(n) == null && n >= t.hunt) return toast('There are no more pings this hunt');
    if (me.gr === rd && me.gk === kNext) return toast('Ghost is already set for the next ping');
    pwSpend('ghost', { gk: kNext, gr: rd });
    toast('Ghost on. You\u2019ll vanish from the next ping.'); say('Ghost on. You will vanish from the next ping.');
  } else if (k === 'decoy') {
    if (nextPingAt(n) == null && n >= t.hunt) return toast('There are no more pings this hunt');
    S.picking = { k: 'decoy', until: n + 30000 };
    toast('Tap the map where you want your fake ping to show');
  } else if (k === 'radar') {
    if (n < t.hunt) return toast('Radar unlocks when the head start ends');
    const ev = { k: 'radar', eid: rid(10), by: S.me, at: n, round: rd };
    pwSpend('radar'); pub('e', ev, false); onEvent(ev);
  } else if (k === 'sniff') {
    if (n < t.hunt) return toast('Sniff unlocks when the head start ends');
    pwSpend('sniff'); S.sniffUntil = n + 20000; say('Sniffing for runners.');
  } else if (k === 'smoke' || k === 'double') {
    if (nextPingAt(n) == null && n >= t.hunt) return toast('There are no more pings this hunt');
    const f = k === 'smoke' ? ['sk', 'sr'] : ['wk', 'wr'];
    if (me[f[1]] === rd && me[f[0]] === kNext) return toast(`${POWERS[k].name} is already set for the next ping`);
    pwSpend(k, { [f[0]]: kNext, [f[1]]: rd });
    toast(k === 'smoke' ? 'Smoke screen on. Your next ping will be a fuzzy circle.' : 'Double ping on. Your next ping shows a fake pin too.'); say(POWERS[k].name + ' on.');
  } else if (k === 'scout') {
    pwSpend('scout'); S.scoutUntil = n + SCOUT; say(isAsn() ? 'Scouting your hunter.' : 'Scouting the hunters.');
  } else if (k === 'blackout') {
    if (n < t.hunt) return toast('Blackout unlocks when the head start ends');
    const ev = { k: 'blackout', eid: rid(10), by: S.me, at: n, round: rd };
    pwSpend('blackout'); pub('e', ev, false); onEvent(ev);
  } else if (k === 'quick') {
    if (n < t.hunt) return toast('Quick ping unlocks when the head start ends');
    const i = pingIdx(n) + 1, next = t.pings[i];
    if (next == null) return toast('There are no more pings this hunt');
    if (S.quick[i]) return toast('The next ping is already coming early');
    if (next - n <= QUICK_WARN + 5000) return toast('The next ping is almost here already');
    const tm = Math.max(n + QUICK_WARN, next - MIN), mine = (S.players[S.me]?.qp || []).filter(q => q.round === rd);
    const ev = { k: 'quick', eid: rid(10), by: S.me, i, tm, at: n, round: rd };
    pwSpend('quick', { qp: [...mine, { i, tm, round: rd }] }); pub('e', ev, false); onEvent(ev);
  }
  render();
}
function placeDecoy(pt) {
  const n = now(), t = T(), kNext = n < t.hunt ? 0 : pingIdx(n) + 1;
  S.picking = null;
  pwSpend('decoy', { dk: kNext, dr: S.room.round, dpos: pt });
  toast('Decoy set. Your next ping will show that spot.'); say('Decoy set.');
  render();
}
/* proof-of-tag: how far apart are we, and is that close enough? */
function tagGap(id) {
  const R = S.room.settings.range | 0; if (!R) return null;
  const p = S.players[id];
  if (!S.loc) return { ok: false, why: 'waiting for your GPS' };
  if (!p?.loc || !fresh(p)) return { ok: true, why: 'can\u2019t check distance' };
  const d = dist([S.loc.lat, S.loc.lng], [p.loc.lat, p.loc.lng]);
  const allow = R + Math.min(40, ((S.loc.acc || 20) + (p.loc.acc || 20)) / 2);
  return { ok: d <= allow, d, why: Math.round(d) + ' m away' };
}
function inRange(id) {   // checked only when you confirm, and without saying how far, so the list can't be used to find people
  const g = tagGap(id);
  if (!g || g.ok) return true;
  toast(!S.loc ? 'Waiting for your GPS. Try again in a moment.' : `Too far apart to count. You need to be within ${S.room.settings.range} m.`);
  return false;
}
const center = () => isPoly() ? centroid(S.room.settings.poly) : (S.room?.settings?.center || (S.loc ? [S.loc.lat, S.loc.lng] : null));
const outside = pos => {
  if (isPoly()) return !inPoly(pos, zonePolyAt(now()));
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
  if (S.scoutUntil > n && my === 'r' && live && (isAsn() ? p.id === hunterOf(S.me) : their === 'h')) return { kind: 'live', pos: live, scout: true };
  if (isAsn()) {
    if (p.id !== targetOf(S.me) || n < T().hunt) return null;
    if (live && outside(live)) return { kind: 'live', pos: live, out: true };
    return p.pr === r.round && p.pl ? { kind: 'ping', pos: p.pl, age: n - p.pt, fog: p.pfk === p.pk ? SMOKE_R : 0, ghost: p.pgk != null && p.pgk === p.pk, pos2: p.p2k === p.pk ? p.p2 : null } : null;
  }
  if (my === their) return my === 'r' && mode().squads && squadOf(p.id) !== squadOf(S.me) ? null : live && { kind: 'live', pos: live };
  if (n < T().hunt) return null;
  if (my === 'h' && live && outside(live)) return { kind: 'live', pos: live, out: true };
  if ((my === 'h') || (my === 'r' && mode().twoWay)) {
    if (p.pr === r.round && p.pl) return { kind: 'ping', pos: p.pl, age: n - p.pt, fog: their === 'r' ? Math.max(mode().fog || 0, p.pfk === p.pk ? SMOKE_R : 0) : 0, ghost: p.pgk != null && p.pgk === p.pk, pos2: their === 'r' && p.p2k === p.pk ? p.p2 : null };
  }
  return null;
}

/* ---------- location ---------- */
function startLocation() {
  if (S.watch != null) return;
  if (!('geolocation' in navigator)) { S.locErr = 'This browser can\u2019t share your location.'; return; }
  S.watch = navigator.geolocation.watchPosition(pos => {
    const c = pos.coords, prev = S.loc;
    S.locErr = null;
    const f = smoothFix(c);
    if (!f) { render(); return; }   // a sudden bad reading: keep the last good spot
    S.loc = { lat: +f.lat.toFixed(7), lng: +f.lng.toFixed(7), acc: Math.round(c.accuracy), t: now() };
    const moved = !prev || dist([prev.lat, prev.lng], [S.loc.lat, S.loc.lng]) > 6;
    const gap = calmPhase() ? 10000 : 2500;   // battery: send moves less often in the lobby and during the head start
    if ((moved && now() - S.lastPub > gap) || now() - S.lastPub > 10000) pubMe({});
    else if (moved && !S.locT) S.locT = setTimeout(() => { S.locT = null; pubMe({}); }, Math.max(200, gap + 100 - (now() - S.lastPub)));   // send the move as soon as allowed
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
function calmPhase() {
  const r = S.room; if (!r) return true;
  return r.phase === 'lobby' || (r.phase === 'live' && !!r.startAt && now() < T().hunt);
}
/* GPS smoothing: small wobbles inside the reported accuracy are averaged out (a simple Kalman filter),
   real moves snap straight through, and a sudden much worse reading is ignored for up to 20 s */
function smoothFix(c) {
  const t = now(), acc = Math.max(3, c.accuracy || 30), z = [c.latitude, c.longitude], f = S.kf;
  const fresh = () => (S.kf = { lat: z[0], lng: z[1], P: acc * acc, t, acc });
  if (!f || t - f.t > 60000) return fresh();
  if (acc > 40 && acc > 3 * f.acc && t - f.t < 20000) return null;
  if (dist([f.lat, f.lng], z) > acc) return fresh();
  const dt = Math.max(.2, (t - f.t) / 1000), P = f.P + (6 * dt) ** 2, K = P / (P + acc * acc);
  return (S.kf = { lat: f.lat + K * (z[0] - f.lat), lng: f.lng + K * (z[1] - f.lng), P: (1 - K) * P, t, acc: Math.min(acc, Math.sqrt(P)) });
}

/* ---------- sound, toast, modal, wake lock ---------- */
let actx = null;
addEventListener('pointerdown', () => { if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} } else if (actx.state === 'suspended') actx.resume(); }, { capture: true });
/* sound effects: small synthesized sounds, no audio files. The Sounds switch mutes them (vibration stays on) */
const soundOn = () => LS.get('prowl.sound', true);
function tone(f, t0, dur, { type = 'triangle', vol = .12, f2 = null, attack = .008 } = {}) {
  const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime + t0;
  o.type = type; o.frequency.setValueAtTime(f, t); if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
  g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur + .05);
}
function hiss(t0, dur, fa, fb, vol) {
  const len = Math.ceil(actx.sampleRate * dur), buf = actx.createBuffer(1, len, actx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const src = actx.createBufferSource(), bp = actx.createBiquadFilter(), g = actx.createGain(), t = actx.currentTime + t0;
  src.buffer = buf; bp.type = 'bandpass'; bp.Q.value = 1.2; bp.frequency.setValueAtTime(fa, t); bp.frequency.exponentialRampToValueAtTime(fb, t + dur);
  g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + dur * .3); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
  src.connect(bp).connect(g).connect(actx.destination); src.start(t); src.stop(t + dur);
}
const SFX = {
  ping: () => { tone(1318, 0, .5, { type: 'sine', vol: .16 }); tone(1975, .09, .6, { type: 'sine', vol: .08 }); },
  radar: () => { tone(500, 0, .7, { type: 'sine', vol: .14, f2: 1500 }); tone(1500, .6, .45, { type: 'sine', vol: .1 }); },
  tick: () => tone(880, 0, .1, { vol: .12 }),
  count: () => tone(660, 0, .18, { vol: .16 }),
  go: () => { tone(784, 0, .45, { vol: .13 }); tone(1175, 0, .5, { vol: .1 }); tone(1568, .05, .6, { type: 'sine', vol: .08 }); },
  catch: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, i * .08, .32, { vol: .12 })),
  out: () => { tone(660, 0, .18, { vol: .1 }); tone(523, .12, .32, { vol: .1 }); },
  caught: () => { tone(440, 0, .7, { type: 'sawtooth', vol: .05, f2: 150 }); tone(220, .05, .75, { vol: .12, f2: 90 }); },
  power: () => { hiss(0, .4, 400, 3200, .14); tone(880, .05, .28, { type: 'sine', vol: .06, f2: 1760 }); },
  cp: () => { tone(784, 0, .22, { vol: .13 }); tone(1175, .1, .45, { vol: .13 }); },
  cpOther: () => { tone(523, 0, .2, { vol: .1 }); tone(659, .1, .32, { vol: .1 }); },
  alarm: () => [0, .18, .36].forEach(t => tone(988, t, .13, { type: 'square', vol: .05 })),
  warn: () => { tone(220, 0, .18, { type: 'square', vol: .05 }); tone(220, .25, .18, { type: 'square', vol: .05 }); },
  blackout: () => { tone(300, 0, .9, { type: 'sawtooth', vol: .05, f2: 60 }); hiss(0, .7, 2500, 200, .1); },
  ghost: () => tone(700, 0, .6, { type: 'sine', vol: .1, f2: 350 }),
  win: () => [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, i * .1, .5, { vol: .11 })),
  lose: () => [392, 330, 262].forEach((f, i) => tone(f, i * .17, .5, { vol: .11 })),
};
const VIB = { ping: 200, radar: [100, 60, 100], caught: [300, 100, 300], catch: [60, 40, 60, 40, 120], alarm: [120, 80, 120, 80, 120], warn: [150, 100, 150], go: 300, count: 60, tick: 40, power: 60, cp: 120, cpOther: 60, out: 100, blackout: 400, ghost: 80, win: [80, 60, 80, 60, 200], lose: 300 };
function sfx(name) {
  try { navigator.vibrate?.(VIB[name] || 100); } catch {}
  if (!actx || !soundOn()) return;
  try { if (actx.state === 'suspended') actx.resume(); SFX[name]?.(); } catch {}
}
function setSound(on) { LS.set('prowl.sound', on); toast(on ? 'Sounds on' : 'Sounds off'); if (on) sfx('tick'); render(); }
/* celebrations and map ripples */
const calmMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function confetti() {
  if (calmMotion()) return;
  const box = document.createElement('div'), cols = ['#ffd400', '#ff4f2b', '#2fc4ff', '#3ddc84', '#ffffff'];
  box.className = 'confetti';
  for (let i = 0; i < 70; i++) {
    const p = document.createElement('i');
    p.style.cssText = `left:${Math.random() * 100}%;background:${cols[i % 5]};--dx:${Math.round((Math.random() - .5) * 180)}px;--rot:${Math.round(Math.random() * 900 - 450)}deg;animation-delay:${(Math.random() * .3).toFixed(2)}s;animation-duration:${(1.7 + Math.random() * 1.3).toFixed(2)}s;width:${6 + Math.round(Math.random() * 6)}px;height:${8 + Math.round(Math.random() * 8)}px`;
    box.append(p);
  }
  document.body.append(box); setTimeout(() => box.remove(), 3600);
}
function ripple(pos, role) {
  if (calmMotion()) return;
  const m = L.marker(pos, { icon: L.divIcon({ className: 'ripw', html: `<i class="ripple ${role}"></i><i class="ripple ${role} r2"></i>`, iconSize: [34, 34], iconAnchor: [17, 17] }), interactive: false, keyboard: false, zIndexOffset: -200 }).addTo(map);
  setTimeout(() => m.remove(), 2000);
}
function beep(freq = 660, dur = .18) {
  try { navigator.vibrate?.(dur * 1000); } catch {}
  if (!actx || !soundOn()) return;
  const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
  o.type = 'square'; o.frequency.value = freq; g.gain.setValueAtTime(.08, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur);
}
/* spoken announcements (per phone; uses the iPhone's built-in voice) */
const voiceOn = () => LS.get('prowl.voice', true);
let voiceReady = false;
function say(text) {
  if (!voiceOn() || !('speechSynthesis' in window)) return;
  try { const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; u.lang = 'en-US'; speechSynthesis.speak(u); } catch {}
}
addEventListener('pointerdown', () => {   // iOS only lets a page speak after a tap: say nothing once to unlock it
  if (voiceReady || !('speechSynthesis' in window)) return;
  voiceReady = true; try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch {}
}, { capture: true });
function setVoice(on) { LS.set('prowl.voice', on); render(); toast(on ? 'Voice announcements on' : 'Voice announcements off'); if (on) say('Voice on'); }
let toastT;
function toast(msg, cls = '') {
  const el = $('#toast'); el.textContent = msg; el.className = 'show ' + cls;
  clearTimeout(toastT); toastT = setTimeout(() => { el.className = cls; }, 3800);
}
function modal({ title, body = '', actions = [] }) {
  $('#m-title').textContent = title; $('#m-body').innerHTML = body; $('#m-body').onclick = null;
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
let tiles = null, tileFails = 0, tileOk = false;
const OSM_ATT = '\u00a9 <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
function setTiles() {
  if (!TILES) return;
  const osm = S.tileFallback, url = osm ? TILES.osm : sunOn() ? TILES.sun : TILES.dark;
  if (tiles && tiles._url === url) return;
  if (tiles) tiles.remove();
  tileFails = 0; tileOk = false;
  tiles = L.tileLayer(url, { maxZoom: 19, subdomains: 'abcd', detectRetina: false, attribution: OSM_ATT + (osm ? '' : ' \u00a9 <a href="https://carto.com/attributions">CARTO</a>') }).addTo(map);
  tiles.on('tileload', () => { tileOk = true; });
  tiles.on('tileerror', () => { if (!tileOk && !S.tileFallback && ++tileFails >= 6) { S.tileFallback = true; setTiles(); } });   // map style blocked or down: use plain OSM
  document.body.classList.toggle('osmtiles', !!osm);
}
function setSun(on) {
  LS.set('prowl.sun', on);
  document.body.classList.toggle('sun', on);
  document.querySelector('meta[name=theme-color]').content = on ? '#f4f2ec' : '#0f1113';
  setTiles(); toast(on ? 'Sunlight mode on' : 'Sunlight mode off'); render();
}
document.body.classList.toggle('sun', sunOn());
if (sunOn()) document.querySelector('meta[name=theme-color]').content = '#f4f2ec';
setTiles();
const zoneMask = L.polygon([], { stroke: false, fillColor: '#000', fillOpacity: .42, interactive: false }).addTo(map);
const zoneNow = L.circle([0, 0], { radius: 1, color: '#ffd400', weight: 3, fill: false, interactive: false });
const zoneNext = L.circle([0, 0], { radius: 1, color: '#ffd400', weight: 2, dashArray: '6 8', opacity: .7, fill: false, interactive: false });
const zonePolyNow = L.polygon([], { color: '#ffd400', weight: 3, fill: false, interactive: false });
const zonePolyNext = L.polygon([], { color: '#ffd400', weight: 2, dashArray: '6 8', opacity: .7, fill: false, interactive: false });
const fogs = {};
map.on('click', e => {
  const pt = [+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)];
  if (S.view === 'edit') {
    if (S.editShape === 'draw' || S.editShape === 'final') { S.draft.push(pt); render(); }
    if (S.editShape === 'cps') { if (S.draft.length >= CP_MAX) toast(`Up to ${CP_MAX} checkpoints`); else { S.draft.push(pt); render(); } }
    return;
  }
  if (S.view === 'game' && S.picking?.k === 'decoy') return placeDecoy(pt);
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
    if (shape === 'final' && isPoly()) fitPts(S.room.settings.poly, 140, 190, 18, 1.15);
    else if (S.draft.length >= 2) fitPts(S.draft, 140, 190, 18, 1.7);   // leave room to drag corners outward and to turn the map
    else { const c = S.loc ? [S.loc.lat, S.loc.lng] : center(); if (c) map.setView(c, Math.max(map.getZoom(), 16)); }
  }, 80);
}
function closeEditor() { S.editing = false; edLine.remove(); edMk.forEach(m => m.remove()); edMk = []; render(); }
function drawEdit() {
  const d = S.draft, cps = S.editShape === 'cps', fin = S.editShape === 'final', draw = S.editShape === 'draw' || cps || fin;
  if (cps) edLine.remove(); else edLine.setLatLngs(d).addTo(map);
  if (edMk.length !== d.length) {
    edMk.forEach(m => m.remove());
    edMk = d.map((p, i) => {
      const m = L.marker(p, { draggable: true, keyboard: false, icon: L.divIcon({ className: cps ? 'vtx cpv' : 'vtx', html: `<i>${cps ? i + 1 : ''}</i>`, iconSize: [30, 30], iconAnchor: [15, 15] }) }).addTo(map);
      m.on('drag', e => { S.sqFollow = false; const ll = e.target.getLatLng(); S.draft[i] = [+ll.lat.toFixed(6), +ll.lng.toFixed(6)]; edLine.setLatLngs(S.draft); });
      return m;
    });
  } else edMk.forEach((m, i) => m.setLatLng(d[i]));
  $('#e-title').textContent = cps ? 'Place checkpoints' : fin ? 'Draw the final zone' : draw ? 'Draw your border' : 'Adjust your square';
  $('#e-hint').textContent = fin
    ? (d.length < 3 ? `Tap inside the yellow border to drop corners where the game should end up (${d.length} so far, need at least 3).` : `${d.length} corners. Drag them to where the zone should finish, or Clear and tap your own. Keep it inside the border.`)
    : cps
    ? (d.length ? `${d.length} checkpoint${d.length === 1 ? '' : 's'}. Tap to add more (3 to 6 works well), drag to move. Keep them inside the zone.` : 'Tap the map to drop checkpoints inside your zone. Runners have to reach every one.')
    : draw
    ? (d.length < 3 ? `Tap the map to drop corners around your play area (${d.length} so far, need at least 3).` : `${d.length} corners. Tap to add more, or drag any corner to move it.`)
    : S.sqFollow ? 'Turn the map with the slider so the streets run straight up. The square turns with it. Then drag corners to fine-tune.'
    : 'Drag the corners to line the border up with streets, fences or paths.';
  $('#e-undo').hidden = !draw; $('#e-clear').hidden = !draw;
  $('#e-undo').disabled = !d.length; $('#e-clear').disabled = !d.length;
  $('#e-save').disabled = d.length < (cps ? 1 : 3);
}
function circlePts(c, r) {
  const pts = [], k = 111320, cos = Math.cos(c[0] * Math.PI / 180);
  for (let i = 0; i < 72; i++) { const a = i / 72 * 2 * Math.PI; pts.push([c[0] + r * Math.cos(a) / k, c[1] + r * Math.sin(a) / (k * cos)]); }
  return pts;
}
function drawZone() {
  const r = S.room, c = r && center();
  if (!c || S.view === 'home' || S.view === 'wait' || (S.view === 'edit' && S.editShape !== 'cps' && S.editShape !== 'final')) { zoneMask.setLatLngs([]); zoneNow.remove(); zoneNext.remove(); zonePolyNow.remove(); zonePolyNext.remove(); return; }
  const world = [[85, -180], [85, 180], [-85, 180], [-85, -180]], n = S.replay ? S.room.startAt + S.replay.t : now();
  if (isPoly()) {
    zoneNow.remove(); zoneNext.remove();
    const cur = zonePolyAt(n), editing = S.view === 'edit';
    zoneMask.setLatLngs([world, cur]);
    zonePolyNow.setLatLngs(cur).addTo(map);
    const shrinks = r.phase === 'lobby' ? (drawnFinal() || finF() < 1) : nextShrink(n) > shrinkAt(n) + .0001 && (drawnFinal() || finF() < 1);
    if (shrinks && !editing && !outcome()) zonePolyNext.setLatLngs(nextZonePoly(n)).addTo(map); else zonePolyNext.remove();
    return;
  }
  zonePolyNow.remove(); zonePolyNext.remove();
  const rad = radiusAt(n), nx = r.phase === 'lobby' ? Math.min(r.settings.r1, r.settings.r0) : nextRadius(n);
  zoneMask.setLatLngs([world, circlePts(c, rad)]);
  zoneNow.setLatLng(c).setRadius(rad).addTo(map);
  if (nx < rad - 1 && !outcome()) zoneNext.setLatLng(c).setRadius(nx).addTo(map); else zoneNext.remove();
}
function drawPlayers() {
  const show = !S.replay && (S.view === 'lobby' || S.view === 'edit' || S.view === 'game' || S.view === 'over');
  const list = show ? (S.room?.phase === 'lobby' ? lobbyPlayers() : gamePlayers()) : [];
  const keep = new Set();
  for (const p of list) {
    const v = seen(p); if (!v) continue;
    keep.add(p.id);
    const role = roleOf(p.id);
    const cls = ['pin', role, v.kind === 'me' ? 'me' : '', v.kind === 'ping' ? 'ping' : '', v.out ? 'out' : ''].join(' ') + (role === 'r' ? tcls(p.id) : '');
    const label = v.kind === 'me' ? 'You' : v.kind === 'ping' ? `${p.name} \u00b7 ${ago(v.age)}${v.ghost ? ' \u00b7 ghosted' : ''}` : v.scout ? `${p.name} \u00b7 scouted` : v.out ? `${p.name} \u00b7 outside zone` : p.name;
    const html = `<div class="${cls}">${esc(initials(p.name))}<span class="plabel">${esc(label)}</span></div>`;
    const spots = [[p.id, v.pos]]; if (v.pos2) spots.push([p.id + '~2', v.pos2]);   // Double ping: two identical pins
    for (const [key, pos] of spots) {
      keep.add(key);
      let m = S.mk[key];
      if (!m) { m = S.mk[key] = L.marker(pos, { icon: L.divIcon({ className: 'pinw', html, iconSize: [34, 34], iconAnchor: [17, 17] }), zIndexOffset: v.kind === 'me' ? 1000 : 0, keyboard: false }).addTo(map); m._h = html; }
      else { m.setLatLng(pos); if (m._h !== html) { m.setIcon(L.divIcon({ className: 'pinw', html, iconSize: [34, 34], iconAnchor: [17, 17] })); m._h = html; } }
      if (v.kind === 'ping' && m._rip !== p.pt) { if (v.age < 4000 && S.view === 'game') ripple(pos, role); m._rip = p.pt; }
      if (v.fog) { (fogs[key] ||= L.circle(pos, { radius: v.fog, color: '#2fc4ff', weight: 2, dashArray: '4 6', fillOpacity: .12, interactive: false }).addTo(map)).setLatLng(pos).setRadius(v.fog); }
      else if (fogs[key]) { fogs[key].remove(); delete fogs[key]; }
    }
  }
  for (const id of Object.keys(S.mk)) if (!keep.has(id)) { S.mk[id].remove(); delete S.mk[id]; }
  for (const id of Object.keys(fogs)) if (!keep.has(id)) { fogs[id].remove(); delete fogs[id]; }
}
const cpMk = [];
function drawCps() {
  const r = S.room, list = r && mode().cps && ['lobby', 'game', 'over'].includes(S.view) ? (r.settings.cps || []) : [];
  while (cpMk.length > list.length) cpMk.pop().remove();
  list.forEach((c, i) => {
    const got = S.cpd[i] && (!S.replay || S.cpd[i].at <= S.room.startAt + S.replay.t) ? S.cpd[i] : null, holding = S.hold[i];
    const html = `<div class="cp${got ? ' got' : ''}${holding ? ' hold' : ''}">${got ? '\u2713' : i + 1}<span class="plabel">${got ? esc(got.by === S.me ? 'You' : nameOf(got.by)) : 'Checkpoint ' + (i + 1)}</span></div>`;
    if (!cpMk[i]) { cpMk[i] = L.marker(c, { icon: L.divIcon({ className: 'pinw', html, iconSize: [36, 36], iconAnchor: [18, 18] }), keyboard: false, interactive: false, zIndexOffset: -100 }).addTo(map); cpMk[i]._h = html; }
    else { cpMk[i].setLatLng(c); if (cpMk[i]._h !== html) { cpMk[i].setIcon(L.divIcon({ className: 'pinw', html, iconSize: [36, 36], iconAnchor: [18, 18] })); cpMk[i]._h = html; } }
  });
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
  fitPts(isPoly() ? zonePolyAt(now()) : circlePts(c, radiusAt(now())), top, bottom);
}

/* ---------- replay ---------- */
const rpLayer = L.layerGroup();
function openReplay() {
  const r = S.room, o = outcome();
  const ids = Object.keys(r.roles || {}).filter(id => trackOf(id)?.p.length);
  if (!ids.length) return toast('No paths were recorded this round');
  const len = Math.max(1000, (o?.at || now()) - r.startAt);
  const R = S.replay = { t: 0, len, play: true, speed: 1, last: performance.now(), lines: {}, dots: {}, xs: [] };
  rpLayer.clearLayers().addTo(map);
  const css = getComputedStyle(document.documentElement), col = id => {
    if (r.roles[id] === 'h') return css.getPropertyValue('--h').trim();
    const n = mode().squads ? squadOf(id) : null; return n != null ? css.getPropertyValue('--t' + n).trim() || '#2fc4ff' : css.getPropertyValue('--r').trim();
  };
  for (const id of ids) {
    const tr = trackOf(id), all = tr.p.map(q => [q[1] / 1e5, q[2] / 1e5]);
    L.polyline(all, { color: col(id), weight: 2, opacity: .25, interactive: false }).addTo(rpLayer);
    R.lines[id] = L.polyline([], { color: col(id), weight: 4, opacity: .9, interactive: false }).addTo(rpLayer);
    const role = r.roles[id], html = `<div class="pin ${role}${role === 'r' ? tcls(id) : ''}">${esc(initials(nameOf(id)))}<span class="plabel">${esc(nameOf(id))}</span></div>`;
    R.dots[id] = L.marker(all[0], { icon: L.divIcon({ className: 'pinw', html, iconSize: [34, 34], iconAnchor: [17, 17] }), keyboard: false, interactive: false });
  }
  for (const [id, c] of Object.entries(S.caught)) {
    const tr = trackOf(id), pos = tr && posAt(tr, c.at - r.startAt);
    if (pos) R.xs.push({ at: c.at - r.startAt, m: L.marker(pos, { icon: L.divIcon({ className: 'pinw', html: `<div class="rpx">\u2715<span class="plabel">${esc(nameOf(id))} caught</span></div>`, iconSize: [28, 28], iconAnchor: [14, 14] }), keyboard: false, interactive: false }) });
  }
  $('#rp-legend').innerHTML = ids.map(id => `<span><i style="background:${col(id)}"></i>${esc(nameOf(id))}</span>`).join('');
  render();
  setTimeout(() => { map.invalidateSize(); const pts = ids.flatMap(id => trackOf(id).p.map(q => [q[1] / 1e5, q[2] / 1e5])); fitPts(pts, 90, 150); }, 60);
  requestAnimationFrame(rpLoop);
}
function rpLoop(ts) {
  const R = S.replay; if (!R || !R.play) return;
  R.t = Math.min(R.len, R.t + (ts - R.last) * R.speed * R.len / 40000);   // the whole hunt plays in about 40 s at 1x
  R.last = ts;
  if (R.t >= R.len) R.play = false;
  draw();
  if (R.play) requestAnimationFrame(rpLoop);
}
function drawReplay() {
  const R = S.replay, r = S.room, t = T();
  for (const id of Object.keys(R.dots)) {
    const tr = trackOf(id), sec = R.t / 1000, pos = posAt(tr, R.t);
    R.lines[id].setLatLngs(tr.p.filter(q => q[0] <= sec).map(q => [q[1] / 1e5, q[2] / 1e5]).concat(pos ? [pos] : []));
    const c = S.caught[id], gone = c && !mode().convert && c.at - r.startAt < R.t;
    if (pos && !gone) { R.dots[id].setLatLng(pos); if (!rpLayer.hasLayer(R.dots[id])) R.dots[id].addTo(rpLayer); }
    else if (rpLayer.hasLayer(R.dots[id])) R.dots[id].remove();
  }
  for (const x of R.xs) { if (x.at <= R.t) { if (!rpLayer.hasLayer(x.m)) x.m.addTo(rpLayer); } else if (rpLayer.hasLayer(x.m)) x.m.remove(); }
  const abs = r.startAt + R.t;
  $('#rp-time').textContent = abs < t.hunt ? 'Head start ' + fmt(abs - r.startAt) : fmt(abs - t.hunt) + ' into the hunt';
  $('#rp-play').textContent = R.play ? 'Pause' : R.t >= R.len ? 'Replay' : 'Play';
  $('#rp-speed').textContent = R.speed + 'x';
  const sl = $('#rp-slider'); if (document.activeElement !== sl || R.play) sl.value = Math.round(R.t / R.len * 1000);
}
function closeReplay() {
  if (!S.replay) return;
  S.replay = null; rpLayer.clearLayers(); rpLayer.remove();
  render(); setTimeout(fitZone, 60);
}

/* ---------- rendering ---------- */
let rq = false;
function render() { if (!rq) { rq = true; requestAnimationFrame(() => { rq = false; draw(); }); } }
function pickView() {
  if (!S.code) return 'home';
  if (!S.room) return 'wait';
  if (S.room.phase === 'lobby') return S.editing && isHost() ? 'edit' : S.setOpen ? 'settings' : 'lobby';
  return outcome() ? 'over' : 'game';
}
function draw() {
  const v = pickView();
  if (v !== S.view) {
    S.view = v; document.body.dataset.view = v;
    for (const id of ['home', 'wait', 'lobby', 'settings', 'edit', 'game', 'over']) $('#' + id).hidden = id !== v;
    $('#l-top').hidden = v !== 'lobby';
    if (v !== 'lobby' && $('#m-load')) closeModal();
    if (v === 'game' || v === 'over' || v === 'home') S.setOpen = false;
    $('#l-north').hidden = v !== 'lobby';
    if (v !== 'edit' && edMk.length) { edLine.remove(); edMk.forEach(m => m.remove()); edMk = []; S.editing = false; }
    if (v !== 'edit') setTimeout(() => { map.invalidateSize(); if (v === 'game' || v === 'over' || (v === 'lobby' && center())) fitZone(); }, 60);
    keepAwake(v === 'game');
    if (v === 'over') stopLocation(); else if (S.key && v !== 'home') startLocation();   // battery: no GPS on the results screen
  }
  if (S.pocket && v !== 'game') pocket(false);
  if (v !== 'game') { $('#count').hidden = true; $('#black').hidden = true; }
  if (v === 'home') drawHome();
  if (v === 'lobby' || v === 'settings') drawLobby();
  if (v === 'settings') drawSettings();
  if (v === 'edit') drawEdit();
  if (v === 'game') drawGame();
  if (v === 'over') { drawOver(); recordStats(); }
  if (S.replay && v !== 'over') closeReplay();
  $('#over').hidden = v !== 'over' || !!S.replay;
  $('#replay').hidden = !S.replay;
  if (S.replay) drawReplay();
  if (S.pocket && v === 'game') return;   // battery: the screen is black, skip the map
  drawZone(); drawPlayers(); drawCps(); syncCompass();
}
function drawHome() {
  const inst = $('#h-install');
  inst.hidden = !!(navigator.standalone || matchMedia('(display-mode: standalone)').matches);
  const last = lastHunt();
  $('#h-rejoin').hidden = !last;
  if (last) $('#h-rejoin').textContent = 'Rejoin hunt ' + last;
}
function playerRow(p, extra) {
  const role = roleOf(p.id);
  const tags = (p.id === S.me ? '<span class="tag">you</span>' : '') + (S.room?.host === p.id ? '<span class="tag">host</span>' : '');
  return `<li><div class="av ${role}${role === 'r' ? tcls(p.id) : ''}">${esc(initials(p.name))}</div><div class="pinfo"><b>${esc(p.name)}${tags}</b>${extra}</div></li>`;
}
function zoneSummary(s) {
  const shape = s.shape || 'circle';
  if (shape === 'circle') return ['Zone \u00b7 circle', mLabel(s.r0).replace(/ m$/, '') + '\u2192' + mLabel(s.r1)];
  const fin = s.fin === -1 ? ' \u2192 drawn' : s.fin === 1 ? '' : ' \u2192 ' + Math.round(s.fin * 100) + '%';
  if (shape === 'square') return ['Zone \u00b7 square', mLabel(s.sq || 600) + fin];
  return ['Zone \u00b7 drawn', isPoly() ? s.poly.length + ' corners' + fin : 'Not drawn yet'];
}
function loadHtml() {
  const pw = pwSet();
  if (!pw.on) return '<p class="sdesc">The host turned power-ups off.</p>';
  const sides = mode().assassin ? [['a', 'Pick 2 powers']] : [['r', 'When you\u2019re a runner, pick 2'], ['h', 'When you\u2019re a hunter, pick 2']];
  return `<p class="sdesc">${mode().assassin ? 'Choose the two you\u2019ll take into the hunt.' : 'Choose two for each side. You get the ones for whichever side you\u2019re on, even if you switch.'}</p>` + sides.map(([sd, lab]) => {
    const { pick, allowed } = loadoutFor(sd);
    if (!allowed.length) return `<div class="lbl">${lab.replace(/, pick 2/, '')}</div><p class="sdesc">The host turned these off.</p>`;
    return `<div class="lbl">${allowed.length <= 2 ? lab.replace(/, pick 2|Pick 2 powers/, ', you get') : lab}</div><div class="pgrid">${allowed.map(k => powCard(k, pick.includes(k), `data-load="${sd}:${k}"`)).join('')}</div>`;
  }).join('');
}
function powCard(k, on, attr) {
  const P = POWERS[k];
  return `<button class="pcard ${on ? 'on' : ''}" ${attr} aria-pressed="${on}"><i class="chk"></i><span class="top"><span class="pi ${P.side}">${ico(POW_IC[k])}</span><b>${P.name}</b></span><span class="d">${POW_SHORT[k]}</span></button>`;
}
function openLoadout() {
  modal({ title: 'Your powers', body: `<div id="m-load">${loadHtml()}</div>`, actions: [{ label: 'Done', cls: 'btn primary' }] });
  $('#m-body').onclick = e => {
    const b = e.target.closest('[data-load]'); if (!b) return;
    const [sd, k] = b.dataset.load.split(':'); pickPower(sd, k);
    const m = $('#m-load'); if (m) m.innerHTML = m._h = loadHtml();
  };
}
function openSettings(tab) {
  S.setOpen = true; render();
  setTimeout(() => goTab(tab || 'mode', true), 30);
}
function closeSettings() { S.setOpen = false; render(); }
function goTab(tab, jump) {
  const body = $('#s-body'), pane = body.querySelector(`[data-pane="${tab}"]`); if (!pane) return;
  S.tabPin = { tab, until: now() + 900 };
  body.scrollTo({ top: tab === 'mode' ? 0 : pane.offsetTop - 8, behavior: jump ? 'auto' : 'smooth' });
  markTab(tab);
}
function markTab(tab) { for (const b of document.querySelectorAll('#s-tabs [data-tab]')) b.classList.toggle('a', b.dataset.tab === tab); }
function spyTabs() {
  if (S.tabPin && now() < S.tabPin.until) return markTab(S.tabPin.tab);
  const body = $('#s-body'); let cur = 'mode';
  for (const p of body.querySelectorAll('[data-pane]')) if (p.offsetTop - 60 <= body.scrollTop) cur = p.dataset.pane;
  if (body.scrollTop + body.clientHeight >= body.scrollHeight - 4 && S.tabPin) cur = S.tabPin.tab;
  markTab(cur);
}
function drawLobby() {
  const r = S.room, host = isHost(), ps = lobbyPlayers(), s = r.settings, M = mode(), pw = pwSet();
  $('#l-code').textContent = S.code;
  const others = ps.filter(p => p.id !== r.host), nReady = others.filter(p => p.ready === r.round).length;
  $('#l-count').textContent = ps.length + (others.length ? ` \u00b7 ${nReady} of ${others.length} ready` : '');
  const meReady = S.players[S.me]?.ready === r.round;
  $('#l-ready').textContent = meReady ? 'Ready \u2713  (tap to undo)' : 'I\u2019m ready';
  $('#l-ready').className = 'btn big ' + (meReady ? 'readyon' : 'primary'); $('#l-ready').hidden = host;
  $('#l-voice').textContent = 'Voice: ' + (voiceOn() ? 'on' : 'off');
  $('#l-sound').textContent = 'Sounds: ' + (soundOn() ? 'on' : 'off');
  $('#l-sun').textContent = 'Sunlight: ' + (sunOn() ? 'on' : 'off');
  $('#l-locwarn').hidden = !S.locErr; $('#l-locwarn').textContent = S.locErr || '';
  const hostRec = S.players[r.host];
  $('#l-takeover').hidden = host || (hostRec && now() - hostRec.t < 75000 && !hostRec.left);
  // match summary card
  $('#l-micon').innerHTML = ico(MODE_IC[s.mode] || 'i-paw');
  $('#l-mname').textContent = (MODES[s.mode] || MODES.pack).name;
  $('#l-msettings').lastChild.textContent = host ? 'Match settings' : 'View rules';
  const ncp = (s.cps || []).length;
  const extras = [s.frenzy && 'Frenzy', s.range && `Catch ${s.range} m`, M.squads && `${nsq()} squads`, M.cps && `${ncp} checkpoint${ncp === 1 ? '' : 's'}`].filter(Boolean).join(' \u00b7 ') || 'None';
  const tiles = [['Head start', s.head + ' min', 'time'], ['Pings every', s.ping + ' min', 'time'], ['Length', s.dur + ' min', 'time'], [...zoneSummary(s), 'zone'],
    ['Power-ups', pw.on ? pw.uses + (pw.uses === 1 ? ' use each' : ' uses each') : 'Off', 'powers'], ['Extras', extras, 'extras']];
  const sum = tiles.map(([k, v, tab]) => `<button class="st" data-tab="${tab}"><small>${k}</small><b>${esc(v)}</b></button>`).join('');
  if ($('#l-sum')._h !== sum) { $('#l-sum').innerHTML = sum; $('#l-sum')._h = sum; }
  const shape = s.shape || 'circle';
  const zh = shape !== 'circle' && !isPoly() ? (host ? 'Draw the zone border next: Match settings \u203a Zone.' : 'The host is drawing the zone border.')
    : M.cps && !ncp ? (host ? 'Place the checkpoints next: Match settings \u203a Zone.' : 'The host is placing checkpoints.') : '';
  $('#l-zhint').hidden = !zh; $('#l-zhint').textContent = zh;
  // players
  $('#l-players').innerHTML = ps.map(p => {
    const role = roleOf(p.id);
    const rdy = p.id === r.host ? '' : p.ready === r.round ? '<b class="ok">\u2713 Ready</b>' : '<span class="warn-t">Not ready</span>';
    const gps = !p.loc ? '<span class="bad">no location yet</span>' : p.loc.acc > 40 ? `<span class="warn-t">weak GPS (\u00b1${p.loc.acc}\u00a0m)</span>` : `GPS\u00a0\u00b1${p.loc.acc || '?'}\u00a0m`;
    const status = `<span>${rdy}${rdy ? ' \u00b7 ' : ''}${gps}</span>`;
    let chip = M.assassin ? '<span class="chip asn">Assassin</span>'
      : `<div class="seg2" role="group" aria-label="Role for ${esc(p.name)}">${['h', 'r'].map(x => `<button class="${role === x ? 'on ' + x : ''}" data-role="${esc(p.id)}" data-to="${x}" ${host ? '' : 'disabled'} aria-pressed="${role === x}">${x === 'h' ? 'Hunter' : 'Runner'}</button>`).join('')}</div>`;
    if (role === 'r' && M.squads) {
      const n = squadOf(p.id);
      chip = `<button class="chip sq t${n}" data-team="${esc(p.id)}" ${host || p.id === S.me ? '' : 'disabled'} aria-label="Squad for ${esc(p.name)}">${SQUADS[n]}</button>` + chip;
    }
    return playerRow(p, status).replace('</li>', `<div class="chips">${chip}</div></li>`);
  }).join('');
  $('#l-even').hidden = !host || !M.squads;
  $('#l-shuffle').hidden = !host || !!M.assassin;
  $('#l-sqtip').hidden = !M.squads;
  // your powers
  $('#l-loadrow').hidden = !pw.on;
  if (pw.on) {
    const picks = (M.assassin ? ['a'] : ['r', 'h']).flatMap(sd => loadoutFor(sd).pick);
    const ch = picks.map(k => `<span class="pc ${POWERS[k].side}">${ico(POW_IC[k])}${POWERS[k].name}</span>`).join('') || '<span class="mut">None allowed this round</span>';
    if ($('#l-pchips')._h !== ch) { $('#l-pchips').innerHTML = ch; $('#l-pchips')._h = ch; }
  }
  const ml = $('#m-load');
  if (ml && !$('#modal').hidden) { const h = loadHtml(); if (ml._h !== h) { ml.innerHTML = h; ml._h = h; } }
  $('#l-start').hidden = !host; $('#l-wait').hidden = host;
  if (shape === 'circle' && s.r1 >= s.r0) { $('#l-err').hidden = false; $('#l-err').textContent = 'The final zone is as big as the starting zone, so it won\u2019t shrink.'; }
  else if ($('#l-err').dataset.sticky !== '1') $('#l-err').hidden = true;
}
function timeline(s) {
  const fsM = s.frenzy ? Math.max(s.ping, s.dur - Math.min(5, s.dur / 3)) : null, total = s.head + s.dur;
  const reg = []; for (let x = 0; x < (fsM ?? s.dur) - .01; x += s.ping) reg.push(x);
  let nf = 0; if (fsM != null) for (let x = fsM; x < s.dur - .01; x += .5) if (!reg.length || x - reg[reg.length - 1] > .02) nf++;
  const w = m => m / total * 100, pc = m => w(m).toFixed(2) + '%';
  const hw = w(s.head), fw = fsM != null ? w(s.dur - fsM) : 0;
  return `<div class="timeline"><small>HOW THE MATCH PLAYS OUT</small><div class="bar"><div class="b-head" style="width:${pc(s.head)}">${hw >= 20 ? 'Head start' : hw >= 9 ? 'Head' : ''}</div><div class="b-hunt">Hunt</div>${fsM != null ? `<div class="b-fr" style="width:${pc(s.dur - fsM)}">${fw >= 13 ? 'Frenzy' : ''}</div>` : ''}</div>` +
    `<div class="ticks">${reg.map(x => `<i style="left:${pc(s.head + x)}"></i>`).join('')}${fsM != null ? `<b style="left:${pc(s.head + fsM)}"></b>` : ''}</div>` +
    `<div class="legend"><span>Start</span><span><i class="tk"></i> ${reg.length} pings${nf ? ` + ${nf} in the frenzy` : ''}</span><span>${total} min</span></div></div>`;
}
const SHAPE_SVG = {
  circle: '<svg class="ico big" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>',
  square: '<svg class="ico big" viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" rx="1.5" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>',
  draw: '<svg class="ico big" viewBox="0 0 24 24"><path d="M4 8l7-4.5 9 5.5-3 11-10-2.5z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><g fill="currentColor"><circle cx="4" cy="8" r="2"/><circle cx="11" cy="3.5" r="2"/><circle cx="20" cy="9" r="2"/><circle cx="17" cy="20" r="2"/><circle cx="7" cy="17.5" r="2"/></g></svg>',
};
function drawSettings() {
  const r = S.room, s = r.settings, host = isHost(), dis = host ? '' : 'disabled', pw = pwSet(), shape = s.shape || 'circle';
  $('#s-title').textContent = host ? 'Match settings' : 'Match rules';
  $('#l-presets').style.visibility = host ? '' : 'hidden';
  $('#s-note').textContent = host ? 'Changes show up on everyone\u2019s phone right away' : 'Only the host can change these';
  const lbl = t => `<div class="lbl">${t}</div>`;
  const seg = (k, vals, cur, lab = x => x, unit = '') => `<div class="segs${unit ? ' u' : ''}" style="--n:${vals.every(x => String(lab(x)).length <= 3) || vals.length <= 4 ? vals.length : 3}">${vals.map(x => `<button class="opt ${cur === x ? 'on' : ''}" data-set="${k}" data-val="${x}" ${dis}>${lab(x)}</button>`).join('')}${unit ? `<span class="unit">${unit}</span>` : ''}</div>`;
  const sw = (k, on, title, desc) => `<button class="tog" data-set="${k}" data-val="${on ? 0 : 1}" ${dis} role="switch" aria-checked="${!!on}"><span class="tx"><b>${title}</b><span>${desc}</span></span><i class="sw ${on ? 'on' : ''}"></i></button>`;
  const put = (sel, html) => { const el = $(sel); if (el._h !== html) { el.innerHTML = html; el._h = html; } };
  put('#s-mode', `<h3 class="shd">Game mode</h3>` + Object.entries(MODES).map(([k, m]) =>
    `<button class="mdc ${s.mode === k ? 'on' : ''}" data-set="mode" data-val="${k}" ${dis}><span class="mi">${ico(MODE_IC[k])}</span><span class="tx"><b>${m.name}</b><span>${m.desc}</span></span><i class="radio"></i></button>`).join('') +
    (s.mode === 'squads' ? lbl('Number of squads') + seg('nsq', [2, 3, 4], s.nsq ?? DEFAULTS.nsq, x => x + ' squads') : ''));
  put('#s-time', `<h3 class="shd">Time</h3>` + timeline(s) +
    lbl('Head start') + seg('head', OPTS[0].vals, s.head, x => x, 'min') +
    lbl('Ping every') + seg('ping', OPTS[1].vals, s.ping, x => x, 'min') +
    lbl('Hunt length') + seg('dur', OPTS[2].vals, s.dur, x => x, 'min') +
    lbl('Final frenzy') + sw('frenzy', s.frenzy, 'Last 5 minutes go wild', 'Pings every 30 seconds and the zone jumps to its final size'));
  put('#s-zone', `<h3 class="shd">Zone</h3>` + lbl('Shape') + `<div class="shapes">${SHAPES.map(([k, l]) => `<button class="shp ${shape === k ? 'on' : ''}" data-set="shape" data-val="${k}" ${dis}>${SHAPE_SVG[k]}<b>${l}</b></button>`).join('')}</div>` +
    OPTS.filter(o => ['r0', 'r1', 'sq', 'fin'].includes(o.k) && o.shapes.includes(shape)).map(o => lbl(o.label) + seg(o.k, o.vals, s[o.k] ?? DEFAULTS[o.k], o.lab || mLabel)).join(''));
  put('#s-extras', `<h3 class="shd">Extras</h3>` + lbl('Catch range') + `<p class="sdesc">A catch only counts if the two phones are this close.</p>` + seg('range', [0, 20, 35, 50], s.range | 0, x => x ? x + ' m' : 'Off'));
  put('#s-powers', `<h3 class="shd">Power-ups</h3>` + sw('pw.on', pw.on, 'Use power-ups this round', 'Players each pick 2 of the allowed ones') +
    (pw.on ? ['r', 'h'].map(sd => lbl(sd === 'r' ? 'Runner powers allowed' : 'Hunter powers allowed') + `<div class="pgrid">${Object.keys(POWERS).filter(k => POWERS[k].side === sd).map(k => powCard(k, !!pw[k], `data-set="pw.${k}" data-val="toggle" ${dis}`)).join('')}</div>`).join('') +
      lbl('Uses of each power') + seg('pw.uses', [1, 2, 3], pw.uses) : ''));
  // zone + checkpoints rows
  const poly = shape !== 'circle';
  $('#l-zlabel').textContent = poly ? 'Zone border' : 'Zone center';
  $('#l-center').textContent = poly
    ? (isPoly() ? `${s.poly.length} corners, ${polySize(s.poly)}` : (host ? 'Not drawn yet. Tap Draw border.' : 'The host is drawing it'))
    : s.center ? (host ? 'Set. Tap the lobby map to move it.' : 'Set by the host') : (host ? 'Your spot at the start, or tap the lobby map' : 'The host\u2019s spot at the start');
  if (poly && drawnFinal()) $('#l-center').textContent += ` \u00b7 final zone drawn (${Math.round(areaOf(s.fpoly) / areaOf(s.poly) * 100)}% of the area)`;
  $('#l-centerme').hidden = !host || poly;
  $('#l-editzone').hidden = !host || !poly;
  $('#l-editzone').textContent = isPoly() ? 'Edit border' : 'Draw border';
  $('#l-editfinal').hidden = !host || !poly || s.fin !== -1;
  $('#l-cprow').hidden = !mode().cps;
  const ncp = (s.cps || []).length;
  $('#l-cpinfo').textContent = ncp ? `${ncp} placed` : (host ? 'None yet. Tap Place checkpoints.' : 'The host is placing them');
  $('#l-cpedit').hidden = !host;
  spyTabs();
}
function drawGame() {
  const r = S.room, n = now(), t = T(), my = roleOf(S.me), M = mode();
  const roleEl = $('#g-role');
  const mySq = my === 'r' ? squadOf(S.me) : null;
  roleEl.className = 'role ' + my + (mySq != null ? ' t' + mySq : '');
  if (isAsn()) { const tg = targetOf(S.me); roleEl.className = 'role ' + (my === 'r' ? 'h asn' : 'x'); roleEl.innerHTML = my === 'r' ? `<small>Your target</small>${esc(tg ? nameOf(tg) : 'Nobody')}` : '<small>You are</small>Out'; }
  else roleEl.innerHTML = `<small>${mySq != null ? esc(sqName(mySq)) : 'You are'}</small>${my === 'h' ? 'Hunter' : my === 'r' ? 'Runner' : 'Out'}`;
  const pre = n < t.hunt;
  // 3-2-1 countdown overlay
  const cd = t.start - n, cEl = $('#count');
  cEl.hidden = cd <= -1200;
  if (!cEl.hidden) {
    const c = Math.min(3, Math.ceil(cd / 1000)), key = r.round + ':' + (cd > 0 ? c : 'go');
    if (S.cdSaid !== key && (cd > 0 ? cd <= 3000 : cd > -800)) {   // say each number once
      S.cdSaid = key;
      if (cd > 0) { say(String(c)); sfx('count'); } else { say(my === 'h' ? 'Go. Hunters, stay put.' : my === 'r' ? 'Go! Run!' : 'Go!'); sfx('go'); }
    }
    setTimeout(render, 150);   // redraw quickly while the countdown is up
    const cn = $('#count-n'), ct = String(cd > 0 ? c : 'Go!');
    if (cn.textContent !== ct) { cn.textContent = ct; cn.classList.remove('pop'); void cn.offsetWidth; cn.classList.add('pop'); }
    $('#count-s').textContent = isAsn() ? (my === 'r' ? `Your target is ${nameOf(targetOf(S.me))}. Someone is hunting you too.` : '') : my === 'h' ? 'You\u2019re a hunter. Stay put during the head start.' : my === 'r' ? 'You\u2019re a runner. Get ready to run.' : '';
  }
  $('#g-voice').textContent = 'Voice: ' + (voiceOn() ? 'on' : 'off');
  $('#g-sound').textContent = 'Sounds: ' + (soundOn() ? 'on' : 'off');
  $('#g-sun').textContent = 'Sunlight: ' + (sunOn() ? 'on' : 'off');
  const blind = S.blackUntil > n && my !== 'x';
  $('#black').hidden = !blind;
  if (blind) $('#black-t').textContent = fmt(S.blackUntil - n);
  $('#g-phase').textContent = pre ? (my === 'h' ? 'Released in' : 'Head start') : 'Hunt ends in';
  $('#g-time').textContent = fmt((pre ? t.hunt : t.end) - n);
  const nextP = pre ? t.hunt : (nextPingAt(n) ?? t.end);
  const pingEl = $('#g-ping');
  pingEl.textContent = nextP < t.end ? fmt(nextP - n) : '\u2014';
  pingEl.classList.toggle('hot', nextP - n <= 30000 && nextP < t.end);
  const prevP = pre ? t.start : ([...t.pings].reverse().find(x => x <= n) ?? t.hunt);
  $('#g-pprog').style.width = (nextP < t.end ? Math.min(100, Math.max(0, (n - prevP) / Math.max(1, nextP - prevP) * 100)) : 100).toFixed(1) + '%';
  if (S.pocket) $('#pk-ping').textContent = nextP < t.end ? (pre ? 'Hunt starts in ' : 'Next ping in ') + fmt(nextP - n) : 'Hunt ends in ' + fmt(t.end - n);

  const runners = initialRunners();
  const left = runners.filter(id => !S.caught[id]).length;
  const hunters = gamePlayers().filter(p => roleOf(p.id) === 'h').length;
  $('#g-runners').textContent = left; $('#g-hunters').textContent = hunters;
  $('#g-rlab').innerHTML = M.assassin ? 'players<br>left' : 'runners<br>left';
  $('#g-htile').hidden = !!M.assassin;
  $('.tally2').hidden = !M.squads && !M.cps;
  const trayH = $('.tray').offsetHeight; if (trayH) $('.mapbtns').style.bottom = (trayH + 12) + 'px';
  const sqEl = $('#g-squads');
  sqEl.hidden = !M.squads;
  if (M.squads) sqEl.innerHTML = squadStandings().map(q => `<span class="sqp t${q.n}">${SQUADS[q.n]} ${q.left}</span>`).join('');
  const zTxt = isPoly()
    ? (drawnFinal()
      ? (() => { const a0 = areaOf(S.room.settings.poly), a = areaOf(zonePolyAt(n)), b = areaOf(nextZonePoly(n)); return 'Zone ' + Math.round(a / a0 * 100) + '%' + (b < a - 1 ? ' \u2192 ' + Math.round(b / a0 * 100) + '%' : ''); })()
      : 'Zone ' + Math.round(scaleAt(n) * 100) + '%' + (scaleAt(nextPingAt(n) ?? n) < scaleAt(n) - .001 ? ' \u2192 ' + Math.round(scaleAt(nextPingAt(n) ?? n) * 100) + '%' : ''))
    : 'Zone ' + mLabel(radiusAt(n)) + (nextRadius(n) < radiusAt(n) - 1 ? ' \u2192 ' + mLabel(nextRadius(n)) : '');
  $('#g-zoneinfo').innerHTML = esc(zTxt).replace(' \u2192 ', ' <br>\u2192 ');

  // checkpoints tally
  const cpEl = $('#g-cps');
  cpEl.hidden = !M.cps;
  if (M.cps) cpEl.textContent = `Checkpoints ${Object.keys(S.cpd).length}/${(r.settings.cps || []).length}`;
  // power-ups
  const pw = pwSet(), mine = pw.on && my !== 'x' ? loadoutFor(M.assassin ? 'a' : my).pick : [];
  const meRec = S.players[S.me] || {}, kNext = pre ? 0 : pingIdx(n) + 1;
  const pwHtml = mine.map(k => {
    const left = pwLeft(k);
    const armed = (k === 'ghost' && meRec.gr === r.round && meRec.gk === kNext) || (k === 'decoy' && meRec.dr === r.round && meRec.dk === kNext) || (k === 'decoy' && S.picking) || (k === 'sniff' && S.sniffUntil > n)
      || (k === 'smoke' && meRec.sr === r.round && meRec.sk === kNext) || (k === 'double' && meRec.wr === r.round && meRec.wk === kNext) || (k === 'scout' && S.scoutUntil > n);
    const locked = n < t.start || (['radar', 'sniff', 'blackout', 'quick'].includes(k) && pre);
    return `<button class="pwb ${POWERS[k].side}${armed ? ' armed' : ''}" data-pw="${k}" ${left <= 0 || locked || armed ? 'disabled' : ''}><span class="pi">${ico(POW_IC[k])}</span><span class="pt"><b>${POWERS[k].name}</b><span>${armed ? 'Active' : left > 0 ? left + ' left' : 'Used'}</span></span></button>`;
  }).join('');
  const pwEl = $('#g-powers'); pwEl.hidden = !mine.length;
  if (pwEl._h !== pwHtml) { pwEl.innerHTML = pwHtml; pwEl._h = pwHtml; }

  // alerts
  let alert = null, cls = '';
  const holdI = Object.keys(S.hold)[0];
  if (S.locErr) { alert = S.locErr; cls = 'info'; }
  else if (S.picking) { alert = 'Tap the map where you want your decoy ping to show.'; cls = 'info'; }
  else if (holdI != null) { alert = `Capturing checkpoint ${+holdI + 1}\u2026 stay here ${Math.max(0, Math.ceil((CP_HOLD - (n - S.hold[holdI])) / 1000))} s`; cls = 'info'; }
  else if (S.scoutUntil > n) { alert = `Scout: ${isAsn() ? 'your hunter is' : 'hunters are'} on your map for ${Math.ceil((S.scoutUntil - n) / 1000)} s.`; cls = 'info'; }
  else if (S.sniffUntil > n) {
    const rs = (isAsn() ? [targetOf(S.me)] : initialRunners()).filter(id => id && !S.caught[id]).map(id => S.players[id]).filter(p => p?.loc && fresh(p) && S.loc);
    const d = rs.length ? Math.min(...rs.map(p => dist([S.loc.lat, S.loc.lng], [p.loc.lat, p.loc.lng]))) : null;
    alert = d == null ? `Sniff: can\u2019t pick up ${isAsn() ? 'your target' : 'any runners'} right now.` : `Sniff: ${isAsn() ? 'your target' : 'nearest runner'} is about ${d < 100 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 25) * 25} m away.`;
    cls = 'info';
  }
  if (!alert && S.loc && my !== 'x' && outside([S.loc.lat, S.loc.lng])) {
    alert = isAsn() ? 'You\u2019re outside the zone. Your hunter can see you live. Get back in!' : my === 'r' ? 'You\u2019re outside the zone. Hunters can see you live. Get back in!' : 'You\u2019re outside the zone. Head back in.';
    if (n - S.outBeep > 12000) { S.outBeep = n; sfx('warn'); if (n - (S.outSaid || 0) > 25000) { S.outSaid = n; say('You are outside the zone.'); } }
  } else if (!alert && pre) {
    alert = isAsn() ? (my === 'r' ? `Head start: spread out. Your target is ${nameOf(targetOf(S.me))}, and someone has you as theirs.` : null) : my === 'h' ? 'Stay where you are and let the runners get away.' : my === 'r' ? 'Run! Get away from the hunters and find a hiding spot.' : null; cls = 'info';
  }
  const al = $('#g-alert'); al.hidden = !alert; al.textContent = alert || ''; al.className = 'alert ' + cls;

  const btn = $('#g-catch');
  btn.hidden = my === 'x';
  btn.className = 'btn big ' + (my === 'h' ? 'hunt' : 'run');
  btn.textContent = isAsn() ? 'Report a catch' : my === 'h' ? 'I caught someone' : 'I got caught';
  if (isAsn()) btn.className = 'btn big hunt';

  $('#g-end').hidden = !isHost();
  const list = gamePlayers().sort((a, b) => roleOf(a.id).localeCompare(roleOf(b.id)) || (squadOf(a.id) ?? 9) - (squadOf(b.id) ?? 9));
  const html = list.map(p => {
    const role = roleOf(p.id), c = S.caught[p.id];
    let st;
    if (isAsn()) st = c ? `Out at ${fmt(c.at - t.hunt)}` : `Still in \u00b7 ${asnCatches(p.id)} catch${asnCatches(p.id) === 1 ? '' : 'es'}`;
    else if (c) st = `Caught by ${esc(nameOf(c.by))} at ${fmt(c.at - t.hunt)}`;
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
  if (S.overSfx !== r.round && o.winner && o.winner !== 'none' && now() - (o.at || 0) < 20000) {   // a win or lose sound, once
    S.overSfx = r.round;
    const won = isAsn() ? asnWinners().includes(S.me) : (roleOf(S.me) === 'x' ? 'r' : roleOf(S.me)) === o.winner;
    sfx(won ? 'win' : 'lose'); if (won) confetti();
  }
  const runners = initialRunners(), safe = runners.filter(id => !S.caught[id]);
  $('#o-title').textContent = o.winner === 'h' ? 'The hunters win' : o.winner === 'r' ? 'The runners win' : 'Hunt ended';
  $('#o-sub').textContent = o.winner === 'h' ? `Every runner was caught, ${fmt(o.at - t.hunt)} into the hunt.`
    : o.winner === 'r' ? `${safe.length} runner${safe.length === 1 ? '' : 's'} made it to the end.` : 'The host ended the hunt early.';
  if (isAsn() && o.winner !== 'none') {
    const w = asnWinners(), alive = r.ring.filter(id => !S.caught[id]);
    $('#o-title').textContent = w.length === 1 ? `${nameOf(w[0])} wins` : w.length ? 'Tie: ' + w.map(nameOf).join(' and ') : 'Nobody wins';
    $('#o-sub').textContent = alive.length <= 1 ? `Last one standing, ${fmt(o.at - t.hunt)} into the hunt, with ${asnCatches(w[0])} catch${asnCatches(w[0]) === 1 ? '' : 'es'}.`
      : `Time\u2019s up with ${alive.length} still in. Most catches among them wins.`;
    const rows = r.ring.map(id => { const c = S.caught[id], k = asnCatches(id); return { id, sort: (c ? c.at : 9e15) + k, st: `${w.includes(id) ? 'Winner' : c ? `Out at ${fmt(c.at - t.hunt)}, caught by ${esc(nameOf(c.by))}` : 'Survived'} \u00b7 ${k} catch${k === 1 ? '' : 'es'}` }; })
      .sort((a, b) => b.sort - a.sort);
    const html = rows.map(x => `<li><div class="av ${w.includes(x.id) ? 'h' : 'r'}">${esc(initials(nameOf(x.id)))}</div><div class="pinfo"><b>${esc(nameOf(x.id))}</b><span>${x.st}</span></div></li>`).join('');
    if ($('#o-list')._h !== html) { $('#o-list').innerHTML = html; $('#o-list')._h = html; }
    const hostRec = S.players[r.host];
    $('#o-again').hidden = !isHost(); $('#o-wait').hidden = isHost();
    $('#o-takeover').hidden = isHost() || (hostRec && fresh(hostRec) && !hostRec.left);
    return;
  }
  if (mode().cps && o.winner !== 'none') {
    const total = (r.settings.cps || []).length, got = Object.keys(S.cpd).length;
    $('#o-title').textContent = o.winner === 'r' ? 'The runners win' : 'The hunters win';
    $('#o-sub').textContent = o.winner === 'r' ? `All ${total} checkpoints captured, ${fmt(o.at - t.hunt)} into the hunt.`
      : o.timeUp ? `Time ran out with ${got} of ${total} checkpoints captured.` : `Every runner was caught. ${got} of ${total} checkpoints captured.`;
  }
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
    const ncp = mode().cps ? Object.values(S.cpd).filter(x => x.by === id).length : 0;
    const cpx = mode().cps ? ` \u00b7 ${ncp} checkpoint${ncp === 1 ? '' : 's'}` : '';
    return { p, sort: c ? c.at : 9e15, st: c ? `${sq}Runner${cpx} \u00b7 lasted ${fmt(c.at - t.hunt)}${c.by && c.by !== id ? ', caught by ' + esc(nameOf(c.by)) : ''}` : `${sq}Runner${cpx} \u00b7 never caught` };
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
  netState();
  if (n - (S.obAt || 0) > 5000) { S.obAt = n; flushOutbox(); }
  if (n - S.lastPub > 10000) { pubMe({}); LS.set('prowl.lastAt', n); }
  const r = S.room;
  if (r && r.phase === 'over' && S.trackRound === r.round && S.trFinal !== r.round) { S.trFinal = r.round; pubTrack(); }
  if (r && r.phase === 'live') {
    const t = T(), o = outcome();
    if (n >= t.start && !o) recordTrack(n);
    else if (o && S.trFinal !== r.round && S.trackRound === r.round) { S.trFinal = r.round; pubTrack(); }
    if (o) { if (isHost() && r.phase !== 'over') pubState({ phase: 'over', winner: o.winner, overAt: o.at }); }
    else if (n >= t.hunt) {
      const k = pingIdx(n), key = r.round + ':' + k;
      if (S.lastPing !== key) { const first = S.lastPing == null; S.lastPing = key; doPing(k, first); }
      const next = nextPingAt(n), wkey = r.round + ':' + (k + 1);
      if (next && (!t.fs || next < t.fs) && next - n <= 30000 && next - n > 25000 && S.warned !== wkey && roleOf(S.me) === 'r') { S.warned = wkey; toast('Ping in 30 seconds'); sfx('tick'); say('Ping in 30 seconds'); }
      if (t.fs && n >= t.fs && S.frenzyAnn !== r.round) {
        S.frenzyAnn = r.round;
        if (n - t.fs < 15000) { toast('Final frenzy! Pings every 30 seconds.', 'h'); sfx('alarm'); say('Final frenzy! Pings every 30 seconds, and the zone is at its smallest.'); }
      }
    }
    if (mode().cps && n >= t.hunt && !o && roleOf(S.me) === 'r' && S.loc) {   // hold a checkpoint to capture it
      (r.settings.cps || []).forEach((c, i) => {
        if (S.cpd[i]) { delete S.hold[i]; return; }
        const inside = dist([S.loc.lat, S.loc.lng], c) <= CP_R + Math.min(20, (S.loc.acc || 10) / 2);
        if (!inside) { delete S.hold[i]; return; }
        S.hold[i] ||= n;
        if (n - S.hold[i] >= CP_HOLD) {
          delete S.hold[i];
          const ev = { k: 'cp', eid: rid(10), i, by: S.me, at: n, round: r.round };
          const mine = (S.players[S.me]?.cps || []).filter(x => x.round === r.round);
          pubMe({ cps: [...mine, { i, at: n, round: r.round }] }); queueSend(ev); pub('e', ev, false); onEvent(ev);
        }
      });
    }
    if (S.picking && n > S.picking.until) S.picking = null;
  }
  render();
}
function doPing(k, first) {
  const role = roleOf(S.me), M = mode();
  const me = S.players[S.me] || {}, rd = S.room.round;
  if (role === 'r' && me.gr === rd && me.gk === k) {   // Ghost: skip this ping, hunters keep the old one
    pubMe({ pk: k, pr: rd, pgk: k, ...(me.plr === rd ? {} : { pl: null }) });   // no earlier ping this round: show nothing
    if (!first) { toast('Ghost! You vanished from this ping.'); sfx('ghost'); say('Ghost. You vanished from this ping.'); }
    return;
  }
  if (S.loc && role !== 'x') {
    let pl = [S.loc.lat, S.loc.lng];
    if (role === 'r' && me.dr === rd && me.dk === k && me.dpos) pl = me.dpos;   // Decoy
    const smoke = role === 'r' && me.sr === rd && me.sk === k, dbl = role === 'r' && me.wr === rd && me.wk === k;
    let p2 = null;
    if (dbl) {   // a fake spot 150-300 m away, inside the zone if possible; which pin is real is random
      for (let i = 0; i < 12; i++) { p2 = fuzzRing(pl, 150, 300); if (!outside(p2)) break; }
      if (Math.random() < .5) [pl, p2] = [p2, pl];
    }
    if (M.fog && role === 'r') { pl = fuzz(pl, M.fog * 0.85); if (p2) p2 = fuzz(p2, M.fog * .85); }
    if (smoke) { pl = fuzz(pl, SMOKE_R * .85); if (p2) p2 = fuzz(p2, SMOKE_R * .85); }
    pubMe({ pk: k, pr: rd, pl, plr: rd, pt: now(), pgk: null, pfk: smoke ? k : null, p2: dbl ? p2.map(x => +x.toFixed(6)) : null, p2k: dbl ? k : null });
  }
  if (first && now() - (T().pings[k] ?? 0) > 15000) return;   // reopened the app mid-interval: no fanfare
  if (k === 0 && isAsn() && role === 'r') { toast('The hunt is on! First ping: your target is on your map.', 'h'); sfx('go'); say('The hunt is on. Your target is on your map.'); return; }
  if (k === 0) { toast(role === 'h' ? 'Go! The hunt is on.' : 'The hunters are out. First ping!', 'h'); sfx('go'); say(role === 'h' ? 'The hunt is on. Go get them.' : 'The hunters are out. First ping.'); return; }
  const frenzy = T().fs && T().pings[k] >= T().fs;
  if (isAsn() && role === 'r') { toast('Ping! Your target\u2019s location updated, and your hunter saw you.'); sfx('ping'); if (!frenzy || k % 2 === 0) say('Ping.'); return; }
  toast(role === 'r' ? 'Ping! The hunters just saw where you are.' : role === 'h' ? (M.twoWay ? 'Ping! Runners updated, and they can see you.' : 'Ping! Runner locations updated.') : 'Ping!');
  sfx('ping');
  if (!frenzy || k % 2 === 0) say(role === 'r' ? 'Ping. The hunters can see you.' : role === 'h' ? 'Ping. Runner locations updated.' : 'Ping.');
}

/* ---------- actions ---------- */
async function enter(code, create) {
  S.code = code; LS.set('prowl.last', code);
  const returning = !!LS.get('prowl.id.' + code);
  let me = LS.get('prowl.id.' + code); if (!me) { me = rid(10); LS.set('prowl.id.' + code, me); }
  S.me = me; S.room = null; S.players = {}; S.caught = {}; S.seen = new Set(); S.lastPing = null; S.mapFit = null;
  clearTimeout(S.selfT); S.selfWait = returning && !create;
  if (S.selfWait) S.selfT = setTimeout(() => { if (S.selfWait && S.me === me) { S.selfWait = false; pubMe({}); } }, 4000);
  LS.set('prowl.lastAt', now());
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
  LS.del('prowl.last'); LS.del('prowl.lastAt');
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
  if (k === 'fin' && v === -1) {
    if (!isPoly()) return toast('Set the border first');
    return openEditor('final', cur.fpoly?.length >= 3 ? cur.fpoly : polyAt(.5).map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]));   // start from a half-size copy
  }
  if (k.startsWith('pw.')) {
    const f = k.slice(3), pw = { ...DEFAULTS.pw, ...(cur.pw || {}) };
    pw[f] = v === 'toggle' ? (pw[f] ? 0 : 1) : v;
    return pubState({ settings: { ...cur, pw } });
  }
  const s = { ...cur, [k]: v };
  if (k === 'r0' && s.r1 >= v) s.r1 = OPTS[4].vals.filter(x => x < v).pop() || s.r1;
  pubState({ settings: s });
  if (k === 'center' || k === 'shape') setTimeout(fitZone, 50);
}
function saveBorder() {
  if (S.editShape === 'final') {
    if (S.draft.length < 3) return toast('The final zone needs at least 3 corners');
    const fpoly = S.draft.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]);
    if (fpoly.some(p => !inPoly(p, S.room.settings.poly))) return toast('Keep every corner inside the border');
    pubState({ settings: { ...S.room.settings, fin: -1, fpoly } });
    closeEditor(); setTimeout(fitZone, 120); return;
  }
  if (S.editShape === 'cps') {
    if (!S.draft.length) return toast('Place at least one checkpoint');
    pubState({ settings: { ...S.room.settings, cps: S.draft.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]) } });
    return closeEditor();
  }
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
  let ring = null;
  if (mode().assassin) {
    if (ps.length < 3) return fail('Assassin needs at least 3 players.');
    ring = ps.map(p => p.id);
    for (let i = ring.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [ring[i], ring[j]] = [ring[j], ring[i]]; }
    for (const id of ring) roles[id] = 'r';
  } else {
    if (!hs) return fail('Pick at least one hunter: tap a player\u2019s role to switch it.');
    if (!rs) return fail('Somebody has to run. Tap a hunter to make them a runner.');
  }
  let squad = null;
  if (mode().squads) {
    squad = {}; for (const p of ps) if (roles[p.id] === 'r') squad[p.id] = squadOf(p.id);
    if (new Set(Object.values(squad)).size < 2) return fail('Squads needs runners on at least 2 squads. Tap a runner\u2019s squad to switch it, or tap Even squads.');
  }
  const shp = S.room.settings.shape || 'circle';
  if (shp !== 'circle' && !isPoly()) return fail('Draw your border first. It needs at least 3 corners.');
  const c = shp !== 'circle' ? centroid(S.room.settings.poly).map(x => +x.toFixed(6)) : S.room.settings.center || (S.loc ? [+S.loc.lat.toFixed(6), +S.loc.lng.toFixed(6)] : null);
  if (!c) return fail('Prowl needs your location (or tap the map) to place the zone.');
  if (shp !== 'circle' && S.room.settings.fin === -1) {
    const fp = S.room.settings.fpoly;
    if (!fp || fp.length < 3) return fail('Draw the final zone first, or pick a percentage.');
    if (fp.some(p => !inPoly(p, S.room.settings.poly))) return fail('The final zone sticks out of the border. Tap Edit final zone and drag it back inside.');
  }
  if (mode().cps) {
    const cps = S.room.settings.cps || [];
    if (!cps.length) return fail('Place at least one checkpoint first.');
    const bad = cps.findIndex(p => outside(p));
    if (bad >= 0) return fail(`Checkpoint ${bad + 1} is outside the zone. Move it or make the zone bigger.`);
  }
  err.hidden = true; err.dataset.sticky = '';
  const go = () => pubState({ phase: 'live', roles, squad, ring, caught: {}, cpd: {}, startAt: now() + COUNTDOWN, settings: { ...S.room.settings, center: c } });
  const notReady = ps.filter(p => p.ready !== S.room.round && p.id !== S.me);   // tapping Start counts as the host being ready
  const weak = ps.filter(p => !p.loc || p.loc.acc > 50);
  if (!notReady.length && !weak.length) return go();
  modal({
    title: weak.length ? 'Check before you start' : `${notReady.length} ${notReady.length === 1 ? 'player isn\u2019t' : 'players aren\u2019t'} ready`,
    body: (notReady.length ? `<p>${weak.length ? '<b>Not ready:</b> ' : ''}${notReady.map(p => esc(p.name)).join(', ')} ${notReady.length === 1 ? 'hasn\u2019t' : 'haven\u2019t'} tapped Ready yet.</p>` : '') +
      (weak.length ? `<p><b>Weak GPS:</b> ${weak.map(p => `${esc(p.name)} (${p.loc ? '\u00b1' + p.loc.acc + ' m' : 'no location'})`).join(', ')}</p><p class="mut">Their pings may land in the wrong spot and catch range checks may fail. Stepping outside, away from tall buildings, usually fixes it within a minute.</p>` : ''),
    actions: [{ label: 'Wait', cls: 'btn' }, { label: 'Start anyway', cls: 'btn primary', run: go }],
  });
}
function catchFlow() {
  const my = roleOf(S.me), r = S.room;
  if (isAsn()) {
    if (my !== 'r') return;
    const tg = targetOf(S.me);
    return modal({
      title: 'Report a catch',
      body: `<p>Only report it once the tag has actually happened.</p><div class="pick"><label><input type="radio" name="pk" value="got"><span class="av h">${esc(initials(nameOf(tg)))}</span>I caught my target, ${esc(nameOf(tg))}</label><label><input type="radio" name="pk" value="me"><span class="av x">!</span>I got caught</label></div>`,
      actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'Confirm', cls: 'btn hunt', run: () => {
        const sel = document.querySelector('input[name=pk]:checked'); if (!sel) { toast('Pick one first'); return false; }
        if (sel.value === 'got') { if (!tg || !inRange(tg)) return false; reportCatch(tg, S.me); }
        else { const h = hunterOf(S.me); if (h && !inRange(h)) return false; reportCatch(S.me, h); }
      } }],
    });
  }
  if (my === 'h') {
    const targets = initialRunners().filter(id => !S.caught[id]);
    if (!targets.length) return toast('No runners left to catch');
    modal({
      title: 'Who did you catch?',
      body: `<p>Only mark a catch once you\u2019ve actually tagged them.${S.room.settings.range ? ` You need to be within ${S.room.settings.range} m.` : ''}</p><div class="pick">${targets.map(id => { return `<label><input type="radio" name="pk" value="${esc(id)}"><span class="av r${tcls(id)}">${esc(initials(nameOf(id)))}</span>${esc(nameOf(id))}${mode().squads ? ' <small>' + esc(SQUADS[squadOf(id)]) + '</small>' : ''}</label>`; }).join('')}</div>`,
      actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'Confirm catch', cls: 'btn hunt', run: () => {
        const sel = document.querySelector('input[name=pk]:checked'); if (!sel) { toast('Pick a runner first'); return false; }
        if (!inRange(sel.value)) return false;
        reportCatch(sel.value, S.me);
      } }],
    });
  } else if (my === 'r') {
    const hs = gamePlayers().filter(p => roleOf(p.id) === 'h');
    modal({
      title: 'Got tagged?',
      body: `<p>${mode().convert ? 'You\u2019ll switch sides and become a hunter.' : 'You\u2019ll be out for the rest of this hunt.'} Who got you?</p><div class="pick">${hs.map(p => `<label><input type="radio" name="pk" value="${esc(p.id)}"><span class="av h">${esc(initials(p.name))}</span>${esc(p.name)}</label>`).join('')}${S.room.settings.range ? '' : '<label><input type="radio" name="pk" value=""><span class="av x">?</span>Not sure</label>'}</div>`,
      actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'I\u2019m caught', cls: 'btn hunt', run: () => {
        const sel = document.querySelector('input[name=pk]:checked'); if (!sel) { toast('Pick who caught you'); return false; }
        if (sel.value && !inRange(sel.value)) return false;
        reportCatch(S.me, sel.value || null);
      } }],
    });
  }
}
function reportCatch(target, by) {
  const r = S.room, ev = { k: 'catch', eid: rid(10), target, by, at: now(), round: r.round };
  if (by === S.me) { const claims = [...(S.players[S.me]?.claims || []).filter(c => c.round === r.round), { target, at: ev.at, round: r.round }]; pubMe({ claims }); }
  queueSend(ev); pub('e', ev, false);
  onEvent(ev);
  if (!netOk()) toast('No signal right now. The catch is saved and will send as soon as you\u2019re back online.');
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
$('#h-rejoin').addEventListener('click', () => { const c = lastHunt(); if (c) enter(c, false); });
$('#f-home').addEventListener('submit', e => {
  e.preventDefault();
  if (needName()) return;
  const c = normCode($('#h-code').value);
  if (!c) { const er = $('#h-err'); er.hidden = false; er.textContent = 'That code doesn\u2019t look right. It\u2019s 8 letters and numbers, like ABCD-EFGH.'; return; }
  enter(c, false);
});
$('#h-code').addEventListener('input', e => { $('#h-err').hidden = true; });
$('#w-cancel').addEventListener('click', leave);
addEventListener('online', nudgeNet);
addEventListener('offline', netState);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.code && S.base) { nudgeNet(); if (S.players[S.me] && !S.selfWait) pubMe({}); setTimeout(flushOutbox, 1500); } });
$('#l-share').addEventListener('click', share);
$('#l-copy').addEventListener('click', copyLink);
$('#l-leave').addEventListener('click', () => modal({ title: 'Leave this hunt?', body: '<p>You can rejoin later with the same code.</p>', actions: [{ label: 'Stay', cls: 'btn' }, { label: 'Leave', cls: 'btn hunt', run: leave }] }));
$('#o-leave').addEventListener('click', leave);
$('#g-leave').addEventListener('click', () => modal({ title: 'Leave this hunt?', body: '<p>You can rejoin later with the same code.</p>', actions: [{ label: 'Stay', cls: 'btn' }, { label: 'Leave', cls: 'btn hunt', run: leave }] }));
$('#g-end').addEventListener('click', () => modal({ title: 'End the hunt for everyone?', actions: [{ label: 'Keep going', cls: 'btn' }, { label: 'End it', cls: 'btn hunt', run: () => pubState({ phase: 'over', winner: 'none', overAt: now() }) }] }));
$('#l-start').addEventListener('click', startHunt);
$('#l-ready').addEventListener('click', () => { const on = S.players[S.me]?.ready === S.room.round; pubMe({ ready: on ? null : S.room.round }); render(); });
$('#l-voice').addEventListener('click', () => setVoice(!voiceOn()));
$('#g-voice').addEventListener('click', () => setVoice(!voiceOn()));
for (const id of ['#l-sound', '#g-sound']) $(id).addEventListener('click', () => setSound(!soundOn()));
for (const id of ['#l-sun', '#g-sun']) $(id).addEventListener('click', () => setSun(!sunOn()));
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
  const b = e.target.closest('[data-role]'); if (b && !b.disabled && !mode().assassin && roleOf(b.dataset.role) !== b.dataset.to) setRole(b.dataset.role);
});
$('#l-even').addEventListener('click', () => {
  const rs = lobbyPlayers().filter(p => roleOf(p.id) === 'r').sort(() => Math.random() - .5);
  const teams = {}, at = now(); rs.forEach((p, i) => { teams[p.id] = { n: i % nsq(), at }; });
  pubState({ teams }); toast('Runners split into ' + nsq() + ' squads');
});
$('#l-powers').addEventListener('click', openLoadout);
$('#l-msettings').addEventListener('click', () => openSettings('mode'));
$('#l-sum').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) openSettings(b.dataset.tab); });
$('#s-done').addEventListener('click', closeSettings);
$('#s-cancel').addEventListener('click', closeSettings);
$('#s-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) goTab(b.dataset.tab); });
$('#s-body').addEventListener('scroll', spyTabs, { passive: true });
for (const ev of ['touchstart', 'wheel']) $('#s-body').addEventListener(ev, () => { S.tabPin = null; }, { passive: true });
$('#s-body').addEventListener('click', e => {
  const b = e.target.closest('[data-set]'); if (!b || b.disabled) return;
  setSetting(b.dataset.set, ['mode', 'shape'].includes(b.dataset.set) || b.dataset.val === 'toggle' ? b.dataset.val : +b.dataset.val);
});
$('#l-take').addEventListener('click', takeOver);
$('#l-editfinal').addEventListener('click', () => setSetting('fin', -1));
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
$('#o-replay').addEventListener('click', openReplay);
$('#o-stats').addEventListener('click', showStats);
$('#l-stats').addEventListener('click', showStats);
$('#l-presets').addEventListener('click', showPresets);
$('#rp-close').addEventListener('click', closeReplay);
$('#rp-play').addEventListener('click', () => { const R = S.replay; if (!R) return; if (R.t >= R.len) R.t = 0; R.play = !R.play; R.last = performance.now(); if (R.play) requestAnimationFrame(rpLoop); render(); });
$('#rp-speed').addEventListener('click', () => { const R = S.replay; if (!R) return; R.speed = R.speed >= 4 ? 1 : R.speed * 2; render(); });
$('#rp-slider').addEventListener('input', e => { const R = S.replay; if (!R) return; R.t = +e.target.value / 1000 * R.len; R.play = false; render(); });
$('#o-again').addEventListener('click', () => pubState({ phase: 'lobby', round: rid(6), caught: {}, startAt: null, winner: null, overAt: null }));
$('#g-catch').addEventListener('click', catchFlow);
$('#g-pocket').addEventListener('click', () => pocket(true));
$('#g-powers').addEventListener('click', e => { const b = e.target.closest('[data-pw]'); if (b && !b.disabled) usePower(b.dataset.pw); });
$('#l-cpedit').addEventListener('click', () => { if (!center()) return toast('Set the zone first'); openEditor('cps', S.room.settings.cps || []); });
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
  // Opened from the Home Screen (no link): go straight back into the hunt you were in, unless you left it
  const last = lastHunt();
  if (!S.code && last && now() - LS.get('prowl.lastAt', 0) < 12 * 3600000) { enter(last, false); return; }
  render();
}
const lastHunt = () => { const c = LS.get('prowl.last'); return c && S.name && LS.get('prowl.id.' + c) ? c : null; };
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

// launch screen: fade out once the app is running
requestAnimationFrame(() => { const sp = $('#splash'); if (sp) { sp.classList.add('gone'); setTimeout(() => sp.remove(), 600); } });
// test hook
window.__prowl = S; window.__map = map; window.__T = T; window.__radius = radiusAt; window.__zone = n => zonePolyAt(n); window.__smooth = smoothFix; window.__calm = calmPhase; window.__outbox = outboxPending; window.__pubState = pubState;
}
