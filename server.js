// Oyun hub serveri: hesab, dostlar, party (max 8), oyun otaqları (relay)
// İşə sal:  npm install  &&  npm start   (PORT mühit dəyişəni ilə port seçilir)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const DATA = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const MAXP = 8;

/* ---------- saxlama (sadə JSON faylı) ---------- */
let DB = { users: {}, byTok: {} };
try { DB = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch (e) {}
let dirty = false;
function save() { dirty = true; }
setInterval(() => { if (!dirty) return; dirty = false; try { fs.writeFileSync(DATA + '.tmp', JSON.stringify(DB)); fs.renameSync(DATA + '.tmp', DATA); } catch (e) { console.error('save', e.message); } }, 5000);

const rid = (n) => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; const b = crypto.randomBytes(n); for (let i = 0; i < n; i++) s += a[b[i] % a.length]; return s; };
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

/* ---------- onlayn vəziyyət ---------- */
const conns = new Map();   // userId -> ws
const parties = new Map(); // partyId -> {id,leader,g,members:Set,rdy:Set}
const invites = new Map(); // userId -> {pid,from,g,t}
const rooms = new Map();   // roomName -> Map(userId -> presence)

function send(ws, o) { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(o)); } catch (e) {} } }
function sendU(id, o) { send(conns.get(id), o); }
function partyOf(id) { for (const p of parties.values()) if (p.members.has(id)) return p; return null; }
function pub(u) { return { id: u.id, name: u.name, av: u.av || '' }; }

function friendList(u) {
  const out = [];
  for (const fid of u.friends) {
    const f = DB.users[fid]; if (!f) continue;
    const ws = conns.get(fid);
    const p = partyOf(fid);
    out.push({ id: f.id, name: f.name, av: f.av || '', on: !!ws, g: ws ? (ws.game || '') : '', pid: p ? p.id : '' });
  }
  return out;
}
function pushFriends(id) {
  const u = DB.users[id]; if (!u || !conns.get(id)) return;
  send(conns.get(id), {
    t: 'fl', friends: friendList(u),
    reqIn: u.reqIn.map(i => DB.users[i]).filter(Boolean).map(pub),
    reqOut: u.reqOut.map(i => DB.users[i]).filter(Boolean).map(pub)
  });
}
function pushFriendsOfFriends(id) { const u = DB.users[id]; if (!u) return; u.friends.forEach(pushFriends); }
function partyView(p) {
  return { id: p.id, leader: p.leader, g: p.g, members: [...p.members].map(i => { const u = DB.users[i]; return { id: i, name: u ? u.name : '?', av: u ? (u.av || '') : '', rdy: p.rdy.has(i) || i === p.leader }; }) };
}
function pushParty(p) { p.members.forEach(i => sendU(i, { t: 'party', p: partyView(p) })); }
function leaveParty(id) {
  const p = partyOf(id); if (!p) return;
  p.members.delete(id); p.rdy.delete(id); sendU(id, { t: 'party', p: null });
  if (p.members.size < 2) { p.members.forEach(i => sendU(i, { t: 'party', p: null })); parties.delete(p.id); p.members.forEach(i => pushFriendsOfFriends(i)); }
  else { if (p.leader === id) p.leader = [...p.members][0]; pushParty(p); }
  pushFriendsOfFriends(id);
}

/* ---------- otaq relay ---------- */
function roomPeers(name) { const r = rooms.get(name); if (!r) return []; return [...r].map(([peer, presence]) => ({ peer, presence })); }
function leaveRoom(id, name) {
  const r = rooms.get(name); if (!r || !r.has(id)) return;
  r.delete(id); if (!r.size) rooms.delete(name);
  else r.forEach((_, pid) => sendU(pid, { t: 'rleft', room: name, peer: id }));
}
function leaveAllRooms(id) { for (const n of [...rooms.keys()]) leaveRoom(id, n); }

/* ---------- əlaqə ---------- */
const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' }); res.end('Oyun hub serveri işləyir\n'); });
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });

wss.on('connection', (ws) => {
  ws.uid = null; ws.game = ''; ws.bucket = 60; ws.alive = true; ws.rooms = new Set();
  ws.on('pong', () => { ws.alive = true; });
  const refill = setInterval(() => { ws.bucket = Math.min(80, ws.bucket + 30); }, 1000);
  ws.on('close', () => {
    clearInterval(refill);
    if (ws.uid && conns.get(ws.uid) === ws) {
      conns.delete(ws.uid); leaveAllRooms(ws.uid);
      const p = partyOf(ws.uid); if (p) leaveParty(ws.uid);
      pushFriendsOfFriends(ws.uid);
    }
  });
  ws.on('message', (raw) => {
    if (--ws.bucket < 0) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    try { handle(ws, m); } catch (e) { console.error('handle', e.message); }
  });
});
setInterval(() => { wss.clients.forEach(ws => { if (!ws.alive) return ws.terminate(); ws.alive = false; try { ws.ping(); } catch (e) {} }); }, 25000);

function handle(ws, m) {
  if (m.t === 'hello') {
    let u = null;
    if (m.id && m.tok && DB.users[m.id] && DB.users[m.id].tok === m.tok) u = DB.users[m.id];
    const name = clean(m.name, 20) || 'Oyunçu';
    if (!u) {
      let id; do { id = rid(6); } while (DB.users[id]);
      u = { id, tok: crypto.randomBytes(16).toString('hex'), name, av: '', friends: [], reqIn: [], reqOut: [] };
      DB.users[id] = u;
    } else if (m.name) u.name = name;
    if (typeof m.av === 'string' && m.av.length < 3000 && /^(data:image\/[a-z]+;base64,[A-Za-z0-9+/=]*|)$/.test(m.av)) u.av = m.av;
    save();
    const old = conns.get(u.id); if (old && old !== ws) { try { leaveAllRooms(u.id); old.uid = null; old.close(); } catch (e) {} }
    ws.uid = u.id; conns.set(u.id, ws);
    send(ws, { t: 'welcome', id: u.id, tok: u.tok, name: u.name });
    pushFriends(u.id); pushFriendsOfFriends(u.id);
    const p = partyOf(u.id); send(ws, { t: 'party', p: p ? partyView(p) : null });
    const iv = invites.get(u.id); if (iv) send(ws, { t: 'pinvite', pid: iv.pid, from: iv.from, name: (DB.users[iv.from] || {}).name, g: iv.g });
    return;
  }
  const me = ws.uid && DB.users[ws.uid]; if (!me) return;

  switch (m.t) {
    case 'game': ws.game = clean(m.g, 16); pushFriendsOfFriends(me.id); break;
    case 'fsearch': {
      const q = clean(m.q, 24).toLowerCase(); if (!q) return send(ws, { t: 'fres', r: [] });
      const r = [];
      for (const id in DB.users) { const u = DB.users[id]; if (u.id === me.id) continue; if (u.id.toLowerCase() === q || u.name.toLowerCase().includes(q)) { r.push({ id: u.id, name: u.name, av: u.av || '', fr: me.friends.includes(u.id), sent: me.reqOut.includes(u.id) }); if (r.length >= 12) break; } }
      send(ws, { t: 'fres', r }); break;
    }
    case 'freq': {
      const o = DB.users[clean(m.to, 8)]; if (!o || o.id === me.id || me.friends.includes(o.id)) return;
      if (me.reqIn.includes(o.id)) return accept(me, o);          // qarşılıqlı istək = dost
      if (!me.reqOut.includes(o.id)) { me.reqOut.push(o.id); o.reqIn.push(me.id); save(); }
      pushFriends(me.id); pushFriends(o.id); sendU(o.id, { t: 'note', s: me.name + ' sənə dostluq istəyi göndərdi' }); break;
    }
    case 'fans': {
      const o = DB.users[clean(m.from, 8)]; if (!o || !me.reqIn.includes(o.id)) return;
      if (m.ok) accept(me, o); else { me.reqIn = me.reqIn.filter(i => i !== o.id); o.reqOut = o.reqOut.filter(i => i !== me.id); save(); pushFriends(me.id); pushFriends(o.id); } break;
    }
    case 'frm': {
      const o = DB.users[clean(m.id, 8)]; if (!o) return;
      me.friends = me.friends.filter(i => i !== o.id); o.friends = o.friends.filter(i => i !== me.id); save(); pushFriends(me.id); pushFriends(o.id); break;
    }
    case 'pinv': {                       // dostu party-yə çağır
      const o = DB.users[clean(m.to, 8)]; if (!o || !me.friends.includes(o.id) || !conns.get(o.id)) return;
      let p = partyOf(me.id);
      if (!p) { p = { id: rid(6), leader: me.id, g: clean(m.g, 16), members: new Set([me.id]), rdy: new Set() }; parties.set(p.id, p); }
      if (p.leader !== me.id || p.members.size >= MAXP || p.members.has(o.id) || partyOf(o.id)) { if (p.members.size >= MAXP) send(ws, { t: 'note', s: 'Party dolub (max 8)' }); return; }
      if (m.g) p.g = clean(m.g, 16);
      invites.set(o.id, { pid: p.id, from: me.id, g: p.g, t: Date.now() });
      sendU(o.id, { t: 'pinvite', pid: p.id, from: me.id, name: me.name, g: p.g }); pushParty(p); break;
    }
    case 'pacc': {
      const iv = invites.get(me.id); const p = parties.get(clean(m.pid, 8)); invites.delete(me.id);
      if (!m.ok || !iv || !p || iv.pid !== p.id) return;
      if (p.members.size >= MAXP) return send(ws, { t: 'note', s: 'Party dolub' });
      leaveParty(me.id); p.members.add(me.id); pushParty(p); pushFriendsOfFriends(me.id); break;
    }
    case 'pgame': { const p = partyOf(me.id); if (!p || p.leader !== me.id) return; p.g = clean(m.g, 16); p.rdy.clear(); pushParty(p); break; }
    case 'prdy': { const p = partyOf(me.id); if (!p) return; if (m.r) p.rdy.add(me.id); else p.rdy.delete(me.id); pushParty(p); break; }
    case 'pleave': leaveParty(me.id); break;
    case 'pkick': { const p = partyOf(me.id); const t = clean(m.id, 8); if (!p || p.leader !== me.id || t === me.id || !p.members.has(t)) return; leaveParty(t); break; }
    case 'pstart': {
      const p = partyOf(me.id); if (!p || p.leader !== me.id || !p.g) return;
      for (const i of p.members) if (i !== p.leader && !p.rdy.has(i)) return send(ws, { t: 'note', s: 'Hamı hazır deyil' });
      const room = p.g + '-' + p.id + '-' + Date.now().toString(36);
      const go = { t: 'pgo', g: p.g, room, ps: [...p.members], leader: p.leader };
      p.members.forEach(i => sendU(i, go)); p.rdy.clear(); pushParty(p); break;
    }
    /* ---- oyun içi relay (claude room ilə eyni API formasında) ---- */
    case 'rj': {
      const n = clean(m.room, 48); if (!n || ws.rooms.size >= 8) return;
      let r = rooms.get(n); if (!r) { r = new Map(); rooms.set(n, r); }
      if (r.size >= 120 && !r.has(me.id)) return;
      r.set(me.id, r.get(me.id) || {}); ws.rooms.add(n);
      send(ws, { t: 'rpeers', room: n, peers: roomPeers(n) });
      r.forEach((_, pid) => { if (pid !== me.id) sendU(pid, { t: 'rpu', room: n, peer: me.id, p: r.get(me.id) }); });
      break;
    }
    case 'rl': { const n = clean(m.room, 48); ws.rooms.delete(n); leaveRoom(me.id, n); break; }
    case 'rp': {
      const n = clean(m.room, 48), r = rooms.get(n); if (!r || !r.has(me.id) || !m.p || typeof m.p !== 'object') return;
      const cur = Object.assign({}, r.get(me.id));
      for (const k in m.p) { if (!/^[A-Za-z_][A-Za-z0-9_]{0,15}$/.test(k)) continue; if (m.p[k] === null) delete cur[k]; else cur[k] = m.p[k]; }
      if (JSON.stringify(cur).length > 2048) return;
      r.set(me.id, cur); r.forEach((_, pid) => { if (pid !== me.id) sendU(pid, { t: 'rpu', room: n, peer: me.id, p: cur }); }); break;
    }
    case 're': {
      const n = clean(m.room, 48), r = rooms.get(n); if (!r || !r.has(me.id)) return;
      const topic = clean(m.topic, 24); const d = m.d; if (JSON.stringify(d === undefined ? null : d).length > 3000) return;
      r.forEach((_, pid) => { if (pid !== me.id) sendU(pid, { t: 'rev', room: n, topic, d, from: me.id }); }); break;
    }
  }
}
function accept(me, o) {
  me.reqIn = me.reqIn.filter(i => i !== o.id); me.reqOut = me.reqOut.filter(i => i !== o.id);
  o.reqIn = o.reqIn.filter(i => i !== me.id); o.reqOut = o.reqOut.filter(i => i !== me.id);
  if (!me.friends.includes(o.id)) me.friends.push(o.id); if (!o.friends.includes(me.id)) o.friends.push(me.id);
  save(); pushFriends(me.id); pushFriends(o.id); sendU(o.id, { t: 'note', s: me.name + ' dostluq istəyini qəbul etdi' });
}

server.listen(PORT, () => console.log('Server ' + PORT + ' portunda işləyir'));
process.on('SIGTERM', () => { try { fs.writeFileSync(DATA, JSON.stringify(DB)); } catch (e) {} process.exit(0); });
