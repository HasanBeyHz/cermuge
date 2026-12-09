'use strict';
// CERMUGE - yetkili oyun sunucusu (Node.js + ws)
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 3000;
let HTML;
try { HTML = fs.readFileSync(path.join(__dirname, 'index.html')); }
catch (e) { HTML = Buffer.from('index.html bulunamadi'); }

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/health')) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(HTML);
});
const wss = new WebSocketServer({ server, maxPayload: 4096 });

// ---------- OYUN SABİTLERİ ----------
const FLOOR = 372, LEFT = 30, RIGHT = 770, GRAV = 1500, SPEED = 190, JUMPV = 600, MAXHP = 100, ULTI_HITS = 10;
const ATK = {
  punch: { dur: .28, a0: .06, a1: .16, range: 52, dmg: 5,  kb: 150, stun: .30 },
  kick:  { dur: .42, a0: .13, a1: .25, range: 64, dmg: 8,  kb: 230, stun: .38 },
  dash:  { dur: .40, a0: .04, a1: .30, range: 50, dmg: 12, kb: 340, stun: .45, cd: 10 },
  upper: { dur: .55, a0: .12, a1: .27, range: 50, dmg: 14, kb: 140, stun: .50, launch: -680, cd: 12 }
};
const U_SMALL = { dmg: 4, kb: 20, stun: .5, ulti: 1 };
const U_FINAL = { dmg: 16, kb: 360, stun: .6, launch: -720, ulti: 1, big: 1 };
const U_TIMES = [.5, .62, .74, .86, .98, 1.1, 1.22], U_FINAL_T = 1.45, U_DUR = 1.9;
const CTRL = new Set(['idle', 'walk', 'jump', 'block']);

const rooms = new Map();
const CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() { let c; do { c = ''; for (let i = 0; i < 4; i++) c += CH[Math.floor(Math.random() * CH.length)]; } while (rooms.has(c)); return c; }
function send(ws, o) { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); }
function mkPlayer(ws, name, idx) { return { ws, name, idx, in: { mx: 0, up: false, dn: false }, q: null, qT: 0 }; }
function resetP(p) {
  Object.assign(p, {
    x: p.idx ? 560 : 240, y: FLOOR, vx: 0, vy: 0, f: p.idx ? -1 : 1, st: 'idle', at: 0, hp: MAXHP, lives: 3,
    meter: 0, cdD: 0, cdU: 0, inv: 0, stun: 0, bs: 0, hit: false, uh: 0, tp: false, ublk: false, q: null, qT: 0
  });
  p.in = { mx: 0, up: false, dn: false };
}
function setSt(p, s) { p.st = s; p.at = 0; p.hit = false; }
const grounded = p => p.y >= FLOOR - 0.5 && p.vy >= 0;
const clampX = x => Math.max(LEFT, Math.min(RIGHT, x));

function startMatch(room) {
  room.players.forEach(resetP);
  room.phase = 'count'; room.cd = 3; room.winner = -1; room.endAt = 0; room.rematch = [false, false]; room.ev = [];
}

// ---------- VURUŞ ----------
function tryHit(room, a, o, A) {
  const dx = (o.x - a.x) * a.f;
  if (dx > -12 && dx < A.range && Math.abs(o.y - a.y) < 66 && o.inv <= 0 && o.st !== 'down' && o.st !== 'ko') {
    a.hit = true; hit(room, a, o, A, false);
  }
}
function hit(room, a, o, A, forceBlk) {
  const blk = A.ulti ? forceBlk : (o.st === 'block' && grounded(o));
  const dmg = blk ? Math.ceil(A.dmg / 2) : A.dmg;          // blok = yarı hasar
  o.hp = Math.max(0, o.hp - dmg);
  if (!A.ulti) a.meter = Math.min(ULTI_HITS, a.meter + 1);   // isabetli vuruş ulti doldurur
  room.ev.push({ k: 'h', x: Math.round(o.x - a.f * 6), y: Math.round(o.y - 52), d: dmg, b: blk ? 1 : 0, g: (A.big || A.dmg >= 12) ? 1 : 0, i: o.idx });
  if (o.hp <= 0) { ko(room, a, o); return; }
  if (A.ulti) {
    if (A.launch) { setSt(o, 'launch'); o.vy = A.launch; o.vx = a.f * A.kb; }
    else { o.st = 'hurt'; o.stun = .5; }
    return;
  }
  if (blk) { o.bs = .18; o.vx = a.f * A.kb * .5; return; }
  o.q = null;
  if (o.st === 'launch' && !A.launch) { o.vx = a.f * A.kb * .4; }
  else if (A.launch || !grounded(o)) { setSt(o, 'launch'); o.vy = A.launch || Math.min(o.vy, -220); o.vx = a.f * A.kb * (A.launch ? 1 : .6); }
  else { setSt(o, 'hurt'); o.stun = A.stun; o.vx = a.f * A.kb; }
}
function ko(room, a, o) {
  o.lives--; setSt(o, 'ko'); o.vy = -380; o.vx = a.f * 260; o.inv = 99; o.q = null;
  room.ev.push({ k: 'ko', i: o.idx, l: o.lives });
  if (o.lives <= 0 && room.winner < 0) { room.winner = a.idx; room.endAt = Date.now() + 2300; }
}

// ---------- AKSİYONLAR ----------
function startAction(room, p, o, a) {
  const g = grounded(p);
  if (a === 'punch' || a === 'kick') { setSt(p, a); if (g) p.vx = 0; room.ev.push({ k: 'sw', i: p.idx }); }
  else if (a === 'dash') { if (p.cdD > 0) return; p.cdD = ATK.dash.cd; setSt(p, 'dash'); room.ev.push({ k: 'da', i: p.idx }); }
  else if (a === 'upper') { if (p.cdU > 0) return; p.cdU = ATK.upper.cd; setSt(p, 'upper'); if (g) p.vx = 0; room.ev.push({ k: 'up', i: p.idx }); }
  else if (a === 'ulti') {
    if (p.meter < ULTI_HITS || o.st === 'ko' || o.st === 'down' || o.inv > 0) return;
    p.meter = 0; setSt(p, 'ulti'); p.vx = 0; p.uh = 0; p.tp = false; p.ublk = o.st === 'block'; p.inv = U_DUR + .2;
    o.q = null; if (o.st !== 'launch') setSt(o, 'hurt'); o.stun = 1; o.vx = 0;
    room.ev.push({ k: 'ul', i: p.idx });
  }
}
function ulti(room, p, o) {
  const T = p.at;
  if (o.st === 'ko') { setSt(p, 'idle'); p.inv = .3; return; }
  if (T < U_FINAL_T && o.st !== 'launch') { o.st = 'hurt'; o.stun = Math.max(o.stun, .4); o.vx = 0; }
  p.vx = 0;
  if (T >= .4 && !p.tp) {          // rakibin dibine ışınlan
    p.tp = true;
    const side = p.x <= o.x ? 1 : -1;
    let nx = o.x - side * 46;
    if (nx < LEFT || nx > RIGHT) nx = o.x + side * 46;
    p.x = clampX(nx); p.f = o.x >= p.x ? 1 : -1;
    room.ev.push({ k: 'tp', i: p.idx });
  }
  while (p.uh < U_TIMES.length && T >= U_TIMES[p.uh]) { p.uh++; hit(room, p, o, U_SMALL, p.ublk); if (o.st === 'ko') return; }
  if (p.uh === U_TIMES.length && T >= U_FINAL_T) { p.uh++; hit(room, p, o, U_FINAL, p.ublk); }
  if (T >= U_DUR) { setSt(p, 'idle'); p.inv = 0; }
}

// ---------- GÜNCELLEME ----------
function update(room, p, o, dt) {
  const fight = room.phase === 'fight' && room.winner < 0;
  p.at += dt;
  if (p.inv > 0) p.inv -= dt;
  if (p.cdD > 0) p.cdD = Math.max(0, p.cdD - dt);
  if (p.cdU > 0) p.cdU = Math.max(0, p.cdU - dt);
  if (p.qT > 0) { p.qT -= dt; if (p.qT <= 0) p.q = null; }
  const g = grounded(p);
  const A = ATK[p.st];
  switch (p.st) {
    case 'punch': case 'kick': case 'upper':
      if (g) p.vx *= Math.max(0, 1 - dt * 12);
      if (!p.hit && p.at >= A.a0 && p.at <= A.a1) tryHit(room, p, o, A);
      if (p.at >= A.dur) setSt(p, g ? 'idle' : 'jump');
      break;
    case 'dash':
      if (p.at < .28) p.vx = p.hit ? p.f * 80 : p.f * 640; else p.vx *= Math.max(0, 1 - dt * 10);
      if (!p.hit && p.at >= A.a0 && p.at <= A.a1) tryHit(room, p, o, A);
      if (p.at >= A.dur) setSt(p, g ? 'idle' : 'jump');
      break;
    case 'ulti': ulti(room, p, o); break;
    case 'hurt':
      p.stun -= dt; p.vx *= Math.max(0, 1 - dt * 6);
      if (p.stun <= 0 && g) setSt(p, 'idle');
      break;
    case 'launch':
      if (g && p.at > .1) { setSt(p, 'down'); p.vx = 0; p.inv = Math.max(p.inv, .9); }
      break;
    case 'down':
      p.vx *= Math.max(0, 1 - dt * 8);
      if (p.at >= .8) { setSt(p, 'idle'); p.inv = Math.max(p.inv, .35); }
      break;
    case 'ko':
      if (g) p.vx *= Math.max(0, 1 - dt * 5);
      if (p.at >= 1.8 && p.lives > 0) { p.hp = MAXHP; setSt(p, 'idle'); p.inv = 1.5; room.ev.push({ k: 're', i: p.idx }); }
      break;
  }
  if (CTRL.has(p.st)) {
    if (p.bs > 0) { p.bs -= dt; p.vx *= Math.max(0, 1 - dt * 8); }
    else if (!fight) { p.vx = 0; if (g && p.st !== 'idle') setSt(p, 'idle'); }
    else {
      const dx = o.x - p.x; if (Math.abs(dx) > 2) p.f = dx > 0 ? 1 : -1;
      if (p.q) { const a = p.q; p.q = null; startAction(room, p, o, a); }
      if (CTRL.has(p.st)) {
        const i = p.in;
        if (g) {
          if (i.dn) { p.vx = 0; if (p.st !== 'block') setSt(p, 'block'); }
          else if (i.up) { p.vy = -JUMPV; p.vx = i.mx * SPEED; setSt(p, 'jump'); room.ev.push({ k: 'j', i: p.idx }); }
          else { p.vx = i.mx * SPEED; const s = i.mx ? 'walk' : 'idle'; if (p.st !== s) setSt(p, s); }
        } else { p.vx = i.mx * SPEED * .85; if (p.st !== 'jump') setSt(p, 'jump'); }
      }
    }
  }
  // fizik
  if (!grounded(p) || p.vy < 0) {
    p.vy += GRAV * dt; p.y += p.vy * dt;
    if (p.y >= FLOOR) { p.y = FLOOR; p.vy = 0; }
  }
  p.x = clampX(p.x + p.vx * dt);
}
function separate(a, b) {
  const skip = s => s === 'ko' || s === 'down';
  if (skip(a.st) || skip(b.st) || Math.abs(a.y - b.y) > 70) return;
  const dx = b.x - a.x, ov = 34 - Math.abs(dx);
  if (ov <= 0) return;
  const d = dx > 0 ? 1 : dx < 0 ? -1 : (a.idx ? -1 : 1);
  a.x = clampX(a.x - d * ov / 2); b.x = clampX(b.x + d * ov / 2);
  const ov2 = 34 - Math.abs(b.x - a.x);
  if (ov2 > 0) {
    if (a.x <= LEFT || a.x >= RIGHT) b.x = clampX(b.x + d * ov2); else a.x = clampX(a.x - d * ov2);
  }
}
function step(room, dt, now, tick) {
  if (room.phase === 'count') { room.cd -= dt; if (room.cd <= 0) { room.cd = 0; room.phase = 'fight'; room.ev.push({ k: 'go' }); } }
  const [a, b] = room.players;
  if (tick & 1) { update(room, a, b, dt); update(room, b, a, dt); } else { update(room, b, a, dt); update(room, a, b, dt); }
  separate(a, b);
  if (room.phase === 'fight' && room.endAt && now >= room.endAt) {
    room.phase = 'over';
    for (const p of room.players) send(p.ws, { t: 'over', w: room.winner });
  }
}
function broadcast(room) {
  const msg = JSON.stringify({
    t: 's', ph: room.phase, cd: Math.ceil(room.cd), ev: room.ev,
    p: room.players.map(p => ({
      x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, f: p.f, s: p.st, a: Math.round(p.at * 100) / 100,
      h: p.hp, l: p.lives, m: p.meter, d: Math.round(p.cdD * 10) / 10, u: Math.round(p.cdU * 10) / 10,
      v: (p.inv > 0 && p.st !== 'ulti' && p.st !== 'ko') ? 1 : 0
    }))
  });
  room.ev = [];
  for (const p of room.players) if (p.ws.readyState === WebSocket.OPEN) p.ws.send(msg);
}

let last = Date.now(), tickN = 0;
setInterval(() => {
  const now = Date.now(), dt = Math.min(.05, (now - last) / 1000); last = now; tickN++;
  for (const room of rooms.values()) {
    if (room.phase === 'wait' || room.players.length < 2) continue;
    step(room, dt, now, tickN);
    if (tickN % 2 === 0) broadcast(room);   // 30 Hz durum yayını
  }
}, 1000 / 60);

// ---------- BAĞLANTI ----------
function cleanName(n) { n = String(n || '').replace(/[<>]/g, '').trim().slice(0, 12); return n || 'Oyuncu'; }
function me(ws) { const r = ws.room; return r && r.players[ws.idx] && r.players[ws.idx].ws === ws ? r.players[ws.idx] : null; }
function leave(ws) {
  const r = ws.room; if (!r) return;
  ws.room = null; rooms.delete(r.code);
  for (const p of r.players) if (p.ws !== ws) { p.ws.room = null; send(p.ws, { t: 'left' }); }
}
function handle(ws, m) {
  switch (m.t) {
    case 'create': {
      leave(ws);
      const code = newCode();
      const room = { code, players: [mkPlayer(ws, cleanName(m.name), 0)], phase: 'wait', cd: 0, ev: [], rematch: [false, false], winner: -1, endAt: 0 };
      rooms.set(code, room); ws.room = room; ws.idx = 0;
      send(ws, { t: 'created', code });
      break;
    }
    case 'join': {
      const code = String(m.code || '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room) return send(ws, { t: 'err', msg: 'Oda bulunamadı. Kodu kontrol et.' });
      if (room.players[0].ws === ws) return;
      if (room.players.length > 1 || room.phase !== 'wait') return send(ws, { t: 'err', msg: 'Bu oda dolu.' });
      leave(ws);
      room.players.push(mkPlayer(ws, cleanName(m.name), 1)); ws.room = room; ws.idx = 1;
      startMatch(room);
      const names = room.players.map(p => p.name);
      room.players.forEach(p => send(p.ws, { t: 'start', you: p.idx, names }));
      break;
    }
    case 'in': {
      const p = me(ws); if (!p) return;
      const mx = +m.mx; p.in.mx = mx > 0 ? 1 : mx < 0 ? -1 : 0; p.in.up = !!m.up; p.in.dn = !!m.dn;
      break;
    }
    case 'act': {
      const p = me(ws); if (!p) return;
      if (['punch', 'kick', 'dash', 'upper', 'ulti'].includes(m.a)) { p.q = m.a; p.qT = .25; }
      break;
    }
    case 'rematch': {
      const r = ws.room; if (!r || r.phase !== 'over') return;
      r.rematch[ws.idx] = true;
      r.players.forEach(p => send(p.ws, { t: 'rm', v: r.rematch }));
      if (r.rematch[0] && r.rematch[1]) {
        startMatch(r);
        const names = r.players.map(p => p.name);
        r.players.forEach(p => send(p.ws, { t: 'start', you: p.idx, names }));
      }
      break;
    }
    case 'leave': leave(ws); break;
    case 'pg': send(ws, { t: 'po', c: m.c }); break;
  }
}
wss.on('connection', ws => {
  ws.isAlive = true; ws.room = null;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => { let m; try { m = JSON.parse(raw); } catch (e) { return; } if (m && typeof m.t === 'string') handle(ws, m); });
  ws.on('close', () => leave(ws));
  ws.on('error', () => {});
});
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; try { ws.ping(); } catch (e) {}
  }
}, 15000);

server.listen(PORT, () => console.log('Cermuge sunucusu calisiyor, port ' + PORT));
