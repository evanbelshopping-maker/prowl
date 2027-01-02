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
const TILES = qs.has('notiles') ? null : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';   // no API key needed; darkened with a CSS filter outside sunlight mode
const sunOn = () => LS.get('prowl.sun', false);
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const MODES = {
  pack: { name: 'Pack', desc: 'Caught runners switch sides. The pack keeps growing.', convert: true },
  elim: { name: 'Elimination', desc: 'Caught runners are out and watch the rest.', convert: false },
  fog:  { name: 'Fog', desc: 'Pings show a 150 m area, not an exact spot.', convert: true, fog: 150 },
  duel: { name: 'Two-way', desc: 'Hunters get pinged to runners too.', convert: true, twoWay: true },
  squads: { name: 'Squads', desc: 'Runners split into teams and only see their own squad. The squad with the most runners left wins.', convert: true, squads: true },
  assassin: { name: 'Assassin', desc: 'Everyone gets a secret target. Catch yours and take over their target. Last one standing wins.', convert: false, assassin: true },
  killer: { name: 'Hidden killer', desc: 'A secret killer hides among you and tags people when nobody is looking. Accuse the right person to win, but a wrong guess knocks you both out.', convert: false, killer: true },
  jail: { name: 'Jailbreak', desc: 'Caught runners go to jail. A free runner who reaches the jail breaks everyone out. Hunters win by jailing every runner at once.', convert: false, jail: true },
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
  trap: { name: 'Trap', side: 'h', desc: 'Drop a hidden trap on the map. If a runner walks within 20 m of it, hunters see where they are.' },
};
const MODE_IC = { pack: 'i-paw', elim: 'i-skull', fog: 'i-fog', duel: 'i-duel', squads: 'i-team', assassin: 'i-target', points: 'i-flag', killer: 'i-mask', jail: 'i-jail' };
const POW_IC = { ghost: 'i-ghost', decoy: 'i-pin', radar: 'i-radar', sniff: 'i-nose', smoke: 'i-cloud', double: 'i-two', scout: 'i-eye', blackout: 'i-moon', quick: 'i-bolt', trap: 'i-trap' };
const POW_SHORT = { trap: 'Hidden trap pings runners', ghost: 'Skip your next ping', decoy: 'Fake ping where you tap', radar: 'Ping every runner now', sniff: 'Distance to nearest runner', smoke: 'Next ping is a fuzzy circle', double: 'Real pin plus a fake one', scout: 'See hunters live for 10 s', blackout: 'Runners\u2019 maps go dark for 1 min', quick: 'Next ping a minute early' };
const JAIL_R = 20, JAIL_HOLD = 5000, JAIL_SAFE = 30000;   // jail radius (m), time to stand there to break everyone out, how long the freed are safe
const TRAP_R = 20;   // a runner this close (m) springs a trap
const LIVE_OFF = ['ghost', 'decoy', 'smoke', 'double', 'radar', 'sniff', 'quick', 'trap'];   // powers that make no sense with live tracking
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
const DEFAULTS = { mode: 'pack', head: 3, ping: 3, dur: 30, r0: 700, r1: 150, nsq: 2, shape: 'circle', poly: null, sq: 600, fin: .5, center: null, frenzy: 0, range: 0, cps: null, pw: { on: 0, ghost: 1, decoy: 1, radar: 1, sniff: 1, smoke: 1, double: 1, scout: 1, blackout: 1, quick: 1, trap: 1, uses: 1 }, live: 0, mz: 0 };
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
const EMOJI = ['🦊','🐺','🐻','🐼','🐯','🦁','🐸','🐵','🐙','🦉','🦅','🐍','🦈','🐢','🐇','🦝','🐗','🦄','🐲','👻','🤖','👽','💀','🤠','🥷','🎯','🔥','⚡','🌵','🍕'];
/* a player's avatar: their emoji if they picked one, otherwise their initials */
const avt = (id, name) => { const p = S.players[id]; return p?.em ? `<span class="em">${esc(p.em)}</span>` : esc(initials(name ?? p?.name ?? 'Player')); };
const initials = n => (String(n || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2) || '?').toUpperCase();
const fmt = ms => { ms = Math.max(0, ms); const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const ago = ms => ms < 60000 ? Math.max(0, Math.round(ms / 1000)) + 's ago' : Math.round(ms / 60000) + 'm ago';
const dist = (a, b) => { const R = 6371000, t = Math.PI / 180, la1 = a[0] * t, la2 = b[0] * t, dl = (b[0] - a[0]) * t, dn = (b[1] - a[1]) * t; const h = Math.sin(dl / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const fuzz = (p, r) => { const d = r * Math.sqrt(Math.random()), th = Math.random() * 2 * Math.PI; return [p[0] + d * Math.cos(th) / 111320, p[1] + d * Math.sin(th) / (111320 * Math.cos(p[0] * Math.PI / 180))]; };
const fuzzRing = (p, r0, r1) => { const d = r0 + Math.random() * (r1 - r0), th = Math.random() * 2 * Math.PI; return [p[0] + d * Math.cos(th) / 111320, p[1] + d * Math.sin(th) / (111320 * Math.cos(p[0] * Math.PI / 180))]; };
const unitsFt = () => LS.get('prowl.units', 'm') === 'ft';
const mLabel = m => {
  if (!unitsFt()) return m >= 1000 ? (m / 1000).toFixed(m % 1000 ? 1 : 0) + ' km' : Math.round(m) + ' m';
  const ft = m * 3.28084, mi = m / 1609.344;
  if (ft < 1000) { const st = ft < 100 ? 5 : 10; return Math.round(ft / st) * st + ' ft'; }
  return mi.toFixed(mi >= 10 ? 0 : 1) + ' mi';
};
const U = txt => String(txt).replace(/(\d+) m\b/g, (_, x) => mLabel(+x));   // distances written into descriptions
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const enc = new TextEncoder(), dec = new TextDecoder();

/* ---------- state ---------- */
const S = {
  code: null, key: null, base: null, me: null, name: LS.get('prowl.name', ''), emoji: LS.get('prowl.emoji', ''),
  room: null, players: {}, caught: {}, seen: new Set(),
  loc: null, locErr: null, watch: null, lastPub: 0, lastPing: null, warned: null,
  clients: [], view: null, wake: null, mk: {}, mapFit: null, waitTimer: null, outBeep: 0,
  cpd: {}, hold: {}, picking: null, sniffUntil: 0, scoutUntil: 0, blackUntil: 0, quick: {}, qkey: '',
  track: [], trackRound: null, trPub: 0, tracks: {}, replay: null, frees: [], lastFree: 0, freed: {}, jailHold: null,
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
  if (ev.k === 'accuse') return !!r.caught?.[ev.target];
  if (ev.k === 'free') return !!r.frees?.some(f => f.at === ev.at);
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
function resetRound() { S.caught = {}; S.cpd = {}; S.hold = {}; S.lastPing = null; S.warned = null; S.mapFit = null; S.picking = null; S.sniffUntil = 0; S.scoutUntil = 0; S.blackUntil = 0; S.quick = {}; S.qkey = ''; schedMemo.key = ''; S.frees = []; S.lastFree = 0; S.freed = {}; S.jailHold = null; }
function onState(m) {
  if (S.room && m.t <= S.room.t) return;
  if (m.kicked?.[S.me] || (m.locked && m.host !== S.me && !(m.allow || []).includes(S.me))) {
    const out = !!m.kicked?.[S.me], why = out ? 'The host removed you from this hunt.' : 'This hunt is locked, so new players can\u2019t join. Ask the host to unlock it.';
    setTimeout(() => { leave(); modal({ title: out ? 'Removed from the hunt' : 'Hunt locked', body: `<p>${why}</p>`, actions: [{ label: 'OK', cls: 'btn primary' }] }); }, 0);
    S.room = m; return;
  }
  if (S.room && S.room.host !== S.me && m.host === S.me) setTimeout(() => toast('You\u2019re the host now'), 0);
  const fresh = !S.room || S.room.round !== m.round;
  S.room = m;
  clearTimeout(S.waitTimer);
  if (fresh) resetRound();
  for (const [id, c] of Object.entries(m.caught || {})) addCatch(id, c.by, c.at, m.round, c);
  for (const f of m.frees || []) addFree(f.at, f.by, m.round);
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
  if (p.caught) addCatch(p.id, p.caught.by, p.caught.at, p.caught.round, p.caught);
  for (const c of p.claims || []) addCatch(c.target, p.id, c.at, c.round, c);
  for (const a of p.acc || []) applyAccuse(a, p.id, a.round);
  for (const f of p.frees || []) addFree(f.at, p.id, f.round);
  for (const c of p.cps || []) addCp(c.i, p.id, c.at, c.round);
  for (const q of p.qp || []) addQuick(q.i, q.tm, q.round, q.at);
}
function addQuick(i, tm, round, at) {
  if (!S.room || round !== S.room.round || S.quick[i]) return false;
  S.quick[i] = { tm, at: at || tm }; S.qkey = JSON.stringify(S.quick); return true;
}
function onEvent(m) {
  if (!m || !m.eid || S.seen.has(m.eid)) return;
  S.seen.add(m.eid);
  if (m.k === 'catch') addCatch(m.target, m.by, m.at, m.round, m);
  if (m.k === 'accuse') applyAccuse(m, m.by, m.round);
  if (m.k === 'free') addFree(m.at, m.by, m.round);
  if (m.k === 'cp') addCp(m.i, m.by, m.at, m.round);
  if (m.k === 'radar' && S.room && m.round === S.room.round) onRadar(m);
  if (m.k === 'quick' && addQuick(m.i, m.tm, m.round, m.at) && now() - m.at < 30000) {
    const sec = Math.max(1, Math.round((m.tm - now()) / 1000));
    toast(`Quick ping! The next ping is in ${sec} seconds.`, 'h'); sfx('alarm'); say(`Quick ping. The next ping is in ${sec} seconds.`);
  }
  if (m.k === 'blackout' && S.room && m.round === S.room.round) onBlackout(m);
  if (m.k === 'trap' && S.room && m.round === S.room.round) onTrap(m);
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
  const live = !!S.room?.settings?.live, pw = pwSet(), allowed = Object.keys(POWERS).filter(k => pw[k] && (side === 'a' || POWERS[k].side === side) && !(live && LIVE_OFF.includes(k)) && !(side === 'a' && k === 'trap'));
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
    let won = M.killer ? ((r.killers || []).includes(id) ? o.winner === 'h' : o.winner === 'r') : M.assassin ? asnWinners().includes(id) : role === o.winner;
    if (won && role === 'r' && !M.cps && !M.killer) won = M.squads ? squadStandings().some(q => q.left === topLeft && q.ids.includes(id)) : !c;
    players[id] = {
      name: S.players[id]?.name || 'Player', role, won: won ? 1 : 0,
      catches: Object.entries(S.caught).filter(([tid, x]) => x.by === id && tid !== id).length,
      caught: c ? 1 : 0,
      surv: role === 'r' ? Math.max(0, gt(c ? c.at : o.at) - t.hunt) : 0,
      dist: tr ? Math.round(trackDist(tr)) : 0,
      cps: Object.values(S.cpd).filter(x => x.by === id).length,
    };
  }
  st.games[r.round] = { at: o.at, mode: r.settings.mode, winner: o.winner, players };
  const mine = players[S.me];
  if (mine) {   // your own record on the Play screen
    const rc = LS.get('prowl.rec', { h: 0, c: 0, w: 0 });
    rc.h++; rc.w += mine.won; rc.c += Object.entries(S.caught).filter(([tid, x]) => x.by === S.me && tid !== S.me && x.how !== 'wrong').length;
    LS.set('prowl.rec', rc);
  }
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
function addCatch(target, by, at, round, x = {}) {
  const r = S.room;
  if (!r || round !== r.round || S.caught[target]) return;
  if (r.roles && r.roles[target] && r.roles[target] !== 'r') return;
  if (mode().jail) {
    const f = S.frees.filter(x => x.at >= at).sort((a, b) => a.at - b.at)[0];   // broken out since then (also rebuilds the safe time after a reopen)
    if (f) { S.freed[target] = Math.max(S.freed[target] || 0, f.at); return; }
    if (S.freed[target] && at - S.freed[target] < JAIL_SAFE) return;   // still safe
  }
  S.caught[target] = { by, at, how: x.how || null, pos: x.pos || null };
  const recent = now() - at < 90000;
  if (mode().killer && r.phase !== 'lobby') {   // Hidden killer: nobody is told who did it
    if (target === S.me) {
      S.blackUntil = 0; pubMe({ caught: { by, at, round, how: x.how || null, pos: x.pos || null } });
      if (recent) {
        pocket(false); sfx('caught');
        const t = x.how === 'caught' ? ['You\u2019ve been caught', `${esc(nameOf(by))} worked out that you\u2019re the killer.`]
          : x.how === 'wrong' ? ['You\u2019re out', x.self ? 'Wrong guess. You and the person you accused are both out.' : `${esc(nameOf(by))} wrongly accused you, so you\u2019re both out.`]
          : ['You were taken out', 'Stay quiet: you can\u2019t tell anyone who did it. You can watch the rest of the game.'];
        say(t[0]); modal({ title: t[0], body: `<p>${t[1]}</p>`, actions: [{ label: 'Got it', cls: 'btn primary' }] });
      }
    } else if (recent && !x.self) {
      const msg = x.how === 'caught' ? `${nameOf(by)} caught the killer: ${nameOf(target)}!` : x.how === 'wrong' ? `${nameOf(by)} accused ${nameOf(target)} and was wrong. Both are out.` : `${nameOf(target)} was taken out!`;
      toast(msg, 'h'); sfx(x.how === 'caught' ? 'catch' : 'out'); say(msg);
    }
    if (isHost()) queueStatePub();
    return;
  }
  if (target === S.me) {
    S.blackUntil = 0; S.scoutUntil = 0;
    pubMe({ caught: { by, at, round } });
    if (recent) {
      pocket(false);
      const who = by && S.players[by] ? S.players[by].name : 'a hunter';
      sfx('caught'); say(`You got caught by ${who}.`);
      modal({
        title: mode().jail ? 'You\u2019re in jail' : 'You got caught',
        body: `<p>${esc(who)} got you.${mode().jail ? ' Walk to the jail on your map and wait there. A teammate who reaches it breaks everyone out.' : mode().convert ? ' You\u2019re a hunter now. Go find the others.' : ' You\u2019re out, but you can watch the rest of the hunt.'}</p>`,
        actions: [{ label: 'Got it', cls: 'btn primary' }],
      });
    }
  } else if (recent && isAsn()) {
    const left = S.room.ring.filter(id => !S.caught[id]).length;
    toast(by === S.me ? `You got ${nameOf(target)}! Your new target: ${nameOf(targetOf(S.me)) }` : `${nameOf(target)} is out. ${left} left.`, 'h');
    sfx(by === S.me ? 'catch' : 'out'); if (by === S.me) confetti(); say(by === S.me ? `You got ${nameOf(target)}. Your new target is ${nameOf(targetOf(S.me))}.` : `${nameOf(target)} is out. ${left} left.`);
  } else if (recent) {
    toast(`${nameOf(target)} was ${mode().jail ? 'sent to jail' : 'caught'}${by && by !== target ? ' by ' + nameOf(by) : ''}`, 'h');
    sfx(by === S.me ? 'catch' : 'out'); if (by === S.me) confetti(); say(`${nameOf(target)} was caught${by && by !== target ? ' by ' + nameOf(by) : ''}.`);
  }
  if (isHost()) queueStatePub();
}
let stateQ = null;
function queueStatePub() { clearTimeout(stateQ); stateQ = setTimeout(() => pubState({ caught: { ...S.caught }, cpd: { ...S.cpd }, frees: [...S.frees] }), 400); }
/* Hidden killer */
const isKiller = id => !!S.room?.killers?.includes(id);
const isKM = () => !!mode().killer && S.room?.phase !== 'lobby' && Array.isArray(S.room?.killers);
function applyAccuse(a, by, round) {
  if (!S.room || round !== S.room.round) return;
  if (a.right) addCatch(a.target, by, a.at, round, { how: 'caught' });
  else { addCatch(a.target, by, a.at, round, { how: 'wrong' }); addCatch(by, a.target, a.at, round, { how: 'wrong', self: true }); }
}
function accuse(target) {
  const r = S.room, a = { target, right: isKiller(target), at: now(), round: r.round };
  pubMe({ acc: [...(S.players[S.me]?.acc || []).filter(x => x.round === r.round), a] });
  const ev = { k: 'accuse', eid: rid(10), by: S.me, ...a };
  queueSend(ev); pub('e', ev, false); onEvent(ev); render();
}
const myPos = () => S.loc ? [+S.loc.lat.toFixed(6), +S.loc.lng.toFixed(6)] : null;
/* Jailbreak: a free runner reaching the jail frees everyone caught before that moment */
const jailPos = () => S.room?.settings?.jail || center();
function addFree(at, by, round) {
  if (!S.room || round !== S.room.round || S.frees.some(f => f.at === at)) return;
  S.frees.push({ at, by }); S.lastFree = Math.max(S.lastFree, at);
  const out = Object.keys(S.caught).filter(id => S.caught[id].at <= at);
  for (const id of out) { delete S.caught[id]; S.freed[id] = at; }
  if (now() - at < 30000 && out.length) {
    if (out.includes(S.me)) { toast(`You\u2019re free! ${nameOf(by)} broke you out. You\u2019re safe for 30 seconds.`, 'h'); sfx('go'); say('You are free. Run!'); }
    else { const msg = by === S.me ? `Jailbreak! You freed ${out.length} runner${out.length === 1 ? '' : 's'}.` : `Jailbreak! ${nameOf(by)} freed ${out.length} runner${out.length === 1 ? '' : 's'}.`; toast(msg, 'h'); sfx(by === S.me ? 'catch' : roleOf(S.me) === 'h' ? 'out' : 'cp'); say(msg); if (by === S.me) confetti(); }
  }
  if (isHost()) queueStatePub();
}
function checkJail(n) {   // a free runner standing at the jail for a few seconds breaks everyone out
  const r = S.room;
  if (!mode().jail || roleOf(S.me) !== 'r' || !S.loc || !initialRunners().some(id => S.caught[id])) { S.jailHold = null; return; }
  const inside = dist([S.loc.lat, S.loc.lng], jailPos()) <= JAIL_R + Math.min(20, (S.loc.acc || 10) / 2);
  if (!inside) { S.jailHold = null; return; }
  S.jailHold ||= now();
  if (now() - S.jailHold < JAIL_HOLD) return;
  S.jailHold = null;
  const at = now(), ev = { k: 'free', eid: rid(10), by: S.me, at, round: r.round };
  pubMe({ frees: [...(S.players[S.me]?.frees || []).filter(f => f.round === r.round), { at, round: r.round }] });
  queueSend(ev); pub('e', ev, false); onEvent(ev);
}

/* ---------- publishing ---------- */
function pubMe(patch) {
  if (!S.me) return;
  const prev = S.players[S.me] || {};
  const r = { ...prev, ...patch, id: S.me, name: S.name, em: S.emoji || null, loc: S.loc || prev.loc || null, t: Math.max(now(), (prev.t || 0) + 1) };   // always newer, so two updates in the same millisecond can't cancel out
  S.players[S.me] = r;
  if (S.selfWait) return;   // reopening: don't overwrite our saved record before we've read it back
  S.lastPub = now();
  pub('p/' + S.me, r, true);
}
function pubState(patch) {
  const t = Math.max(now(), (S.room?.t || 0) + 1), fresh = patch.round && S.room && patch.round !== S.room.round;
  S.room = { ...S.room, ...patch, t };
  if (fresh) resetRound();   // the host starting a new round clears its own catches too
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
  const key = start + '|' + (r.pz || []).length + '|' + s.head + '|' + s.ping + '|' + s.dur + '|' + (s.frenzy ? 1 : 0) + '|' + S.qkey;
  if (schedMemo.key === key) return schedMemo.v;
  const hunt = start + s.head * MIN, every = s.ping * MIN, end = hunt + s.dur * MIN;
  const fs = s.frenzy ? Math.max(hunt + every, end - Math.min(5, s.dur / 3) * MIN) : null;
  const pings = [], reg = [];
  for (let x = hunt; x < (fs ?? end) - 500; x += every) { pings.push(x); reg.push(x); }
  if (fs) for (let x = fs; x < end - 500; x += .5 * MIN) if (!pings.length || x - pings[pings.length - 1] > 1000) pings.push(x);
  const steps = fs ? Math.max(1, reg.length) : Math.max(1, reg.length - 1);   // the last regular ping reaches the final size
  for (const [i, q] of Object.entries(S.quick)) {   // Quick ping: that ping (and its zone step) happens early
    const tm = q.tm + pzShift(q.at || q.tm, q.tm), old = pings[i]; if (old == null || tm >= old) continue;
    pings[i] = tm; const j = reg.indexOf(old); if (j >= 0) reg[j] = tm;
  }
  const v = { start, hunt, every, end, fs, pings, reg, steps };
  schedMemo = { key, v };
  return v;
}
/* Pause: while the host has the hunt paused, the game clock stands still. On resume the start time moves
   forward by the paused time, so timers, pings and the zone carry on where they left off (after a 3-2-1).
   room.pz lists each pause {a: when it began, d: how long} so older timestamps can be lined up. */
const RESUME_CD = 3000;
function clock() {
  const r = S.room, n = now();
  if (!r || r.phase !== 'live') return n;
  if (r.paused) return r.paused.at;
  return r.resumeAt && n < r.resumeAt ? r.resumeAt : n;
}
const isPaused = () => { const r = S.room; return !!r && r.phase === 'live' && (!!r.paused || (!!r.resumeAt && now() < r.resumeAt)); };
const pzShift = (from, to) => (S.room?.pz || []).reduce((t, p) => t + (p.a >= from && p.a < to ? p.d : 0), 0);
const gt = abs => abs + pzShift(abs, Infinity);   // a real timestamp on the paused-adjusted timeline
function pauseHunt() {
  const r = S.room, t = T(), n = now();
  if (!isHost() || r.phase !== 'live' || isPaused() || n < t.start || outcome()) return;
  pubState({ paused: { at: n, by: S.me } });
}
function resumeHunt() {
  const r = S.room; if (!isHost() || !r.paused) return;
  const R = now() + RESUME_CD, d = R - r.paused.at;
  pubState({ paused: null, resumeAt: R, startAt: r.startAt + d, pz: [...(r.pz || []), { a: r.paused.at, d }] });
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
/* Moving zone: at each shrink the zone lands somewhere new inside the old one instead of staying centered.
   The host works the spots out at the start (settings.mv: the zone's middle for each step). */
const canMove = s => !!s && (s.shape === 'square' || !s.shape || s.shape === 'circle') && !MODES[s.mode]?.cps && !MODES[s.mode]?.jail;
function stepAt(n) { const t = T(); return Math.round(shrinkAt(n) * t.steps); }
function zoneMid(n) {   // the zone's middle at time n
  const mv = S.room?.settings?.mv;
  if (!mv || S.room.phase === 'lobby' || !S.room.settings.mz) return null;
  return mv[Math.min(mv.length - 1, Math.max(0, stepAt(n)))];
}
function planMoves(s, c) {   // the zone drifts in a straight line toward a secret final spot, a bit further each shrink
  if (!s.mz || !canMove(s)) return null;
  const steps = T().steps, k = 111320, c0 = s.shape === 'square' && s.poly ? centroid(s.poly) : c;
  let room;   // how far (m) the final zone can sit from the start and still fit inside it
  if (s.shape === 'square' && s.poly) {
    const cos = Math.cos(c0[0] * Math.PI / 180), P = s.poly.map(p => [(p[1] - c0[1]) * k * cos, (p[0] - c0[0]) * k]);
    let rho = Infinity; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; rho = Math.min(rho, Math.abs(a[0] * b[1] - a[1] * b[0]) / L); }
    room = (1 - finF()) * rho;
  } else room = s.r0 - Math.min(s.r1, s.r0);
  const d = room * (.55 + .35 * Math.random()), a = Math.random() * 2 * Math.PI;
  const dy = d * Math.cos(a) / k, dx = d * Math.sin(a) / (k * Math.cos(c0[0] * Math.PI / 180));
  return Array.from({ length: steps + 1 }, (_, i) => [+(c0[0] + dy * i / steps).toFixed(6), +(c0[1] + dx * i / steps).toFixed(6)]);
}
const zoneC = n => zoneMid(n) || center();
function radiusAt(n) { const s = S.room.settings; return s.r0 - (s.r0 - Math.min(s.r1, s.r0)) * shrinkAt(n); }
function nextRadius(n) { const s = S.room.settings; if (S.room.phase === 'lobby') return Math.min(s.r1, s.r0); const x = nextPingAt(n); return radiusAt(x ?? n); }
/* Square and drawn zones shrink toward their middle, keeping their shape. */
function scaleAt(n) { return 1 - (1 - finF()) * shrinkAt(n); }
const finF = () => { const f = S.room.settings.fin ?? .5; return f > 0 ? f : .5; };
/* A drawn final zone: the border morphs into it step by step. */
const drawnFinal = () => { const s = S.room?.settings; return !!s && s.fin === -1 && (s.fpoly?.length || 0) >= 3 && isPoly(); };
function zonePolyAt(n) {
  if (drawnFinal()) return morphAt(shrinkAt(n));
  const pts = polyAt(scaleAt(n)), m = zoneMid(n); if (!m) return pts;
  const c0 = centroid(S.room.settings.poly), dy = m[0] - c0[0], dx = m[1] - c0[1];
  return pts.map(p => [p[0] + dy, p[1] + dx]);
}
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
  if (r.phase === 'lobby') return MODES[r.settings?.mode]?.assassin || MODES[r.settings?.mode]?.killer ? 'r' : (b || 'r');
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
const kicked = id => !!S.room?.kicked?.[id] || (!!S.room?.locked && !(S.room.allow || []).includes(id) && id !== S.room.host);
function lobbyPlayers() {
  return Object.values(S.players).filter(p => !p.left && !kicked(p.id) && (p.id === S.me || now() - p.t < 120000))
    .sort((a, b) => (a.joined || 0) - (b.joined || 0));
}
function gamePlayers() {
  const ids = new Set(Object.keys(S.room?.roles || {}));
  for (const p of Object.values(S.players)) if (!p.left && fresh(p)) ids.add(p.id);
  for (const id of ids) if (S.room?.kicked?.[id]) ids.delete(id);
  return [...ids].map(id => S.players[id] || { id, name: 'Player' });
}
function initialRunners() { return Object.keys(S.room.roles || {}).filter(id => S.room.roles[id] === 'r' && !S.room.kicked?.[id]); }
function outcome() {
  const r = S.room;
  if (!r || r.phase === 'lobby') return null;
  if (r.phase === 'over') return { winner: r.winner, at: r.overAt };
  const runners = initialRunners(), left = runners.filter(id => !S.caught[id]);
  if (isAsn()) {
    const alive = r.ring.filter(id => !S.caught[id]);
    if (alive.length <= 1) return { winner: 'a', at: Math.max(r.startAt, ...Object.values(S.caught).map(c => c.at)) };
    if (clock() >= T().end) return { winner: 'a', at: T().end, timeUp: true };
    return null;
  }
  if (isKM()) {
    const lastAt = Math.max(r.startAt, ...Object.values(S.caught).map(c => c.at));
    const alive = id => !S.caught[id] && !r.kicked?.[id], ks = r.killers.filter(alive).length, inn = Object.keys(r.roles || {}).filter(id => !isKiller(id) && alive(id)).length;
    if (!ks) return { winner: 'r', at: lastAt };
    if (inn <= ks) return { winner: 'h', at: lastAt };
    if (clock() >= T().end) return { winner: 'r', at: T().end, timeUp: true };
    return null;
  }
  if (mode().cps) {
    const total = (r.settings.cps || []).length, got = Object.values(S.cpd);
    if (total && got.length >= total) return { winner: 'r', at: Math.max(...got.map(c => c.at)) };
  }
  if (runners.length && !left.length) return { winner: 'h', at: Math.max(...runners.map(id => S.caught[id].at)) };
  if (clock() >= T().end) return { winner: mode().cps ? 'h' : 'r', at: T().end, timeUp: true };
  return null;
}
/* power-ups */
const pwSet = () => ({ ...DEFAULTS.pw, ...(S.room?.settings?.pw || {}) });
function pwUsed(k) { const m = S.players[S.me] || {}; return m.pu && m.pu.round === S.room.round ? m.pu[k] || 0 : 0; }
const pwLeft = k => pwSet().uses - pwUsed(k);
function pwSpend(k, extra) { const m = S.players[S.me] || {}, rd = S.room.round; const pu = m.pu && m.pu.round === rd ? { ...m.pu } : { round: rd }; pu[k] = (pu[k] || 0) + 1; pubMe({ ...extra, pu }); sfx('power'); }
function usePower(k) {
  const n = clock(), t = T(), rd = S.room.round, me = S.players[S.me] || {};
  if (isPaused()) return toast('The hunt is paused');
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
    S.picking = { k: 'decoy', until: now() + 30000 };
    toast('Tap the map where you want your fake ping to show');
  } else if (k === 'radar') {
    if (n < t.hunt) return toast('Radar unlocks when the head start ends');
    const ev = { k: 'radar', eid: rid(10), by: S.me, at: n, round: rd };
    pwSpend('radar'); pub('e', ev, false); onEvent(ev);
  } else if (k === 'sniff') {
    if (n < t.hunt) return toast('Sniff unlocks when the head start ends');
    pwSpend('sniff'); S.sniffUntil = now() + 20000; say('Sniffing for runners.');
  } else if (k === 'smoke' || k === 'double') {
    if (nextPingAt(n) == null && n >= t.hunt) return toast('There are no more pings this hunt');
    const f = k === 'smoke' ? ['sk', 'sr'] : ['wk', 'wr'];
    if (me[f[1]] === rd && me[f[0]] === kNext) return toast(`${POWERS[k].name} is already set for the next ping`);
    pwSpend(k, { [f[0]]: kNext, [f[1]]: rd });
    toast(k === 'smoke' ? 'Smoke screen on. Your next ping will be a fuzzy circle.' : 'Double ping on. Your next ping shows a fake pin too.'); say(POWERS[k].name + ' on.');
  } else if (k === 'scout') {
    pwSpend('scout'); S.scoutUntil = now() + SCOUT; say(isAsn() ? 'Scouting your hunter.' : 'Scouting the hunters.');
  } else if (k === 'blackout') {
    if (n < t.hunt) return toast('Blackout unlocks when the head start ends');
    const ev = { k: 'blackout', eid: rid(10), by: S.me, at: n, round: rd };
    pwSpend('blackout'); pub('e', ev, false); onEvent(ev);
  } else if (k === 'trap') {
    S.picking = { k: 'trap', until: now() + 30000 };
    toast('Tap the map where you want to hide your trap');
  } else if (k === 'quick') {
    if (n < t.hunt) return toast('Quick ping unlocks when the head start ends');
    const i = pingIdx(n) + 1, next = t.pings[i];
    if (next == null) return toast('There are no more pings this hunt');
    if (S.quick[i]) return toast('The next ping is already coming early');
    if (next - now() <= QUICK_WARN + 5000) return toast('The next ping is almost here already');
    const tm = Math.max(now() + QUICK_WARN, next - MIN), mine = (S.players[S.me]?.qp || []).filter(q => q.round === rd);
    const ev = { k: 'quick', eid: rid(10), by: S.me, i, tm, at: n, round: rd };
    pwSpend('quick', { qp: [...mine, { i, tm, round: rd, at: n }] }); pub('e', ev, false); onEvent(ev);
  }
  render();
}
function placeTrap(pt) {
  S.picking = null;
  if (outside(pt)) return toast('Put the trap inside the zone');
  const rd = S.room.round, mine = (S.players[S.me]?.traps || []).filter(x => x.round === rd);
  pwSpend('trap', { traps: [...mine, { id: rid(6), pos: pt, round: rd, at: now() }] });
  toast('Trap hidden. You\u2019ll hear about it when a runner walks into it.'); say('Trap set.');
  render();
}
const trippedIds = () => { const rd = S.room.round, out = new Set(); for (const p of Object.values(S.players)) for (const x of p.trips || []) if (x.round === rd) out.add(x.id); return out; };
function liveTraps() {   // [{id, pos, owner}] not sprung yet this round
  const rd = S.room?.round, used = trippedIds(), out = [];
  for (const p of Object.values(S.players)) for (const x of p.traps || []) if (x.round === rd && !used.has(x.id)) out.push({ ...x, owner: p.id });
  return out;
}
function checkTraps() {   // runs on the runner's phone: did I just walk into one?
  if (!S.loc || roleOf(S.me) !== 'r' || isAsn() || mode().killer) return;
  const here = [S.loc.lat, S.loc.lng], rd = S.room.round;
  for (const x of liveTraps()) {
    if (roleOf(x.owner) !== 'h' || dist(here, x.pos) > TRAP_R + Math.min(15, (S.loc.acc || 10) / 2)) continue;
    const mine = (S.players[S.me]?.trips || []).filter(y => y.round === rd);
    pubMe({ trips: [...mine, { id: x.id, round: rd, at: now() }], pl: here, plr: rd, pt: now(), pr: rd, pgk: null, pfk: null, p2k: null });
    const ev = { k: 'trap', eid: rid(10), by: S.me, owner: x.owner, id: x.id, at: now(), round: rd };
    pub('e', ev, false); onEvent(ev);
    return;
  }
}
function onTrap(m) {
  if (now() - m.at > 30000) return;
  if (m.by === S.me) { toast('You walked into a hidden trap! The hunters just saw where you are.', 'h'); sfx('warn'); say('Trap! The hunters just saw where you are.'); }
  else if (roleOf(S.me) === 'h') { toast(`${nameOf(m.by)} walked into ${m.owner === S.me ? 'your' : nameOf(m.owner) + '\u2019s'} trap! Their spot is on your map.`, 'h'); sfx('radar'); say(`${nameOf(m.by)} walked into a trap.`); }
}
function placeDecoy(pt) {
  const n = clock(), t = T(), kNext = n < t.hunt ? 0 : pingIdx(n) + 1;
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
  return { ok: d <= allow, d, why: mLabel(d) + ' away' };
}
function inRange(id) {   // checked only when you confirm, and without saying how far, so the list can't be used to find people
  const g = tagGap(id);
  if (!g || g.ok) return true;
  toast(!S.loc ? 'Waiting for your GPS. Try again in a moment.' : `Too far apart to count. You need to be within ${mLabel(S.room.settings.range)}.`);
  return false;
}
const center = () => isPoly() ? centroid(S.room.settings.poly) : (S.room?.settings?.center || (S.loc ? [S.loc.lat, S.loc.lng] : null));
const outside = pos => {
  if (isPoly()) return !inPoly(pos, zonePolyAt(clock()));
  const n = clock(), c = zoneC(n); return !!c && dist(pos, c) > radiusAt(n);
};

/* What can I see of player p right now? */
function seen(p) {
  const r = S.room, n = clock(), rn = now();
  if (p.id === S.me) return S.loc ? { kind: 'me', pos: [S.loc.lat, S.loc.lng] } : null;
  const live = p.loc && fresh(p) ? [p.loc.lat, p.loc.lng] : null;
  let my = roleOf(S.me); const their = roleOf(p.id);
  if (r && mode().jail && my === 'x' && r.roles?.[S.me] === 'r' && !outcome()) my = 'r';   // in jail: you still only see what a runner sees
  if (!r || r.phase === 'lobby' || outcome() || my === 'x') return live && { kind: 'live', pos: live };
  if (isKM()) {   // Hidden killer: everyone is pinged to everyone
    if (their === 'x' || n < T().hunt) return null;
    if (live && (r.settings.live || outside(live))) return { kind: 'live', pos: live, out: !r.settings.live };
    return p.pr === r.round && p.pl ? { kind: 'ping', pos: p.pl, age: rn - p.pt, fog: 0, ghost: false, pos2: null } : null;
  }
  if (their === 'x') return null;
  if (S.scoutUntil > rn && my === 'r' && live && (isAsn() ? p.id === hunterOf(S.me) : their === 'h')) return { kind: 'live', pos: live, scout: true };
  if (isAsn()) {
    if (p.id !== targetOf(S.me) || n < T().hunt) return null;
    if (live && outside(live)) return { kind: 'live', pos: live, out: true };
    return p.pr === r.round && p.pl ? { kind: 'ping', pos: p.pl, age: rn - p.pt, fog: p.pfk === p.pk ? SMOKE_R : 0, ghost: p.pgk != null && p.pgk === p.pk, pos2: p.p2k === p.pk ? p.p2 : null } : null;
  }
  if (my === their) return my === 'r' && mode().squads && squadOf(p.id) !== squadOf(S.me) ? null : live && { kind: 'live', pos: live };
  if (n < T().hunt) return null;
  if (my === 'h' && live && outside(live)) return { kind: 'live', pos: live, out: true };
  if (r.settings.live && live && (my === 'h' || (my === 'r' && mode().twoWay))) return { kind: 'live', pos: live };   // live tracking
  if ((my === 'h') || (my === 'r' && mode().twoWay)) {
    if (p.pr === r.round && p.pl) return { kind: 'ping', pos: p.pl, age: rn - p.pt, fog: their === 'r' ? Math.max(mode().fog || 0, p.pfk === p.pk ? SMOKE_R : 0) : 0, ghost: p.pgk != null && p.pgk === p.pk, pos2: their === 'r' && p.p2k === p.pk ? p.p2 : null };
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
  return r.phase === 'lobby' || (r.phase === 'live' && !!r.startAt && clock() < T().hunt);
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
  S.modalFrom = document.activeElement;
  $('#m-title').textContent = title; $('#m-body').innerHTML = body; $('#m-body').onclick = null;
  const act = $('#m-act'); act.innerHTML = '';
  for (const a of actions) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = a.label; b.className = a.cls || 'btn';
    b.onclick = () => { if (a.run?.() !== false) closeModal(); };
    act.append(b);
  }
  $('#modal').hidden = false;
  setTimeout(() => $('#m-title').focus({ preventScroll: true }), 30);   // screen readers start reading at the title
}
function closeModal() { if ($('#modal').hidden) return; $('#modal').hidden = true; try { S.modalFrom?.focus?.({ preventScroll: true }); } catch {} }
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
let tiles = null;
function setTiles() {
  if (!TILES || tiles) return;
  tiles = L.tileLayer(TILES, { maxZoom: 19, attribution: '\u00a9 <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
}
const bigOn = () => LS.get('prowl.big', false);
function phoneText() {
  if (!CSS.supports('font', '-apple-system-body')) return 1;
  const e = document.createElement('div'); e.style.cssText = 'font:-apple-system-body;position:absolute;visibility:hidden'; document.body.append(e);
  const px = parseFloat(getComputedStyle(e).fontSize) || 17; e.remove(); return px / 17;
}
function applyText() {
  const f = Math.min(1.45, Math.max(1, Math.min(1.3, phoneText())) * (bigOn() ? 1.2 : 1));
  document.documentElement.style.setProperty('--fs', f.toFixed(3));
  document.body.classList.toggle('bigtext', f > 1.01);
}
function setBig(on) { LS.set('prowl.big', on); applyText(); toast(on ? 'Larger text on' : 'Larger text off'); render(); }
function setUnits(u) { LS.set('prowl.units', u); S.room && (document.querySelector('#l-sum')._h = null); toast(u === 'ft' ? 'Distances in feet and miles' : 'Distances in meters'); render(); }
/* Options: settings that only affect this phone */
function openOptions() {
  const row = (id, t, d, on) => `<button class="tog" id="${id}" role="switch" aria-checked="${on}"><span class="tx"><b>${t}</b><span>${d}</span></span><i class="sw ${on ? 'on' : ''}"></i></button>`;
  const html = () => row('op-voice', 'Voice announcements', 'Says pings, warnings and catches out loud.', voiceOn()) +
    row('op-sound', 'Sound effects', 'Beeps for pings, the countdown and catches. Vibration stays on.', soundOn()) +
    row('op-sun', 'Sunlight mode', 'A light, high-contrast look for bright sun.', sunOn()) +
    row('op-big', 'Larger text', 'Makes all text bigger. Prowl also follows your iPhone\u2019s text size.', bigOn()) +
    `<div class="lbl">Distances</div><div class="segs" style="--n:2" role="group" aria-label="Distances"><button class="opt ${unitsFt() ? '' : 'on'}" id="op-m" data-u="m" aria-pressed="${!unitsFt()}">Meters</button><button class="opt ${unitsFt() ? 'on' : ''}" id="op-ft" data-u="ft" aria-pressed="${unitsFt()}">Feet and miles</button></div>`;
  modal({ title: 'Options', body: `<p class="mut">These only change things on your phone.</p><div class="opts">${html()}</div>`, actions: [{ label: 'Done', cls: 'btn primary' }] });
  $('#m-body').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'op-voice') setVoice(!voiceOn());
    else if (b.id === 'op-sound') setSound(!soundOn());
    else if (b.id === 'op-sun') setSun(!sunOn());
    else if (b.id === 'op-big') setBig(!bigOn());
    else if (b.dataset.u) setUnits(b.dataset.u);
    else return;
    $('#m-body .opts').innerHTML = html();
  };
}
function setSun(on) {
  LS.set('prowl.sun', on);
  document.body.classList.toggle('sun', on);
  document.querySelector('meta[name=theme-color]').content = on ? '#f4f2ec' : '#0f1113';
  setTiles(); toast(on ? 'Sunlight mode on' : 'Sunlight mode off'); render();
}
document.body.classList.toggle('sun', sunOn());
applyText();
if (sunOn()) document.querySelector('meta[name=theme-color]').content = '#f4f2ec';
setTiles();
/* The zone gets its own drawing layer with a wide margin around the screen (1.5 screens each way), so a
   pinch or a turned map shows zone that's already drawn instead of blank edges until you let go. */
const zoneR = L.svg({ padding: 1.5 });
const zoneMask = L.polygon([], { renderer: zoneR, stroke: false, fillColor: '#000', fillOpacity: .42, interactive: false }).addTo(map);
const zoneNow = L.circle([0, 0], { renderer: zoneR, radius: 1, color: '#ffd400', weight: 3, fill: false, interactive: false });
const zoneNext = L.circle([0, 0], { renderer: zoneR, radius: 1, color: '#ffd400', weight: 2, dashArray: '6 8', opacity: .7, fill: false, interactive: false });
const zonePolyNow = L.polygon([], { renderer: zoneR, color: '#ffd400', weight: 3, fill: false, interactive: false });
const zonePolyNext = L.polygon([], { renderer: zoneR, color: '#ffd400', weight: 2, dashArray: '6 8', opacity: .7, fill: false, interactive: false });
let zoneKey = '', zooming = false;
map.on('zoomstart', () => { zooming = true; });
map.on('zoomend', () => { zooming = false; zoneKey = ''; drawZone(); });
const fogs = {};
map.on('click', e => {
  const pt = [+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)];
  if (S.view === 'edit') {
    if (S.editShape === 'draw' || S.editShape === 'final') { S.draft.push(pt); render(); }
    if (S.editShape === 'jail') { S.draft = [pt]; render(); return; }
    if (S.editShape === 'cps') { if (S.draft.length >= CP_MAX) toast(`Up to ${CP_MAX} checkpoints`); else { S.draft.push(pt); render(); } }
    return;
  }
  if (S.view === 'game' && S.picking?.k === 'decoy') return placeDecoy(pt);
  if (S.view === 'game' && S.picking?.k === 'trap') return placeTrap(pt);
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
  const d = S.draft, jl = S.editShape === 'jail', cps = S.editShape === 'cps' || jl, fin = S.editShape === 'final', draw = S.editShape === 'draw' || cps || fin;
  if (cps) edLine.remove(); else edLine.setLatLngs(d).addTo(map);
  if (edMk.length !== d.length) {
    edMk.forEach(m => m.remove());
    edMk = d.map((p, i) => {
      const m = L.marker(p, { draggable: true, keyboard: false, icon: L.divIcon({ className: cps ? 'vtx cpv' : 'vtx', html: `<i>${jl ? 'J' : cps ? i + 1 : ''}</i>`, iconSize: [30, 30], iconAnchor: [15, 15] }) }).addTo(map);
      m.on('drag', e => { S.sqFollow = false; const ll = e.target.getLatLng(); S.draft[i] = [+ll.lat.toFixed(6), +ll.lng.toFixed(6)]; edLine.setLatLngs(S.draft); });
      return m;
    });
  } else edMk.forEach((m, i) => m.setLatLng(d[i]));
  $('#e-title').textContent = jl ? 'Place the jail' : cps ? 'Place checkpoints' : fin ? 'Draw the final zone' : draw ? 'Draw your border' : 'Adjust your square';
  $('#e-hint').textContent = jl ? (d.length ? 'Drag the jail to move it, or tap somewhere else. Pick a spot inside the zone that everyone can reach.' : 'Tap the map where the jail should be. Caught runners wait there.') : fin
    ? (d.length < 3 ? `Tap inside the yellow border to drop corners where the game should end up (${d.length} so far, need at least 3).` : `${d.length} corners. Drag them to where the zone should finish, or Clear and tap your own. Keep it inside the border.`)
    : cps
    ? (d.length ? `${d.length} checkpoint${d.length === 1 ? '' : 's'}. Tap to add more (3 to 6 works well), drag to move. Keep them inside the zone.` : 'Tap the map to drop checkpoints inside your zone. Runners have to reach every one.')
    : draw
    ? (d.length < 3 ? `Tap the map to drop corners around your play area (${d.length} so far, need at least 3).` : `${d.length} corners. Tap to add more, or drag any corner to move it.`)
    : S.sqFollow ? 'Turn the map with the slider so the streets run straight up. The square turns with it. Then drag corners to fine-tune.'
    : 'Drag the corners to line the border up with streets, fences or paths.';
  $('#e-undo').hidden = !draw || jl; $('#e-clear').hidden = !draw || jl;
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
  if (!c || S.view === 'home' || S.view === 'wait' || (S.view === 'edit' && S.editShape !== 'cps' && S.editShape !== 'final' && S.editShape !== 'jail')) { zoneKey = ''; zoneMask.setLatLngs([]); zoneNow.remove(); zoneNext.remove(); zonePolyNow.remove(); zonePolyNext.remove(); return; }
  const world = [[85, -180], [85, 180], [-85, 180], [-85, -180]], n = S.replay ? S.room.startAt + S.replay.t : clock();
  if (zooming) return;   // redrawing mid-pinch makes the zone jump; it's redrawn when the zoom ends
  const key = [S.view, isPoly() ? JSON.stringify(zonePolyAt(n)) + '|' + JSON.stringify(nextZonePoly(n)) : zoneC(n).join() + '|' + radiusAt(n) + '|' + nextRadius(n) + '|' + zoneC(nextPingAt(n) ?? n).join(), r.phase, !!outcome(), S.editShape].join('|');
  if (key === zoneKey) return;
  zoneKey = key;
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
  const cn = zoneC(n), cx = r.phase === 'lobby' ? c : zoneC(nextPingAt(n) ?? n);
  zoneMask.setLatLngs([world, circlePts(cn, rad)]);
  zoneNow.setLatLng(cn).setRadius(rad).addTo(map);
  if (nx < rad - 1 && !outcome()) zoneNext.setLatLng(cx).setRadius(nx).addTo(map); else zoneNext.remove();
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
    const html = `<div class="${cls}">${avt(p.id, p.name)}<span class="plabel">${esc(label)}</span></div>`;
    const spoken = `${v.kind === 'me' ? 'You' : p.name}, ${role === 'h' ? 'hunter' : role === 'r' ? 'runner' : 'out'}${v.kind === 'ping' ? ', pinged ' + ago(v.age) : v.out ? ', outside the zone' : ''}`;
    const spots = [[p.id, v.pos]]; if (v.pos2) spots.push([p.id + '~2', v.pos2]);   // Double ping: two identical pins
    for (const [key, pos] of spots) {
      keep.add(key);
      let m = S.mk[key];
      if (!m) { m = S.mk[key] = L.marker(pos, { icon: L.divIcon({ className: 'pinw', html, iconSize: [34, 34], iconAnchor: [17, 17] }), zIndexOffset: v.kind === 'me' ? 1000 : 0, keyboard: false }).addTo(map); m._h = html; }
      else { m.setLatLng(pos); if (m._h !== html) { m.setIcon(L.divIcon({ className: 'pinw', html, iconSize: [34, 34], iconAnchor: [17, 17] })); m._h = html; } }
      if (m._icon && m._icon.getAttribute('aria-label') !== spoken) { m._icon.setAttribute('aria-label', spoken); m._icon.setAttribute('role', 'img'); }
      if (v.kind === 'ping' && m._rip !== p.pt) { if (v.age < 4000 && S.view === 'game') ripple(pos, role); m._rip = p.pt; }
      if (v.fog) { (fogs[key] ||= L.circle(pos, { radius: v.fog, color: '#2fc4ff', weight: 2, dashArray: '4 6', fillOpacity: .12, interactive: false }).addTo(map)).setLatLng(pos).setRadius(v.fog); }
      else if (fogs[key]) { fogs[key].remove(); delete fogs[key]; }
    }
  }
  for (const id of Object.keys(S.mk)) if (!keep.has(id)) { S.mk[id].remove(); delete S.mk[id]; }
  for (const id of Object.keys(fogs)) if (!keep.has(id)) { fogs[id].remove(); delete fogs[id]; }
}
let jailMk = null, jailCirc = null;
const sceneMk = {};
function drawJail() {
  const show = S.room && mode().jail && ['lobby', 'game', 'over'].includes(S.view) && !S.replay, pos = show && jailPos();
  if (!pos) { jailMk?.remove(); jailCirc?.remove(); jailMk = jailCirc = null; }
  else {
    const n = S.room.phase === 'lobby' ? 0 : initialRunners().filter(id => S.caught[id]).length;
    const html = `<div class="jail">${ico('i-jail')}<span class="plabel">Jail${n ? ' \u00b7 ' + n + ' inside' : ''}</span></div>`;
    if (!jailMk) { jailMk = L.marker(pos, { icon: L.divIcon({ className: 'pinw', html, iconSize: [32, 32], iconAnchor: [16, 16] }), keyboard: false, interactive: false, zIndexOffset: -150 }).addTo(map); jailMk._h = html; jailCirc = L.circle(pos, { radius: JAIL_R, color: '#ff4f2b', weight: 2, dashArray: '4 5', fillOpacity: .08, interactive: false }).addTo(map); }
    jailMk.setLatLng(pos); jailCirc.setLatLng(pos);
    if (jailMk._h !== html) { jailMk.setIcon(L.divIcon({ className: 'pinw', html, iconSize: [32, 32], iconAnchor: [16, 16] })); jailMk._h = html; }
  }
  // Hidden killer: where each takedown happened
  const keep = new Set();
  if (S.room && isKM() && ['game', 'over'].includes(S.view) && !S.replay) {
    const t = T();
    for (const [id, c] of Object.entries(S.caught)) {
      if (c.how !== 'kill' || !c.pos) continue;
      keep.add(id);
      if (!sceneMk[id]) sceneMk[id] = L.marker(c.pos, { icon: L.divIcon({ className: 'pinw', html: `<div class="rpx">\u2715<span class="plabel">${esc(nameOf(id))} \u00b7 ${fmt(gt(c.at) - t.hunt)}</span></div>`, iconSize: [28, 28], iconAnchor: [14, 14] }), keyboard: false, interactive: false }).addTo(map);
    }
  }
  for (const id of Object.keys(sceneMk)) if (!keep.has(id)) { sceneMk[id].remove(); delete sceneMk[id]; }
}
const trapMk = {};
function drawTraps() {
  const show = S.view === 'game' && roleOf(S.me) === 'h' && !S.replay, list = show ? liveTraps() : [], keep = new Set();
  for (const x of list) {
    keep.add(x.id);
    if (!trapMk[x.id]) trapMk[x.id] = L.marker(x.pos, { icon: L.divIcon({ className: 'pinw', html: `<div class="trap">${ico('i-trap')}<span class="plabel">${esc(x.owner === S.me ? 'Your trap' : nameOf(x.owner) + '\u2019s trap')}</span></div>`, iconSize: [26, 26], iconAnchor: [13, 13] }), keyboard: false, interactive: false, zIndexOffset: -200 }).addTo(map);
  }
  for (const id of Object.keys(trapMk)) if (!keep.has(id)) { trapMk[id].remove(); delete trapMk[id]; }
}
const cpMk = [];
function drawCps() {
  const r = S.room, list = r && mode().cps && ['lobby', 'game', 'over'].includes(S.view) ? (r.settings.cps || []) : [];
  while (cpMk.length > list.length) cpMk.pop().remove();
  list.forEach((c, i) => {
    const got = S.cpd[i] && (!S.replay || gt(S.cpd[i].at) <= S.room.startAt + S.replay.t) ? S.cpd[i] : null, holding = S.hold[i];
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
  fitPts(isPoly() ? zonePolyAt(clock()) : circlePts(zoneC(clock()), radiusAt(clock())), top, bottom);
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
    const role = r.roles[id], html = `<div class="pin ${role}${role === 'r' ? tcls(id) : ''}">${avt(id)}<span class="plabel">${esc(nameOf(id))}</span></div>`;
    R.dots[id] = L.marker(all[0], { icon: L.divIcon({ className: 'pinw', html, iconSize: [34, 34], iconAnchor: [17, 17] }), keyboard: false, interactive: false });
  }
  for (const [id, c] of Object.entries(S.caught)) {
    const tr = trackOf(id), pos = tr && posAt(tr, gt(c.at) - r.startAt);
    if (pos) R.xs.push({ at: gt(c.at) - r.startAt, m: L.marker(pos, { icon: L.divIcon({ className: 'pinw', html: `<div class="rpx">\u2715<span class="plabel">${esc(nameOf(id))} caught</span></div>`, iconSize: [28, 28], iconAnchor: [14, 14] }), keyboard: false, interactive: false }) });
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
    const c = S.caught[id], gone = c && !mode().convert && gt(c.at) - r.startAt < R.t;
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
  if (v !== 'game') { $('#count').hidden = true; $('#black').hidden = true; $('#pause').hidden = true; }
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
  drawZone(); drawPlayers(); drawCps(); drawTraps(); drawJail(); syncCompass();
}
/* home: front screen, play hub and settings page */
const installed = () => !!(navigator.standalone || matchMedia('(display-mode: standalone)').matches);
function homePage(p) {
  if (S.page === p) return;
  S.page = p; render();
  setTimeout(() => { const el = $('#pg-' + p); el.scrollTop = 0; el.querySelector('h2, .t-play')?.focus({ preventScroll: true }); }, 30);
}
function drawHome() {
  const p = S.page || 'title';
  for (const k of ['title', 'hub', 'set']) $('#pg-' + k).hidden = k !== p;
  const emo = S.emoji ? `<span class="em">${esc(S.emoji)}</span>` : esc(initials(S.name || '?'));
  if (p === 'title') {
    const who = S.name ? `Playing as <b>${S.emoji ? esc(S.emoji) + ' ' : ''}${esc(S.name)}</b>` : 'Tap Play to pick your name';
    if ($('#t-who')._h !== who) { $('#t-who').innerHTML = who; $('#t-who')._h = who; }
  }
  if (p === 'hub') {
    if ($('#h-emoji')._h !== emo) { $('#h-emoji').innerHTML = emo; $('#h-emoji')._h = emo; }
    const last = lastHunt();
    $('#h-rejoin').hidden = !last;
    if (last) $('#h-rejoin').textContent = 'Rejoin hunt ' + last;
    const rc = LS.get('prowl.rec', { h: 0, c: 0, w: 0 });
    $('#rc-h').textContent = rc.h; $('#rc-c').textContent = rc.c; $('#rc-w').textContent = rc.w;
    const modes = Object.entries(MODES).map(([k, m]) => `<button class="mode" type="button" data-mode="${k}"><i>${ico(MODE_IC[k])}</i><b>${m.name}</b><span>${MODE_TAG[k] || ''}</span></button>`).join('');
    if ($('#h-modes')._h !== modes) { $('#h-modes').innerHTML = modes; $('#h-modes')._h = modes; }
    $('#h-allmodes').textContent = `See all ${Object.keys(MODES).length}`;
  }
  if (p === 'set') drawSetPage(emo);
}
const MODE_TAG = { pack: 'Caught runners join the hunters', elim: 'Caught runners are out', fog: 'Pings show a fuzzy area', duel: 'Runners see hunters too', squads: 'Runners play in teams', assassin: 'Everyone has a secret target', points: 'Race to every checkpoint', killer: 'Find the secret killer', jail: 'Break your team out of jail' };
function drawSetPage(emo) {
  const tg = (id, t, d, on) => `<button class="it" id="${id}" type="button" role="switch" aria-checked="${on}"><span class="tx"><b>${t}</b>${d ? `<span>${d}</span>` : ''}</span><i class="sw ${on ? 'on' : ''}"></i></button>`;
  const html = `<div class="sgrp">You</div><div class="scard"><button class="it" id="st-me" type="button"><span class="av r embtn sm">${emo}</span><span class="tx"><b>${esc(S.name || 'No name yet')}</b><span>Name and map pin emoji</span></span><span class="ch">Edit \u203a</span></button></div>
    <div class="sgrp">Sound</div><div class="scard">${tg('st-sound', 'Sound effects', 'Pings, catches and the countdown', soundOn())}${tg('st-voice', 'Voice announcements', 'Reads pings, warnings and catches out loud', voiceOn())}</div>
    <div class="sgrp">Display</div><div class="scard">${tg('st-sun', 'Sunlight mode', 'A light, high-contrast look for bright sun', sunOn())}${tg('st-big', 'Larger text', 'Prowl also follows your iPhone\u2019s text size', bigOn())}
      <div class="it"><span class="tx"><b>Distances</b></span><span class="segs2" role="group" aria-label="Distances"><button type="button" id="st-ft" class="${unitsFt() ? 'on' : ''}" aria-pressed="${unitsFt()}">Feet</button><button type="button" id="st-m" class="${unitsFt() ? '' : 'on'}" aria-pressed="${!unitsFt()}">Meters</button></span></div></div>
    <div class="sgrp">Help</div><div class="scard"><button class="it" id="st-how" type="button"><span class="tx"><b>How to play</b></span><span class="ch">\u203a</span></button>${installed() ? '' : '<button class="it" id="st-install" type="button"><span class="tx"><b>Install Prowl on your phone</b></span><span class="ch">\u203a</span></button>'}</div>
    <p class="fine setfoot">These settings only change things on your phone.</p>`;
  if ($('#set-body')._h !== html) { $('#set-body').innerHTML = html; $('#set-body')._h = html; }
}
function showGuide() { modal({ title: 'How to play', body: `<div class="how">${$('#tpl-how').innerHTML}</div>`, actions: [{ label: 'Got it', cls: 'btn primary' }] }); }
function showInstall() {
  modal({ title: 'Install Prowl', body: '<p>Prowl works best from your Home Screen, like a normal app.</p><ol class="steps2"><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button (the square with an arrow).</li><li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Open Prowl from its new icon.</li></ol><p class="mut">On Android, use the browser menu and tap <b>Install app</b> or <b>Add to Home screen</b>.</p>', actions: [{ label: 'Got it', cls: 'btn primary' }] });
}
function editMe() {
  modal({
    title: 'Your player', body: `<p class="mut">Your name and emoji show on the map and in the player list.</p><div class="namerow"><button type="button" id="m-emo" class="av r embtn">${S.emoji ? `<span class="em">${esc(S.emoji)}</span>` : esc(initials(S.name || '?'))}</button><input id="m-name" maxlength="18" placeholder="Type your name" value="${esc(S.name)}" autocomplete="nickname"></div>`,
    actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'Save', cls: 'btn primary', run: () => { const v = $('#m-name').value.trim().slice(0, 18); if (!v) { toast('Type a name first'); return false; } S.name = v; LS.set('prowl.name', v); $('#h-name').value = v; render(); } }],
  });
  $('#m-emo').onclick = () => { const v = $('#m-name').value.trim().slice(0, 18); if (v) { S.name = v; LS.set('prowl.name', v); $('#h-name').value = v; } pickEmoji(); };
  setTimeout(() => $('#m-name')?.focus(), 250);
}
function modeInfo(k) {
  const m = MODES[k];
  modal({ title: m.name, body: `<div class="minfo"><span class="mi">${ico(MODE_IC[k])}</span><p>${U(m.desc)}</p></div><p class="mut">The host picks the mode in the lobby: Match settings \u203a Game mode.</p>`, actions: [{ label: 'Create a hunt', cls: 'btn', run: () => { closeModal(); $('#h-create').click(); } }, { label: 'Got it', cls: 'btn primary' }] });
}
function allModes() {
  modal({ title: 'Game modes', body: `<div class="mlist">${Object.entries(MODES).map(([k, m]) => `<div class="mdc"><span class="mi">${ico(MODE_IC[k])}</span><span class="tx"><b>${m.name}</b><span>${U(m.desc)}</span></span></div>`).join('')}</div>`, actions: [{ label: 'Close', cls: 'btn primary' }] });
}
function playerRow(p, extra) {
  const role = roleOf(p.id);
  const tags = (p.id === S.me ? '<span class="tag">you</span>' : '') + (S.room?.host === p.id ? '<span class="tag">host</span>' : '');
  const more = isHost() && p.id !== S.me ? `<button class="more" data-menu="${esc(p.id)}" aria-label="Host options for ${esc(p.name)}">${ico('i-more')}</button>` : '';
  const av = p.id === S.me && S.room?.phase === 'lobby' ? `<button class="av mine ${role}${role === 'r' ? tcls(p.id) : ''}" data-emoji aria-label="Change your emoji">${avt(p.id, p.name)}</button>` : `<div class="av ${role}${role === 'r' ? tcls(p.id) : ''}">${avt(p.id, p.name)}</div>`;
  return `<li>${av}<div class="pinfo"><b>${esc(p.name)}${tags}</b>${extra}</div>${more}</li>`;
}
function zoneSummary(s) {
  const shape = s.shape || 'circle';
  if (shape === 'circle') { const a = mLabel(s.r0), b = mLabel(s.r1); return ['Zone \u00b7 circle', (a.split(' ')[1] === b.split(' ')[1] ? a.split(' ')[0] : a) + '\u2192' + b]; }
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
function markTab(tab) { for (const b of document.querySelectorAll('#s-tabs [data-tab]')) { b.classList.toggle('a', b.dataset.tab === tab); b.setAttribute('aria-selected', b.dataset.tab === tab); } }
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
  $('#l-locwarn').hidden = !S.locErr; $('#l-locwarn').textContent = S.locErr || '';
  const hostRec = S.players[r.host];
  $('#l-takeover').hidden = host || (hostRec && now() - hostRec.t < 75000 && !hostRec.left);
  // match summary card
  $('#l-micon').innerHTML = ico(MODE_IC[s.mode] || 'i-paw');
  $('#l-mname').textContent = (MODES[s.mode] || MODES.pack).name;
  $('#l-msettings').lastChild.textContent = host ? 'Match settings' : 'View rules';
  const ncp = (s.cps || []).length;
  const extras = [s.live && 'Live tracking', s.mz && 'Moving zone', s.frenzy && 'Frenzy', s.range && `Catch ${mLabel(s.range)}`, M.squads && `${nsq()} squads`, M.cps && `${ncp} checkpoint${ncp === 1 ? '' : 's'}`].filter(Boolean).join(' \u00b7 ') || 'None';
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
    const gps = !p.loc ? '<span class="bad">no location yet</span>' : p.loc.acc > 40 ? `<span class="warn-t">weak GPS (\u00b1${mLabel(p.loc.acc).replace(' ', '\u00a0')})</span>` : `GPS\u00a0\u00b1${p.loc.acc ? mLabel(p.loc.acc).replace(' ', '\u00a0') : '?'}`;
    const status = `<span>${rdy}${rdy ? ' \u00b7 ' : ''}${gps}</span>`;
    let chip = M.assassin || M.killer ? `<span class="chip asn">${M.killer ? 'Secret role' : 'Assassin'}</span>`
      : `<div class="seg2" role="group" aria-label="Role for ${esc(p.name)}">${['h', 'r'].map(x => `<button class="${role === x ? 'on ' + x : ''}" data-role="${esc(p.id)}" data-to="${x}" ${host ? '' : 'disabled'} aria-pressed="${role === x}">${x === 'h' ? 'Hunter' : 'Runner'}</button>`).join('')}</div>`;
    if (role === 'r' && M.squads) {
      const n = squadOf(p.id);
      chip = `<button class="chip sq t${n}" data-team="${esc(p.id)}" ${host || p.id === S.me ? '' : 'disabled'} aria-label="Squad for ${esc(p.name)}">${SQUADS[n]}</button>` + chip;
    }
    return playerRow(p, status).replace('</li>', `<div class="chips">${chip}</div></li>`);
  }).join('');
  $('#l-even').hidden = !host || !M.squads;
  $('#l-shuffle').hidden = !host || !!M.assassin || !!M.killer;
  $('#l-lock').hidden = !host; $('#l-lock').textContent = r.locked ? 'Unlock' : 'Lock';
  $('#l-locked').hidden = !r.locked;
  $('#l-sqtip').hidden = !M.squads;
  // your powers
  $('#l-loadrow').hidden = !pw.on || !!M.killer;
  if (pw.on && !M.killer) {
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
const M_killer_note = s => MODES[s.mode]?.killer ? '<p class="sdesc">Power-ups aren\u2019t used in Hidden killer.</p>' : '';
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
    `<button class="mdc ${s.mode === k ? 'on' : ''}" data-set="mode" data-val="${k}" ${dis}><span class="mi">${ico(MODE_IC[k])}</span><span class="tx"><b>${m.name}</b><span>${U(m.desc)}</span></span><i class="radio"></i></button>`).join('') +
    (s.mode === 'squads' ? lbl('Number of squads') + seg('nsq', [2, 3, 4], s.nsq ?? DEFAULTS.nsq, x => x + ' squads') : ''));
  put('#s-time', `<h3 class="shd">Time</h3>` + timeline(s) +
    lbl('Head start') + seg('head', OPTS[0].vals, s.head, x => x, 'min') +
    lbl('Ping every') + seg('ping', OPTS[1].vals, s.ping, x => x, 'min') +
    lbl('Hunt length') + seg('dur', OPTS[2].vals, s.dur, x => x, 'min') +
    lbl('Final frenzy') + sw('frenzy', s.frenzy, 'Last 5 minutes go wild', 'Pings every 30 seconds and the zone jumps to its final size'));
  put('#s-zone', `<h3 class="shd">Zone</h3>` + lbl('Shape') + `<div class="shapes">${SHAPES.map(([k, l]) => `<button class="shp ${shape === k ? 'on' : ''}" data-set="shape" data-val="${k}" ${dis}>${SHAPE_SVG[k]}<b>${l}</b></button>`).join('')}</div>` +
    OPTS.filter(o => ['r0', 'r1', 'sq', 'fin'].includes(o.k) && o.shapes.includes(shape)).map(o => lbl(o.label) + seg(o.k, o.vals, s[o.k] ?? DEFAULTS[o.k], o.lab || mLabel)).join('') +
    lbl('Moving zone') + (canMove(s) ? sw('mz', s.mz, 'Zone moves as it shrinks', 'Each shrink lands somewhere new inside the old border, not in the middle. The dashed line shows where it\u2019s heading.')
      : `<p class="sdesc">${mode().cps ? 'Not available in Checkpoints mode.' : 'Works with circle and square zones, not drawn borders.'}</p>`));
  put('#s-extras', `<h3 class="shd">Extras</h3>` + lbl('Live tracking') + sw('live', s.live, 'Hunters see runners live', 'After the head start, hunters see every runner all the time instead of only at pings. Best for small areas like a park. Pings still shrink the zone, and ping-based powers are switched off.') + lbl('Catch range') + `<p class="sdesc">A catch only counts if the two phones are this close.</p>` + seg('range', [0, 20, 35, 50], s.range | 0, x => x ? mLabel(x) : 'Off'));
  put('#s-powers', `<h3 class="shd">Power-ups</h3>` + sw('pw.on', pw.on, 'Use power-ups this round', 'Players each pick 2 of the allowed ones') +
    (M_killer_note(s) + (pw.on ? (s.live ? `<p class="sdesc">Live tracking is on, so only Scout and Blackout can be used.</p>` : '') + ['r', 'h'].map(sd => lbl(sd === 'r' ? 'Runner powers allowed' : 'Hunter powers allowed') + `<div class="pgrid">${Object.keys(POWERS).filter(k => POWERS[k].side === sd).map(k => powCard(k, !!pw[k], `data-set="pw.${k}" data-val="toggle" ${dis}`)).join('')}</div>`).join('') +
      lbl('Uses of each power') + seg('pw.uses', [1, 2, 3], pw.uses) : '')));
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
  $('#l-jailrow').hidden = !mode().jail; $('#l-jailedit').hidden = !host;
  $('#l-jailinfo').textContent = s.jail ? (host ? 'Placed. Tap Place jail to move it.' : 'Placed by the host') : 'In the middle of the zone unless the host places it';
  const ncp = (s.cps || []).length;
  $('#l-cpinfo').textContent = ncp ? `${ncp} placed` : (host ? 'None yet. Tap Place checkpoints.' : 'The host is placing them');
  $('#l-cpedit').hidden = !host;
  spyTabs();
}
function drawGame() {
  const r = S.room, n = clock(), rn = now(), t = T(), my = roleOf(S.me), M = mode();
  const roleEl = $('#g-role');
  const mySq = my === 'r' ? squadOf(S.me) : null;
  roleEl.className = 'role ' + my + (mySq != null ? ' t' + mySq : '');
  if (isAsn()) { const tg = targetOf(S.me); roleEl.className = 'role ' + (my === 'r' ? 'h asn' : 'x'); roleEl.innerHTML = my === 'r' ? `<small>Your target</small>${esc(tg ? nameOf(tg) : 'Nobody')}` : '<small>You are</small>Out'; }
  else roleEl.innerHTML = `<small>${mySq != null ? esc(sqName(mySq)) : 'You are'}</small>${my === 'h' ? 'Hunter' : my === 'r' ? 'Runner' : 'Out'}`;
  if (isKM()) { const k = isKiller(S.me); roleEl.className = 'role ' + (my === 'x' ? 'x' : k ? 'h' : 'r'); roleEl.innerHTML = my === 'x' ? '<small>You are</small>Out' : k ? '<small>Secret role</small>Killer' : '<small>You are</small>Innocent'; }
  if (M.jail && my === 'x' && r.roles?.[S.me] === 'r') roleEl.innerHTML = '<small>You are</small>In jail';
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
    if (isKM()) { const mates = r.killers.filter(id => id !== S.me).map(nameOf); $('#count-s').textContent = isKiller(S.me) ? `You\u2019re the killer${mates.length ? ' with ' + mates.join(', ') : ''}. Tag people when nobody\u2019s looking.` : 'One of you is the killer. Stay alert.'; }
    else $('#count-s').textContent = isAsn() ? (my === 'r' ? `Your target is ${nameOf(targetOf(S.me))}. Someone is hunting you too.` : '') : my === 'h' ? 'You\u2019re a hunter. Stay put during the head start.' : my === 'r' ? 'You\u2019re a runner. Get ready to run.' : '';
  }
  const blind = S.blackUntil > rn && my !== 'x';
  $('#black').hidden = !blind;
  if (blind) $('#black-t').textContent = fmt(S.blackUntil - rn);
  drawPause();
  $('#g-phase').textContent = pre ? (my === 'h' ? 'Released in' : 'Head start') : 'Hunt ends in';
  $('#g-time').textContent = fmt((pre ? t.hunt : t.end) - n);
  const nextP = pre ? t.hunt : (nextPingAt(n) ?? t.end);
  const pingEl = $('#g-ping');
  pingEl.textContent = nextP < t.end ? fmt(nextP - n) : '\u2014';
  pingEl.classList.toggle('hot', nextP - n <= 30000 && nextP < t.end);
  const prevP = pre ? t.start : ([...t.pings].reverse().find(x => x <= n) ?? t.hunt);
  $('#g-pprog').style.width = (nextP < t.end ? Math.min(100, Math.max(0, (n - prevP) / Math.max(1, nextP - prevP) * 100)) : 100).toFixed(1) + '%';
  if (S.pocket) $('#pk-ping').textContent = r.paused ? 'The hunt is paused' : nextP < t.end ? (pre ? 'Hunt starts in ' : 'Next ping in ') + fmt(nextP - n) : 'Hunt ends in ' + fmt(t.end - n);

  const runners = initialRunners();
  const left = runners.filter(id => !S.caught[id]).length;
  const hunters = gamePlayers().filter(p => roleOf(p.id) === 'h').length;
  $('#g-runners').textContent = left; $('#g-hunters').textContent = hunters;
  $('#g-rlab').innerHTML = M.assassin || M.killer ? 'players<br>left' : M.jail ? 'runners<br>free' : 'runners<br>left';
  $('#g-htile').hidden = !!M.assassin || !!M.killer;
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
  const pw = pwSet(), mine = pw.on && my !== 'x' && !M.killer ? loadoutFor(M.assassin ? 'a' : my).pick : [];
  const meRec = S.players[S.me] || {}, kNext = pre ? 0 : pingIdx(n) + 1;
  const pwHtml = mine.map(k => {
    const left = pwLeft(k);
    const armed = (k === 'ghost' && meRec.gr === r.round && meRec.gk === kNext) || (k === 'decoy' && meRec.dr === r.round && meRec.dk === kNext) || (k === 'decoy' && S.picking?.k === 'decoy') || (k === 'trap' && S.picking?.k === 'trap') || (k === 'sniff' && S.sniffUntil > rn)
      || (k === 'smoke' && meRec.sr === r.round && meRec.sk === kNext) || (k === 'double' && meRec.wr === r.round && meRec.wk === kNext) || (k === 'scout' && S.scoutUntil > rn);
    const locked = n < t.start || isPaused() || (['radar', 'sniff', 'blackout', 'quick'].includes(k) && pre);
    return `<button class="pwb ${POWERS[k].side}${armed ? ' armed' : ''}" data-pw="${k}" ${left <= 0 || locked || armed ? 'disabled' : ''}><span class="pi">${ico(POW_IC[k])}</span><span class="pt"><b>${POWERS[k].name}</b><span>${armed ? 'Active' : left > 0 ? left + ' left' : 'Used'}</span></span></button>`;
  }).join('');
  const pwEl = $('#g-powers'); pwEl.hidden = !mine.length;
  if (pwEl._h !== pwHtml) { pwEl.innerHTML = pwHtml; pwEl._h = pwHtml; }

  // alerts
  let alert = null, cls = '';
  const holdI = Object.keys(S.hold)[0];
  if (S.locErr) { alert = S.locErr; cls = 'info'; }
  else if (S.picking) { alert = S.picking.k === 'trap' ? 'Tap the map where you want to hide your trap.' : 'Tap the map where you want your decoy ping to show.'; cls = 'info'; }
  else if (holdI != null) { alert = `Capturing checkpoint ${+holdI + 1}\u2026 stay here ${Math.max(0, Math.ceil((CP_HOLD - (rn - S.hold[holdI])) / 1000))} s`; cls = 'info'; }
  else if (S.scoutUntil > rn) { alert = `Scout: ${isAsn() ? 'your hunter is' : 'hunters are'} on your map for ${Math.ceil((S.scoutUntil - rn) / 1000)} s.`; cls = 'info'; }
  else if (S.sniffUntil > rn) {
    const rs = (isAsn() ? [targetOf(S.me)] : initialRunners()).filter(id => id && !S.caught[id]).map(id => S.players[id]).filter(p => p?.loc && fresh(p) && S.loc);
    const d = rs.length ? Math.min(...rs.map(p => dist([S.loc.lat, S.loc.lng], [p.loc.lat, p.loc.lng]))) : null;
    alert = d == null ? `Sniff: can\u2019t pick up ${isAsn() ? 'your target' : 'any runners'} right now.` : `Sniff: ${isAsn() ? 'your target' : 'nearest runner'} is about ${mLabel(d < 100 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 25) * 25)} away.`;
    cls = 'info';
  }
  if (!alert && isPaused()) { alert = null; }
  else if (!alert && S.loc && my !== 'x' && outside([S.loc.lat, S.loc.lng])) {
    alert = isAsn() ? 'You\u2019re outside the zone. Your hunter can see you live. Get back in!' : my === 'r' ? 'You\u2019re outside the zone. Hunters can see you live. Get back in!' : 'You\u2019re outside the zone. Head back in.';
    if (rn - S.outBeep > 12000) { S.outBeep = rn; sfx('warn'); if (rn - (S.outSaid || 0) > 25000) { S.outSaid = rn; say('You are outside the zone.'); } }
  } else if (!alert && pre) {
    alert = isAsn() ? (my === 'r' ? `Head start: spread out. Your target is ${nameOf(targetOf(S.me))}, and someone has you as theirs.` : null) : my === 'h' ? 'Stay where you are and let the runners get away.' : my === 'r' ? 'Run! Get away from the hunters and find a hiding spot.' : null; cls = 'info';
  }
  if (isKM() && pre && cls === 'info' && !S.locErr) alert = isKiller(S.me) ? 'Spread out. Nobody knows you\u2019re the killer.' : 'Spread out. One of you is the killer.';
  if (M.jail && !S.locErr && !pre) {
    const jailedMe = my === 'x' && r.roles?.[S.me] === 'r', nj = initialRunners().filter(id => S.caught[id]).length;
    if (jailedMe) { alert = 'You\u2019re in jail. Walk to the jail on your map and wait for a teammate to break you out.'; cls = 'info'; }
    else if (S.jailHold && my === 'r') { alert = `Breaking everyone out\u2026 stay ${Math.max(0, Math.ceil((JAIL_HOLD - (rn - S.jailHold)) / 1000))} s`; cls = 'info'; }
    else if (!alert && my === 'r' && S.freed[S.me] && rn - S.freed[S.me] < JAIL_SAFE) { alert = `You\u2019re free and safe for ${Math.ceil((JAIL_SAFE - (rn - S.freed[S.me])) / 1000)} s. Run!`; cls = 'info'; }
    else if (!alert && my === 'r' && nj) { alert = `${nj} in jail. Reach the jail to break ${nj === 1 ? 'them' : 'everyone'} out.`; cls = 'info'; }
  }
  const al = $('#g-alert'); al.hidden = !alert; al.textContent = alert || ''; al.className = 'alert ' + cls;

  const btn = $('#g-catch');
  btn.hidden = my === 'x';
  btn.disabled = isPaused();
  btn.className = 'btn big ' + (my === 'h' ? 'hunt' : 'run');
  btn.textContent = isAsn() ? 'Report a catch' : my === 'h' ? 'I caught someone' : 'I got caught';
  if (isAsn()) btn.className = 'btn big hunt';
  if (isKM()) { btn.className = 'btn big hunt'; btn.textContent = 'Accuse or report'; }

  $('#g-end').hidden = !isHost();
  $('#g-pause').hidden = !isHost() || !!r.paused || isPaused() || n < t.start;
  const list = gamePlayers().sort((a, b) => roleOf(a.id).localeCompare(roleOf(b.id)) || (squadOf(a.id) ?? 9) - (squadOf(b.id) ?? 9));
  const html = list.map(p => {
    const role = roleOf(p.id), c = S.caught[p.id];
    let st;
    if (isKM()) st = c ? (c.how === 'wrong' ? 'Out: wrong accusation' : c.how === 'caught' ? 'Caught. They were the killer' : `Taken out at ${fmt(gt(c.at) - t.hunt)}`) : 'Still in';
    else if (isAsn()) st = c ? `Out at ${fmt(gt(c.at) - t.hunt)}` : `Still in \u00b7 ${asnCatches(p.id)} catch${asnCatches(p.id) === 1 ? '' : 'es'}`;
    else if (c && M.jail) st = `In jail since ${fmt(gt(c.at) - t.hunt)}`;
    else if (c) st = `Caught by ${esc(nameOf(c.by))} at ${fmt(gt(c.at) - t.hunt)}`;
    else if (role === 'r') st = (M.squads ? esc(sqName(squadOf(p.id))) + ' \u00b7 ' : '') + (p.pr === r.round && p.pt ? `Last ping ${ago(rn - p.pt)}` : 'Not pinged yet');
    else st = `${((S.players[p.id]?.claims) || []).filter(x => x.round === r.round).length} catches`;
    if (!fresh(p)) st += ' \u00b7 <span class="bad">offline</span>';
    return playerRow(p, `<span>${st}</span>`);
  }).join('');
  if ($('#g-players')._h !== html) { $('#g-players').innerHTML = html; $('#g-players')._h = html; }
}
function drawPause() {
  const r = S.room, el = $('#pause'), n = now();
  const cd = !r.paused && r.resumeAt && n < r.resumeAt ? r.resumeAt - n : 0;
  const key = r.paused ? 'p' + r.paused.at : cd ? 'r' + r.resumeAt : '';
  if (S.pauseKey !== key) {   // announce once per change
    const was = S.pauseKey; S.pauseKey = key;
    if (r.paused && was !== undefined) { toast(isHost() ? 'Hunt paused for everyone' : 'The host paused the hunt'); sfx('warn'); say('The hunt is paused.'); }
  }
  el.hidden = !r.paused && !cd;
  if (el.hidden) return;
  $('#pz-t').textContent = r.paused ? 'Paused' : String(Math.ceil(cd / 1000));
  $('#pz-t').classList.toggle('num', !r.paused);
  $('#pz-s').textContent = r.paused ? (isHost() ? 'Timers, pings and the zone are frozen. Catches and powers wait until you resume.' : 'The host paused the hunt. Timers, pings and the zone are frozen until it resumes.') : 'Resuming. Get ready.';
  $('#pz-go').hidden = !r.paused || !isHost();
  $('#pz-for').textContent = r.paused ? 'Paused for ' + fmt(n - r.paused.at) : '';
  if (cd) {
    const c = String(Math.ceil(cd / 1000));
    if (S.pzSaid !== r.resumeAt + c) { S.pzSaid = r.resumeAt + c; sfx('count'); if (c === '3') say('Resuming in 3'); }
    setTimeout(render, 150);
  }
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
/* end-of-game awards, worked out from catches, checkpoints and everyone's GPS tracks */
let awMemo = { key: '', v: [] };
function awards() {
  const r = S.room, o = outcome(), t = T(); if (!r || !o) return [];
  const trs = Object.values(S.tracks).filter(x => x.round === r.round);
  const key = r.round + '|' + Object.keys(S.caught).length + '|' + trs.reduce((a, x) => a + x.p.length, 0) + '|' + Object.keys(S.cpd).length + '|' + unitsFt();
  if (awMemo.key === key) return awMemo.v;
  const out = [], M = mode(), asn = !!M.assassin, roles = r.roles || {};
  const endG = gt(o.at), huntS = (t.hunt - r.startAt) / 1000, endS = (endG - r.startAt) / 1000;
  const catchesBy = {}; for (const [tid, c] of Object.entries(S.caught)) if (c.by && c.by !== tid) catchesBy[c.by] = (catchesBy[c.by] || 0) + 1;
  const runners = asn ? (r.ring || []) : initialRunners();
  // longest survivor
  const surv = id => Math.max(0, (S.caught[id] ? gt(S.caught[id].at) : endG) - t.hunt);
  const free = runners.filter(id => !S.caught[id]);
  if (free.length && !asn) out.push({ ic: 'i-clock', t: free.length === 1 ? 'Never caught' : `Never caught (${free.length})`, who: free[0], names: free.map(nameOf), txt: 'made it to the end' });
  else if (runners.length) { const id = runners.reduce((a, b) => surv(b) > surv(a) ? b : a); out.push({ ic: 'i-clock', t: 'Longest survivor', who: id, txt: `lasted ${fmt(surv(id))}` }); }
  // most catches
  const top = Object.entries(catchesBy).sort((a, b) => b[1] - a[1])[0];
  if (M.jail) { const by = {}; for (const f of S.frees) by[f.by] = (by[f.by] || 0) + 1; const b = Object.entries(by).sort((a, b) => b[1] - a[1])[0]; if (b) out.push({ ic: 'i-jail', t: 'Jailbreaker', who: b[0], txt: `broke everyone out ${b[1] === 1 ? 'once' : b[1] + ' times'}` }); }
  if (top && !M.jail && !M.killer) out.push({ ic: 'i-target', t: asn ? 'Top assassin' : 'Top hunter', who: top[0], txt: `${top[1]} catch${top[1] === 1 ? '' : 'es'}` });
  // checkpoints
  if (M.cps) { const by = {}; for (const c of Object.values(S.cpd)) by[c.by] = (by[c.by] || 0) + 1; const b = Object.entries(by).sort((a, b) => b[1] - a[1])[0]; if (b) out.push({ ic: 'i-flag', t: 'Checkpoint hero', who: b[0], txt: `${b[1]} checkpoint${b[1] === 1 ? '' : 's'}` }); }
  // closest call: a runner a hunter got nearest to, who still got away for at least 20 s
  if (!asn && !M.killer) {
    let best = null;
    for (const rid_ of runners) {
      const tr = trackOf(rid_); if (!tr) continue;
      const cS = S.caught[rid_] ? (gt(S.caught[rid_].at) - r.startAt) / 1000 - 20 : endS;
      for (const [hid, role] of Object.entries(roles)) {
        if (hid === rid_) continue;
        const ht = trackOf(hid); if (!ht) continue;
        const from = role === 'h' ? huntS : (S.caught[hid] && M.convert ? (gt(S.caught[hid].at) - r.startAt) / 1000 : Infinity);
        const lastH = ht.p[ht.p.length - 1][0] + 20, lastR = tr.p[tr.p.length - 1][0] + 20;
        for (let sec = Math.max(huntS, from); sec < Math.min(cS, lastH, lastR); sec += 5) {
          const a = posAt(tr, sec * 1000), b = posAt(ht, sec * 1000); if (!a || !b) continue;
          const d = dist(a, b); if (!best || d < best.d) best = { d, who: rid_ };
        }
      }
    }
    if (best && best.d < 75) out.push({ ic: 'i-spark', t: 'Closest call', who: best.who, txt: `a hunter got within ${mLabel(Math.max(5, Math.round(best.d / 5) * 5))} and they got away` });
  }
  // fastest catch
  const first = Object.entries(S.caught).filter(([tid, c]) => c.by && c.by !== tid && c.how !== 'wrong').sort((a, b) => a[1].at - b[1].at)[0];
  if (first) out.push({ ic: 'i-bolt', t: M.killer ? 'First takedown' : 'Fastest catch', who: first[1].by, txt: `got ${nameOf(first[0])} ${fmt(Math.max(0, gt(first[1].at) - t.hunt))} in` });
  // marathon
  const far = trs.map(x => [x.id, trackDist(x)]).sort((a, b) => b[1] - a[1])[0];
  if (far && far[1] >= 150) out.push({ ic: 'i-loc', t: 'Marathon', who: far[0], txt: `covered ${mLabel(far[1])}` });
  const v = out.slice(0, 4);
  awMemo = { key, v };
  return v;
}
function drawAwards() {
  const list = awards();
  const html = list.map(a => `<div class="aw"><span class="awi">${ico(a.ic)}</span><small>${esc(a.t)}</small><b><span class="av sm ${S.room.roles?.[a.who] || 'r'}">${avt(a.who)}</span>${esc(a.names ? a.names.slice(0, 3).join(', ') + (a.names.length > 3 ? '\u2026' : '') : nameOf(a.who))}</b><span>${esc(a.txt)}</span></div>`).join('');
  const el = $('#o-awards'); el.hidden = !list.length;
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
}
/* a picture of the result to send to the group chat */
async function resultImage() {
  const W = 1080, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), F = (w, px) => `${w} ${px}px Archivo, system-ui, sans-serif`;
  try { await document.fonts.load(F(900, 80)); await document.fonts.load(F(600, 30)); } catch {}
  const rr = (x, y, w, h, rad) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, rad) : g.rect(x, y, w, h); };
  const wrap = (txt, x, y, maxW, lh, maxLines = 3) => {
    const words = String(txt).split(' '); let line = '', n = 0;
    for (const w of words) { const test = line ? line + ' ' + w : w; if (g.measureText(test).width > maxW && line) { g.fillText(line, x, y); y += lh; line = w; if (++n >= maxLines - 1) { } } else line = test; }
    if (line) { g.fillText(line, x, y); y += lh; } return y;
  };
  g.fillStyle = '#0f1113'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#1b1f24'; g.lineWidth = 2;
  for (let x = 0; x < W; x += 90) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
  for (let y = 0; y < H; y += 90) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  // header
  g.strokeStyle = '#ffd400'; g.lineWidth = 9; g.beginPath(); g.arc(96, 104, 30, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#2fc4ff'; g.beginPath(); g.arc(96, 104, 11, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#ff4f2b'; g.beginPath(); g.arc(119, 83, 9, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#f4f2ec'; g.font = F(900, 40); g.letterSpacing = '8px'; g.fillText('PROWL', 150, 119); g.letterSpacing = '0px';
  const s0 = S.room.settings, when = new Date(S.room.overAt || now());
  g.fillStyle = '#9ba3ad'; g.font = F(600, 28); g.textAlign = 'right';
  g.fillText(`${(MODES[s0.mode] || MODES.pack).name} \u00b7 ${when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`, W - 72, 116); g.textAlign = 'left';
  // headline
  g.fillStyle = '#ffd400'; g.font = F(900, 92);
  let y = wrap($('#o-title').textContent, 72, 290, W - 144, 100, 2);
  g.fillStyle = '#c9ced4'; g.font = F(500, 36);
  y = wrap($('#o-sub').textContent, 72, y + 10, W - 144, 48, 3);
  // awards
  const list = awards(); y += 30;
  const cw = (W - 144 - 30) / 2, ch = 210;
  list.forEach((a, i) => {
    const x = 72 + (i % 2) * (cw + 30), yy = y + Math.floor(i / 2) * (ch + 30);
    g.fillStyle = '#1f2328'; rr(x, yy, cw, ch, 30); g.fill();
    g.fillStyle = '#ffd400'; g.font = F(800, 26); g.letterSpacing = '3px'; g.fillText(a.t.toUpperCase(), x + 30, yy + 56); g.letterSpacing = '0px';
    const p = S.players[a.who]; g.fillStyle = '#f4f2ec'; g.font = F(900, 46);
    const nm = (p?.em ? p.em + ' ' : '') + (a.names ? a.names.slice(0, 2).join(', ') + (a.names.length > 2 ? '\u2026' : '') : nameOf(a.who));
    let show = nm; while (g.measureText(show).width > cw - 60 && show.length > 3) show = show.slice(0, -2) + '\u2026';
    g.fillText(show, x + 30, yy + 116);
    g.fillStyle = '#9ba3ad'; g.font = F(500, 28); wrap(a.txt, x + 30, yy + 160, cw - 60, 36, 2);
  });
  y += Math.ceil(list.length / 2) * (ch + 30) + 20;
  // players
  const rows = [...document.querySelectorAll('#o-list li')].slice(0, Math.max(0, Math.floor((H - 130 - y) / 74)));
  for (const li of rows) {
    const av = li.querySelector('.av'), role = av.classList.contains('h') ? 'h' : av.classList.contains('x') ? 'x' : 'r';
    g.fillStyle = role === 'h' ? '#ff4f2b' : role === 'x' ? '#555b63' : (getComputedStyle(av).backgroundColor || '#2fc4ff');
    g.beginPath(); g.arc(102, y + 28, 28, 0, Math.PI * 2); g.fill();
    g.fillStyle = role === 'r' ? '#121212' : '#fff'; g.font = av.querySelector('.em') ? '30px system-ui' : F(900, 22); g.textAlign = 'center'; g.fillText(av.textContent, 102, y + 37); g.textAlign = 'left';
    g.fillStyle = '#f4f2ec'; g.font = F(800, 32); g.fillText(li.querySelector('b').textContent, 150, y + 24);
    g.fillStyle = '#9ba3ad'; g.font = F(500, 26); let st = li.querySelector('.pinfo span')?.textContent || '';
    while (g.measureText(st).width > W - 222 && st.length > 3) st = st.slice(0, -2) + '\u2026';
    g.fillText(st, 150, y + 58); y += 74;
  }
  g.fillStyle = '#6f7780'; g.font = F(600, 28); g.textAlign = 'center'; g.fillText('Real-world hide and seek \u00b7 Prowl', W / 2, H - 60);
  return new Promise(res => c.toBlob(res, 'image/png'));
}
async function shareResult() {
  const blob = await resultImage(); if (!blob) return toast('Couldn\u2019t make the picture');
  const file = new File([blob], 'prowl-result.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: 'Prowl result' }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const url = window.URL.createObjectURL(blob);
  modal({ title: 'Your result', body: `<img class="shareimg" src="${url}" alt="Picture of the game result"><p class="mut">Press and hold the picture to save or send it.</p><a class="btn" download="prowl-result.png" href="${url}">Download picture</a>`, actions: [{ label: 'Done', cls: 'btn primary' }] });
}
function drawOver() {
  const r = S.room, o = outcome(), t = T();
  if (S.overSfx !== r.round && o.winner && o.winner !== 'none' && now() - (o.at || 0) < 20000) {   // a win or lose sound, once
    S.overSfx = r.round;
    const won = mode().killer ? (isKiller(S.me) ? o.winner === 'h' : o.winner === 'r') : isAsn() ? asnWinners().includes(S.me) : (roleOf(S.me) === 'x' ? 'r' : roleOf(S.me)) === o.winner;
    sfx(won ? 'win' : 'lose'); if (won) confetti();
  }
  const runners = initialRunners(), safe = runners.filter(id => !S.caught[id]);
  $('#o-title').textContent = o.winner === 'h' ? 'The hunters win' : o.winner === 'r' ? 'The runners win' : 'Hunt ended';
  $('#o-sub').textContent = o.winner === 'h' ? `Every runner was caught, ${fmt(gt(o.at) - t.hunt)} into the hunt.`
    : o.winner === 'r' ? `${safe.length} runner${safe.length === 1 ? '' : 's'} made it to the end.` : 'The host ended the hunt early.';
  if (isAsn() && o.winner !== 'none') {
    const w = asnWinners(), alive = r.ring.filter(id => !S.caught[id]);
    drawAwards();
    $('#o-title').textContent = w.length === 1 ? `${nameOf(w[0])} wins` : w.length ? 'Tie: ' + w.map(nameOf).join(' and ') : 'Nobody wins';
    $('#o-sub').textContent = alive.length <= 1 ? `Last one standing, ${fmt(gt(o.at) - t.hunt)} into the hunt, with ${asnCatches(w[0])} catch${asnCatches(w[0]) === 1 ? '' : 'es'}.`
      : `Time\u2019s up with ${alive.length} still in. Most catches among them wins.`;
    const rows = r.ring.map(id => { const c = S.caught[id], k = asnCatches(id); return { id, sort: (c ? c.at : 9e15) + k, st: `${w.includes(id) ? 'Winner' : c ? `Out at ${fmt(gt(c.at) - t.hunt)}, caught by ${esc(nameOf(c.by))}` : 'Survived'} \u00b7 ${k} catch${k === 1 ? '' : 'es'}` }; })
      .sort((a, b) => b.sort - a.sort);
    const html = rows.map(x => `<li><div class="av ${w.includes(x.id) ? 'h' : 'r'}">${avt(x.id)}</div><div class="pinfo"><b>${esc(nameOf(x.id))}</b><span>${x.st}</span></div></li>`).join('');
    if ($('#o-list')._h !== html) { $('#o-list').innerHTML = html; $('#o-list')._h = html; }
    const hostRec = S.players[r.host];
    $('#o-again').hidden = !isHost(); $('#o-rematch').hidden = !isHost(); $('#o-wait').hidden = isHost();
    $('#o-takeover').hidden = isHost() || (hostRec && fresh(hostRec) && !hostRec.left);
    return;
  }
  if (isKM() && o.winner !== 'none') {
    const ks = r.killers;
    $('#o-title').textContent = o.winner === 'h' ? (ks.length > 1 ? 'The killers win' : 'The killer wins') : 'The innocents win';
    $('#o-sub').textContent = `${ks.map(nameOf).join(' and ')} ${ks.length > 1 ? 'were the killers' : 'was the killer'}.` + (o.timeUp ? ' Time ran out.' : '');
    const rows = Object.keys(r.roles || {}).filter(id => !r.kicked?.[id]).map(id => {
      const c = S.caught[id], k = isKiller(id), n = Object.values(S.caught).filter(x => x.by === id && x.how === 'kill').length;
      const st = k ? `Killer \u00b7 ${n} takedown${n === 1 ? '' : 's'}${c ? ' \u00b7 caught by ' + esc(nameOf(c.by)) : ''}`
        : `Innocent \u00b7 ${!c ? 'survived' : c.how === 'wrong' ? 'out after a wrong accusation' : 'taken out' + (c.by ? ' by ' + esc(nameOf(c.by)) : '') + ' at ' + fmt(gt(c.at) - t.hunt)}`;
      return { id, k, st, sort: k ? 2e15 : c ? c.at : 1e15 };
    }).sort((a, b) => b.sort - a.sort);
    const html = rows.map(x => `<li><div class="av ${x.k ? 'h' : 'r'}">${avt(x.id)}</div><div class="pinfo"><b>${esc(nameOf(x.id))}</b><span>${x.st}</span></div></li>`).join('');
    if ($('#o-list')._h !== html) { $('#o-list').innerHTML = html; $('#o-list')._h = html; }
    drawAwards();
    const hostRec = S.players[r.host];
    $('#o-again').hidden = !isHost(); $('#o-rematch').hidden = !isHost(); $('#o-wait').hidden = isHost();
    $('#o-takeover').hidden = isHost() || (hostRec && fresh(hostRec) && !hostRec.left);
    return;
  }
  if (mode().jail && o.winner !== 'none') $('#o-sub').textContent = o.winner === 'h' ? `Every runner was in jail at the same time, ${fmt(gt(o.at) - t.hunt)} into the hunt.` : `${safe.length} runner${safe.length === 1 ? ' was' : 's were'} free when time ran out.`;
  if (mode().cps && o.winner !== 'none') {
    const total = (r.settings.cps || []).length, got = Object.keys(S.cpd).length;
    $('#o-title').textContent = o.winner === 'r' ? 'The runners win' : 'The hunters win';
    $('#o-sub').textContent = o.winner === 'r' ? `All ${total} checkpoints captured, ${fmt(gt(o.at) - t.hunt)} into the hunt.`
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
  drawAwards();
  const byCatches = {};
  for (const [id, c] of Object.entries(S.caught)) if (c.by && c.by !== id) byCatches[c.by] = (byCatches[c.by] || 0) + 1;
  const rows = runners.map(id => {
    const p = S.players[id] || { id, name: 'Player' }, c = S.caught[id];
    const sq = mode().squads ? sqName(squadOf(id)) + ' \u00b7 ' : '';
    const ncp = mode().cps ? Object.values(S.cpd).filter(x => x.by === id).length : 0;
    const cpx = mode().cps ? ` \u00b7 ${ncp} checkpoint${ncp === 1 ? '' : 's'}` : '';
    if (mode().jail) { const nb = S.frees.filter(f => f.by === id).length; return { p, sort: c ? c.at : 9e15, st: `Runner \u00b7 ${c ? 'in jail at the end' : 'free at the end'}${nb ? ` \u00b7 ${nb} jailbreak${nb === 1 ? '' : 's'}` : ''}` }; }
    return { p, sort: c ? c.at : 9e15, st: c ? `${sq}Runner${cpx} \u00b7 lasted ${fmt(gt(c.at) - t.hunt)}${c.by && c.by !== id ? ', caught by ' + esc(nameOf(c.by)) : ''}` : `${sq}Runner${cpx} \u00b7 never caught` };
  }).sort((a, b) => b.sort - a.sort);
  const hs = Object.keys(r.roles || {}).filter(id => r.roles[id] === 'h').map(id => ({ p: S.players[id] || { id, name: 'Player' }, st: (n => `Hunter \u00b7 ${n} catch${n === 1 ? '' : 'es'}`)(mode().jail ? (S.players[id]?.claims || []).filter(c => c.round === r.round).length : byCatches[id] || 0) }));
  const html = [...rows, ...hs].map(x => `<li><div class="av ${r.roles[x.p.id]}${r.roles[x.p.id] === 'r' ? tcls(x.p.id) : ''}">${avt(x.p.id, x.p.name)}</div><div class="pinfo"><b>${esc(x.p.name)}</b><span>${x.st}</span></div></li>`).join('');
  if ($('#o-list')._h !== html) { $('#o-list').innerHTML = html; $('#o-list')._h = html; }
  const hostRec = S.players[r.host];
  $('#o-again').hidden = !isHost(); $('#o-rematch').hidden = !isHost(); $('#o-wait').hidden = isHost();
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
    const n = clock(), t = T(), o = outcome(), paused = isPaused();
    if (n >= t.start && !o && !paused) recordTrack(n);
    else if (o && S.trFinal !== r.round && S.trackRound === r.round) { S.trFinal = r.round; pubTrack(); }
    if (o) { if (isHost() && r.phase !== 'over') pubState({ phase: 'over', winner: o.winner, overAt: o.at }); }
    else if (paused) S.hold = {};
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
    if (mode().cps && n >= t.hunt && !o && !paused && roleOf(S.me) === 'r' && S.loc) {   // hold a checkpoint to capture it
      (r.settings.cps || []).forEach((c, i) => {
        if (S.cpd[i]) { delete S.hold[i]; return; }
        const inside = dist([S.loc.lat, S.loc.lng], c) <= CP_R + Math.min(20, (S.loc.acc || 10) / 2);
        if (!inside) { delete S.hold[i]; return; }
        S.hold[i] ||= now();
        if (now() - S.hold[i] >= CP_HOLD) {
          delete S.hold[i];
          const ev = { k: 'cp', eid: rid(10), i, by: S.me, at: n, round: r.round };
          const mine = (S.players[S.me]?.cps || []).filter(x => x.round === r.round);
          pubMe({ cps: [...mine, { i, at: n, round: r.round }] }); queueSend(ev); pub('e', ev, false); onEvent(ev);
        }
      });
    }
    if (n >= t.start && !o && !paused) checkTraps();
    if (n >= t.hunt && !o && !paused) checkJail(n); else S.jailHold = null;
    if (S.picking && now() > S.picking.until) S.picking = null;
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
  if (mode().killer) { if (k === 0) { toast('Go! At every ping, everyone sees where everyone is.', 'h'); sfx('go'); say('The game is on. Watch your back.'); } else { toast('Ping! Everyone\u2019s spots updated.'); sfx('ping'); } return; }
  if (k === 0 && isAsn() && role === 'r') { toast('The hunt is on! First ping: your target is on your map.', 'h'); sfx('go'); say('The hunt is on. Your target is on your map.'); return; }
  if (k === 0) { toast(role === 'h' ? 'Go! The hunt is on.' : 'The hunters are out. First ping!', 'h'); sfx('go'); say(role === 'h' ? 'The hunt is on. Go get them.' : 'The hunters are out. First ping.'); return; }
  const P = T().pings;
  if (S.room.settings.mz && k > 0 && stepAt(P[k - 1]) === 0 && stepAt(P[k]) > 0 && zoneMid(P[k])) setTimeout(() => { toast('The zone is on the move! It drifts a little at every ping. The dashed line shows where it goes next.', 'h'); say('The zone is on the move.'); }, 2600);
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
  if (S.editShape === 'jail') {
    if (!S.draft.length) return toast('Tap the map to place the jail');
    if (outside(S.draft[0])) return toast('Put the jail inside the zone');
    pubState({ settings: { ...S.room.settings, jail: S.draft[0].map(x => +x.toFixed(6)) } });
    return closeEditor();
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
function startHunt(opt = {}) {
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
  } else if (mode().killer) {
    if (ps.length < 4) return fail('Hidden killer needs at least 4 players.');
    for (const p of ps) roles[p.id] = 'r';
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
  if (mode().jail && S.room.settings.jail && outside(S.room.settings.jail)) return fail('The jail is outside the zone. Move it or make the zone bigger.');
  let killers = null;
  if (mode().killer) { const ids = ps.map(p => p.id).sort(() => Math.random() - .5); killers = ids.slice(0, ps.length >= 8 ? 2 : 1); }
  err.hidden = true; err.dataset.sticky = '';
  const go = () => pubState({ phase: 'live', roles, squad, ring, caught: {}, cpd: {}, paused: null, resumeAt: null, pz: [], killers, startAt: now() + COUNTDOWN, settings: { ...S.room.settings, center: c, mv: planMoves(S.room.settings, c), jail: mode().jail ? (S.room.settings.jail || c) : S.room.settings.jail } });
  const notReady = opt.rematch ? [] : ps.filter(p => p.ready !== S.room.round && p.id !== S.me);   // tapping Start counts as the host being ready
  const weak = ps.filter(p => !p.loc || p.loc.acc > 50);
  if (!notReady.length && !weak.length) return go();
  modal({
    title: weak.length ? 'Check before you start' : `${notReady.length} ${notReady.length === 1 ? 'player isn\u2019t' : 'players aren\u2019t'} ready`,
    body: (notReady.length ? `<p>${weak.length ? '<b>Not ready:</b> ' : ''}${notReady.map(p => esc(p.name)).join(', ')} ${notReady.length === 1 ? 'hasn\u2019t' : 'haven\u2019t'} tapped Ready yet.</p>` : '') +
      (weak.length ? `<p><b>Weak GPS:</b> ${weak.map(p => `${esc(p.name)} (${p.loc ? '\u00b1' + mLabel(p.loc.acc) : 'no location'})`).join(', ')}</p><p class="mut">Their pings may land in the wrong spot and catch range checks may fail. Stepping outside, away from tall buildings, usually fixes it within a minute.</p>` : ''),
    actions: [{ label: 'Wait', cls: 'btn' }, { label: 'Start anyway', cls: 'btn primary', run: go }],
  });
}
function catchFlow() {
  const my = roleOf(S.me), r = S.room;
  if (isPaused()) return toast('The hunt is paused. Catches wait until it resumes.');
  if (isKM()) {
    if (my === 'x') return;
    const k = isKiller(S.me), others = Object.keys(r.roles || {}).filter(id => id !== S.me && !S.caught[id] && !r.kicked?.[id] && !(k && isKiller(id)));
    const pick = () => { const sel = document.querySelector('input[name=pk]:checked'); if (!sel) toast('Pick someone first'); return sel?.value; };
    return modal({
      title: k ? 'Take someone out' : 'Accuse or report',
      body: (k ? '<p>Only once you\u2019ve actually tagged them, ideally with nobody watching.</p>' : '<p><b>Accuse</b> whoever you think is the killer. If you\u2019re wrong, you\u2019re both out. If someone tagged you, tap <b>I was taken out</b>.</p>') +
        `<div class="pick">${others.map(id => `<label><input type="radio" name="pk" value="${esc(id)}"><span class="av r">${avt(id)}</span>${esc(nameOf(id))}</label>`).join('')}</div>`,
      actions: k ? [{ label: 'Cancel', cls: 'btn' }, { label: 'Take them out', cls: 'btn hunt', run: () => {
        const id = pick(); if (!id) return false;
        const last = Math.max(0, ...(S.players[S.me]?.claims || []).filter(c => c.round === r.round).map(c => c.at));
        if (now() - last < MIN) { toast(`Lie low: wait ${Math.ceil((MIN - (now() - last)) / 1000)} s before your next takedown.`); return false; }
        if (!inRange(id)) return false;
        reportCatch(id, S.me, { how: 'kill', pos: myPos() });
      } }] : [{ label: 'Cancel', cls: 'btn' }, { label: 'I was taken out', cls: 'btn', run: () => reportCatch(S.me, null, { how: 'kill', pos: myPos() }) },
        { label: 'Accuse', cls: 'btn hunt', run: () => { const id = pick(); if (!id) return false; accuse(id); } }],
    });
  }
  if (isAsn()) {
    if (my !== 'r') return;
    const tg = targetOf(S.me);
    return modal({
      title: 'Report a catch',
      body: `<p>Only report it once the tag has actually happened.</p><div class="pick"><label><input type="radio" name="pk" value="got"><span class="av h">${avt(tg)}</span>I caught my target, ${esc(nameOf(tg))}</label><label><input type="radio" name="pk" value="me"><span class="av x">!</span>I got caught</label></div>`,
      actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'Confirm', cls: 'btn hunt', run: () => {
        const sel = document.querySelector('input[name=pk]:checked'); if (!sel) { toast('Pick one first'); return false; }
        if (sel.value === 'got') { if (!tg || !inRange(tg)) return false; reportCatch(tg, S.me); }
        else { const h = hunterOf(S.me); if (h && !inRange(h)) return false; reportCatch(S.me, h); }
      } }],
    });
  }
  if (my === 'h') {
    const safe = id => mode().jail && S.freed[id] && now() - S.freed[id] < JAIL_SAFE;
    const targets = initialRunners().filter(id => !S.caught[id] && !safe(id));
    if (!targets.length) return toast(initialRunners().some(safe) ? 'They were just broken out of jail and are safe for a few seconds' : 'No runners left to catch');
    modal({
      title: 'Who did you catch?',
      body: `<p>Only mark a catch once you\u2019ve actually tagged them.${S.room.settings.range ? ` You need to be within ${mLabel(S.room.settings.range)}.` : ''}</p><div class="pick">${targets.map(id => { return `<label><input type="radio" name="pk" value="${esc(id)}"><span class="av r${tcls(id)}">${avt(id)}</span>${esc(nameOf(id))}${mode().squads ? ' <small>' + esc(SQUADS[squadOf(id)]) + '</small>' : ''}</label>`; }).join('')}</div>`,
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
      body: `<p>${mode().convert ? 'You\u2019ll switch sides and become a hunter.' : 'You\u2019ll be out for the rest of this hunt.'} Who got you?</p><div class="pick">${hs.map(p => `<label><input type="radio" name="pk" value="${esc(p.id)}"><span class="av h">${avt(p.id, p.name)}</span>${esc(p.name)}</label>`).join('')}${S.room.settings.range ? '' : '<label><input type="radio" name="pk" value=""><span class="av x">?</span>Not sure</label>'}</div>`,
      actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'I\u2019m caught', cls: 'btn hunt', run: () => {
        const sel = document.querySelector('input[name=pk]:checked'); if (!sel) { toast('Pick who caught you'); return false; }
        if (sel.value && !inRange(sel.value)) return false;
        reportCatch(S.me, sel.value || null);
      } }],
    });
  }
}
function reportCatch(target, by, x = {}) {
  const r = S.room, ev = { k: 'catch', eid: rid(10), target, by, at: now(), round: r.round, how: x.how || null, pos: x.pos || null };
  if (by === S.me) { const claims = [...(S.players[S.me]?.claims || []).filter(c => c.round === r.round), { target, at: ev.at, round: r.round, how: ev.how, pos: ev.pos }]; pubMe({ claims }); }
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
/* host controls */
function hostMenu(id) {
  if (!isHost() || id === S.me) return;
  const name = esc(nameOf(id)), live = S.room.phase !== 'lobby';
  modal({
    title: nameOf(id),
    body: `<p><b>Make host</b> hands ${name} the controls: settings, start, pause and these options.</p><p><b>Remove</b> sends ${name} back to the home screen and stops them rejoining this hunt${live ? '. If they were a runner, they no longer count' : ''}.</p>`,
    actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'Make host', cls: 'btn', run: () => { pubState({ host: id }); toast(`${nameOf(id)} is the host now`); } }, { label: 'Remove', cls: 'btn hunt', run: () => removePlayer(id) }],
  });
}
function removePlayer(id) {
  const r = S.room, roles = { ...(r.roles || {}) }; delete roles[id];
  const patch = { kicked: { ...(r.kicked || {}), [id]: now() }, roles };
  if (r.ring) patch.ring = r.ring.filter(x => x !== id);
  if (r.squad) { const q = { ...r.squad }; delete q[id]; patch.squad = q; }
  if (r.allow) patch.allow = r.allow.filter(x => x !== id);
  pubState(patch); toast(`${nameOf(id)} was removed`);
}
function toggleLock() {
  const r = S.room; if (!isHost()) return;
  if (r.locked) { pubState({ locked: false, allow: null }); return toast('Lobby unlocked. Anyone with the code can join.'); }
  const ids = new Set([S.me, ...Object.keys(r.roles || {}), ...Object.values(S.players).filter(p => !p.left && !r.kicked?.[p.id]).map(p => p.id)]);
  pubState({ locked: true, allow: [...ids] }); toast('Lobby locked. Nobody new can join.');
}
/* quick rematch: same rules, straight into the countdown */
function rematchPlayers() { return lobbyPlayers().filter(p => p.id === S.me || now() - p.t < 60000); }
function lastSurvivor() {
  const rs = initialRunners(); if (!rs.length) return null;
  const score = id => S.caught[id] ? gt(S.caught[id].at) : Infinity, best = Math.max(...rs.map(score));
  const top = rs.filter(id => score(id) === best && rematchPlayers().some(p => p.id === id));
  return top.length ? top[Math.floor(Math.random() * top.length)] : null;
}
function openRematch() {
  if (!isHost()) return;
  const r = S.room, ps = rematchPlayers();
  if (ps.length < 2) return toast('Nobody else is online for a rematch');
  if (mode().assassin || mode().killer) return modal({ title: 'Rematch?', body: `<p>Same rules, new secret ${mode().killer ? 'killer' : 'targets'}. The countdown starts right away.</p>`, actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'Start rematch', cls: 'btn primary', run: () => rematch('same') }] });
  const nh = Math.max(1, Object.values(r.roles || {}).filter(x => x === 'h').length), surv = lastSurvivor();
  const opt = (v, t, d, on) => `<label><input type="radio" name="rm" value="${v}"${on ? ' checked' : ''}><span class="pinfo"><b>${t}</b><span>${d}</span></span></label>`;
  modal({
    title: 'Rematch',
    body: `<p>Same rules and zone. The countdown starts right away. Who hunts?</p><div class="pick">` +
      (surv ? opt('surv', 'Last survivor hunts', `${esc(nameOf(surv))} lasted longest, so they hunt. Everyone else runs.`, true) : '') +
      opt('same', 'Same sides', 'Everyone starts on the side they started on last time.', !surv) +
      opt('rand', 'Random', `${nh} random hunter${nh === 1 ? '' : 's'}, like last time.`, false) + '</div>',
    actions: [{ label: 'Cancel', cls: 'btn' }, { label: 'Start rematch', cls: 'btn primary', run: () => { const sel = document.querySelector('input[name=rm]:checked'); rematch(sel ? sel.value : 'same'); } }],
  });
}
function rematch(how) {
  const r = S.room, ps = rematchPlayers(), old = r.roles || {}, roles = {};
  if (how === 'surv') { const s0 = lastSurvivor(); for (const p of ps) roles[p.id] = p.id === s0 ? 'h' : 'r'; }
  else if (how === 'rand') {
    const nh = Math.min(ps.length - 1, Math.max(1, Object.values(old).filter(x => x === 'h').length));
    const ids = ps.map(p => p.id).sort(() => Math.random() - .5);
    ids.forEach((id, i) => { roles[id] = i < nh ? 'h' : 'r'; });
  } else for (const p of ps) roles[p.id] = old[p.id] || 'r';
  pubState({ phase: 'lobby', round: rid(6), roles, caught: {}, cpd: {}, startAt: null, winner: null, overAt: null, paused: null, resumeAt: null, pz: [] });
  startHunt({ rematch: true });
}
function pickEmoji() {
  modal({
    title: 'Pick your emoji',
    body: `<p>It shows on your map pin and in the player list instead of your initials.</p><div class="emgrid">${EMOJI.map(e => `<button type="button" data-em="${e}" class="${S.emoji === e ? 'on' : ''}" aria-label="${e}">${e}</button>`).join('')}</div>`,
    actions: [{ label: 'Use my initials', cls: 'btn', run: () => setEmoji('') }, { label: 'Done', cls: 'btn primary' }],
  });
  $('#m-body').onclick = e => { const b = e.target.closest('[data-em]'); if (b) { setEmoji(b.dataset.em); closeModal(); } };
}
function setEmoji(e) {
  S.emoji = e; LS.set('prowl.emoji', e);
  drawHome(); if (S.me && S.base) pubMe({}); render();
}
function takeOver() { pubState({ host: S.me }); toast('You\u2019re the host now'); }

/* ---------- wiring ---------- */
$('#h-name').value = S.name;
$('#h-name').addEventListener('input', e => { S.name = e.target.value.trim().slice(0, 18); LS.set('prowl.name', S.name); drawHome(); });
$('#h-emoji').addEventListener('click', pickEmoji);
$('#t-play').addEventListener('click', () => homePage('hub'));
$('#t-set').addEventListener('click', () => homePage('set'));
$('#hub-back').addEventListener('click', () => homePage('title'));
$('#set-back').addEventListener('click', () => homePage('title'));
$('#h-guide').addEventListener('click', showGuide);
$('#h-allmodes').addEventListener('click', allModes);
$('#h-modes').addEventListener('click', e => { const b = e.target.closest('[data-mode]'); if (b) modeInfo(b.dataset.mode); });
$('#set-body').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'st-me') return editMe();
  if (b.id === 'st-how') return showGuide();
  if (b.id === 'st-install') return showInstall();
  if (b.id === 'st-sound') setSound(!soundOn());
  else if (b.id === 'st-voice') setVoice(!voiceOn());
  else if (b.id === 'st-sun') setSun(!sunOn());
  else if (b.id === 'st-big') setBig(!bigOn());
  else if (b.id === 'st-ft') setUnits('ft');
  else if (b.id === 'st-m') setUnits('m');
  render();
});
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
$('#g-pause').addEventListener('click', pauseHunt);
$('#pz-go').addEventListener('click', resumeHunt);
$('#g-end').addEventListener('click', () => modal({ title: 'End the hunt for everyone?', actions: [{ label: 'Keep going', cls: 'btn' }, { label: 'End it', cls: 'btn hunt', run: () => pubState({ phase: 'over', winner: 'none', overAt: now() }) }] }));
$('#l-start').addEventListener('click', startHunt);
$('#l-ready').addEventListener('click', () => { const on = S.players[S.me]?.ready === S.room.round; pubMe({ ready: on ? null : S.room.round }); render(); });
for (const id of ['#l-opts', '#g-opts']) $(id).addEventListener('click', openOptions);
$('#l-shuffle').addEventListener('click', () => {
  const ps = lobbyPlayers(); if (ps.length < 2) return toast('Invite at least one more player first');
  const pick = ps[Math.floor(Math.random() * ps.length)].id;
  const roles = {}; ps.forEach(p => { roles[p.id] = p.id === pick ? 'h' : 'r'; });
  pubState({ roles }); toast(`${nameOf(pick)} is the hunter`);
});
$('#l-centerme').addEventListener('click', () => { if (!S.loc) return toast('Waiting for your location'); setSetting('center', [+S.loc.lat.toFixed(6), +S.loc.lng.toFixed(6)]); });
$('#l-players').addEventListener('click', e => {
  const mb = e.target.closest('[data-menu]'); if (mb) return hostMenu(mb.dataset.menu);
  if (e.target.closest('[data-emoji]')) return pickEmoji();
  const t = e.target.closest('[data-team]');
  if (t && !t.disabled) {
    const id = t.dataset.team, team = { n: (squadOf(id) + 1) % nsq(), at: now() };
    if (isHost()) pubState({ teams: { ...(S.room.teams || {}), [id]: team } }); else { pubMe({ team }); render(); }
    return;
  }
  const b = e.target.closest('[data-role]'); if (b && !b.disabled && !mode().assassin && !mode().killer && roleOf(b.dataset.role) !== b.dataset.to) setRole(b.dataset.role);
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
$('#o-share').addEventListener('click', shareResult);
$('#o-stats').addEventListener('click', showStats);
$('#l-stats').addEventListener('click', showStats);
$('#l-presets').addEventListener('click', showPresets);
$('#rp-close').addEventListener('click', closeReplay);
$('#rp-play').addEventListener('click', () => { const R = S.replay; if (!R) return; if (R.t >= R.len) R.t = 0; R.play = !R.play; R.last = performance.now(); if (R.play) requestAnimationFrame(rpLoop); render(); });
$('#rp-speed').addEventListener('click', () => { const R = S.replay; if (!R) return; R.speed = R.speed >= 4 ? 1 : R.speed * 2; render(); });
$('#rp-slider').addEventListener('input', e => { const R = S.replay; if (!R) return; R.t = +e.target.value / 1000 * R.len; R.play = false; render(); });
$('#o-again').addEventListener('click', () => pubState({ phase: 'lobby', round: rid(6), caught: {}, startAt: null, winner: null, overAt: null, paused: null, resumeAt: null, pz: [] }));
$('#g-catch').addEventListener('click', catchFlow);
$('#g-players').addEventListener('click', e => { const mb = e.target.closest('[data-menu]'); if (mb) hostMenu(mb.dataset.menu); });
$('#l-lock').addEventListener('click', toggleLock);
$('#o-rematch').addEventListener('click', openRematch);
$('#g-pocket').addEventListener('click', () => pocket(true));
$('#g-powers').addEventListener('click', e => { const b = e.target.closest('[data-pw]'); if (b && !b.disabled) usePower(b.dataset.pw); });
$('#l-jailedit').addEventListener('click', () => { if (!center()) return toast('Set the zone first'); const j = S.room.settings.jail || center(); openEditor('jail', j ? [j] : []); });
$('#l-cpedit').addEventListener('click', () => { if (!center()) return toast('Set the zone first'); openEditor('cps', S.room.settings.cps || []); });
$('#g-me').addEventListener('click', () => { if (S.loc) map.setView([S.loc.lat, S.loc.lng], Math.max(map.getZoom(), 17)); else toast('Waiting for your location'); });
$('#g-zone').addEventListener('click', fitZone);
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') applyText();   // the text size may have changed in Settings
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
    S.page = 'hub';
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

window.__prowlReady = true;   // the error screen stops watching for a failed start
// launch screen: fade out once the app is running
requestAnimationFrame(() => { const sp = $('#splash'); if (sp) { sp.classList.add('gone'); setTimeout(() => sp.remove(), 600); } });
// test hook
window.__prowl = S; window.__map = map; window.__T = T; window.__radius = radiusAt; window.__zone = n => zonePolyAt(n); window.__smooth = smoothFix; window.__calm = calmPhase; window.__outbox = outboxPending; window.__pubState = pubState; window.__clock = clock;
}
