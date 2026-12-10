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
// LEFT/RIGHT: dövüş alanı sınırı (oyuncular kenardaki tuşların altına girmesin)
const FLOOR = 372, LEFT = 150, RIGHT = 610, GRAV = 2000, SPEED = 245, JUMPV = 690, MAXHP = 100, ULTI_HITS = 10, GUARD = 50;
const DASH_V = 760, FIN_T = 5;   // FIN_T: FINISH HIM için verilen süre (sn)
const ATK = {
  punch: { dur: .22, a0: .05, a1: .13, range: 52, dmg: 6,  kb: 160, stun: .28 },
  kick:  { dur: .34, a0: .10, a1: .20, range: 64, dmg: 9,  kb: 240, stun: .34 },
  akick: { dur: .80, a0: .04, a1: .80, range: 46, dmg: 8,  kb: 210, stun: .32 },
  dash:  { dur: .34, a0: .03, a1: .26, range: 50, dmg: 12, kb: 340, stun: .42, cd: 6 },
  upper: { dur: .46, a0: .10, a1: .22, range: 50, dmg: 14, kb: 140, stun: .45, launch: -760, cd: 8 }
};
// Kartal ultisi: Çermik Fırtınası (ışınlanma + kombo)
const U_SMALL = { dmg: 4, kb: 20, stun: .5, ulti: 1, hs: .035 };
const U_FINAL = { dmg: 16, kb: 360, stun: .6, launch: -720, ulti: 1, big: 1 };
const U_TIMES = [.5, .62, .74, .86, .98, 1.1, 1.22], U_FINAL_T = 1.45, U_DUR = 1.9;
// Pars ultisi: Kaplıca Dalgası (yerde ilerleyen sıcak su dalgası, zıplayarak kaçılabilir)
const W_SMALL = { dmg: 5, kb: 10, stun: .4, ulti: 1, hs: .03 };
const W_FINAL = { dmg: 15, kb: 320, stun: .6, launch: -650, ulti: 1, big: 1 };
const W_SPEED = 560;
const CTRL = new Set(['idle', 'walk', 'jump', 'block']);

const rooms = new Map();
const CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() { let c; do { c = ''; for (let i = 0; i < 4; i++) c += CH[Math.floor(Math.random() * CH.length)]; } while (rooms.has(c)); return c; }
function send(ws, o) { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); }
function cleanName(n) { n = String(n || '').replace(/[<>]/g, '').trim().slice(0, 12); return n || 'Oyuncu'; }
function mkPlayer(ws, m, idx) { return { ws, name: cleanName(m.name), ch: m.ch === 1 ? 1 : 0, idx, in: { mx: 0, up: false, dn: false }, q: null, qT: 0 }; }
function resetP(p) {
  Object.assign(p, {
    x: p.idx ? 480 : 280, y: FLOOR, vx: 0, vy: 0, f: p.idx ? -1 : 1, st: 'idle', at: 0, hp: MAXHP, lives: 3,
    meter: 0, cdD: 0, cdU: 0, inv: 0, stun: 0, bs: 0, hit: false, uh: 0, tp: false, ublk: false, q: null, qT: 0,
    combo: 0, guard: GUARD, gT: 9
  });
  p.in = { mx: 0, up: false, dn: false };
}
function setSt(p, s) { p.st = s; p.at = 0; p.hit = false; }
const grounded = p => p.y >= FLOOR - 0.5 && p.vy >= 0;
const clampX = x => Math.max(LEFT, Math.min(RIGHT, x));

function startMatch(room) {
  room.players.forEach(resetP);
  room.phase = 'count'; room.cd = 3.6; room.winner = -1; room.endAt = 0; room.rematch = [false, false];
  room.ev = []; room.hs = 0; room.slow = 0; room.proj = null; room.finish = null;
}
function sendStart(room) {
  const names = room.players.map(p => p.name), chars = room.players.map(p => p.ch);
  room.players.forEach(p => send(p.ws, { t: 'start', you: p.idx, names, chars, sc: room.score }));
}

// ---------- VURUŞ ----------
function canBeHit(o) { return o.inv <= 0 && o.st !== 'down' && o.st !== 'ko'; }
function tryHit(room, a, o, A) {
  const dx = (o.x - a.x) * a.f;
  if (dx > -12 && dx < A.range && Math.abs(o.y - a.y) < 66 && canBeHit(o)) { a.hit = true; hit(room, a, o, A, false); }
}
function hit(room, a, o, A, forceBlk) {
  // FINISH HIM aşamasında: sersemlemiş rakibe sıradan vuruş = düz K.O. (bitirici yerine)
  if (room.finish) { if (!room.finish.done && o.st === 'dizzy' && a.idx === room.finish.w) plainFinish(room, a, o); return; }
  const blk = A.ulti ? forceBlk : (o.st === 'block' && grounded(o));
  let dmg;
  if (blk) dmg = Math.ceil(A.dmg / 2);                       // blok = yarı hasar
  else {
    o.combo = (o.st === 'hurt' || o.st === 'launch') ? o.combo + 1 : 1;
    const sc = (A.ulti || o.combo <= 2) ? 1 : Math.max(.5, 1 - (o.combo - 2) * .1);   // kombo hasar azalması
    dmg = Math.max(1, Math.round(A.dmg * sc));
  }
  o.hp = Math.max(0, o.hp - dmg);
  if (!A.ulti) a.meter = Math.min(ULTI_HITS, a.meter + 1);
  const big = !!(A.big || A.dmg >= 12);
  room.hs = Math.max(room.hs, A.hs || (big ? .1 : .06));     // vuruş donması
  room.ev.push({ k: 'h', x: Math.round(o.x - a.f * 6), y: Math.round(o.y - 52), d: dmg, b: blk ? 1 : 0, g: big ? 1 : 0, i: o.idx, c: blk ? 0 : o.combo });
  if (o.hp <= 0) { ko(room, a, o); return; }
  if (blk) {
    o.vx = a.f * A.kb * (A.ulti ? .3 : .5);
    if (!A.ulti) {
      o.guard -= A.dmg * 2.5; o.gT = 0;
      if (o.guard <= 0) {                                      // blok kırıldı
        o.guard = GUARD; setSt(o, 'hurt'); o.stun = .9; o.vx = a.f * 120; o.q = null;
        room.ev.push({ k: 'gb', i: o.idx, x: Math.round(o.x), y: Math.round(o.y - 50) });
        return;
      }
    }
    o.bs = A.ulti ? .25 : .18;
    return;
  }
  o.q = null;
  if (A.ulti) {
    if (A.launch) { setSt(o, 'launch'); o.vy = A.launch; o.vx = a.f * A.kb; }
    else { o.st = 'hurt'; o.stun = Math.max(o.stun, A.stun); }
    return;
  }
  if (o.st === 'launch' && !A.launch) { o.vx = a.f * A.kb * .4; }
  else if (A.launch || !grounded(o)) { setSt(o, 'launch'); o.vy = A.launch || Math.min(o.vy, -220); o.vx = a.f * A.kb * (A.launch ? 1 : .6); }
  else { setSt(o, 'hurt'); o.stun = A.stun; o.vx = a.f * A.kb; }
}
function ko(room, a, o) {
  o.lives--; o.q = null; o.combo = 0; room.proj = null;
  if (o.lives <= 0 && room.winner < 0) {                       // son can: FINISH HIM!
    room.winner = a.idx; room.finish = { w: a.idx, t: FIN_T, done: false };
    setSt(o, 'dizzy'); o.vx = 0; if (o.vy < 0) o.vy = 0; o.inv = 0; o.stun = 0; o.bs = 0;
    a.q = null; room.slow = .6;
    room.ev.push({ k: 'fh', i: o.idx });
    return;
  }
  setSt(o, 'ko'); o.vy = -380; o.vx = a.f * 260; o.inv = 99;
  room.slow = .9;                                              // KO yavaş çekim
  room.ev.push({ k: 'ko', i: o.idx, l: o.lives });
}
function plainFinish(room, a, o) {
  room.finish.done = true; room.finish.fat = false;
  setSt(o, 'ko'); o.vy = -420; o.vx = a.f * 300; o.inv = 99;
  room.slow = .9; room.hs = .12;
  room.ev.push({ k: 'ko', i: o.idx, l: 0 });
  room.endAt = Date.now() + 2600;
}
// Bitirici hareketler (karaktere özel). Yeni karakterde buraya bir giriş eklemek yeterli.
const FATAL = [
  // 0 KARTAL — Kartal Pençesi: ışınlan, 8 vuruşluk seri, gökyüzüne yollayan dev aparkat
  (room, p, o, T) => {
    if (T >= .45 && !p.tp) {
      p.tp = true;
      const side = p.x <= o.x ? 1 : -1; let nx = o.x - side * 40;
      if (nx < LEFT || nx > RIGHT) nx = o.x + side * 40;
      p.x = clampX(nx); p.f = o.x >= p.x ? 1 : -1;
      room.ev.push({ k: 'tp', i: p.idx });
    }
    while (p.uh < 8 && T >= .55 + p.uh * .11) {
      p.uh++; room.ev.push({ k: 'fs', x: Math.round(o.x - p.f * 6), y: Math.round(o.y - 40 - (p.uh % 3) * 8), i: o.idx });
    }
    if (p.uh === 8 && T >= 1.45) { p.uh++; launchVictim(room, p, o, 0); }
  },
  // 1 PARS — Kaynar Geyzer: yere vurur, rakibin altından kaynar su fışkırır
  (room, p, o, T) => {
    if (T >= .6 && !p.tp) { p.tp = true; room.ev.push({ k: 'gr', x: Math.round(o.x) }); }
    if (p.uh === 0 && T >= 1.35) { p.uh = 1; launchVictim(room, p, o, 1); }
  }
];
function launchVictim(room, p, o, c) {
  setSt(o, 'fly'); o.vy = -1500; o.vx = 0;
  room.hs = .15; room.finish.fat = true;
  room.ev.push({ k: 'fb', i: p.idx, x: Math.round(o.x), c });
  room.endAt = Date.now() + 3400;
}

// ---------- AKSİYONLAR ----------
function startAction(room, p, o, a) {
  const g = grounded(p);
  if (a === 'punch') { setSt(p, 'punch'); if (g) p.vx = 0; room.ev.push({ k: 'sw', i: p.idx }); }
  else if (a === 'kick') {
    if (g) { setSt(p, 'kick'); p.vx = 0; }
    else { setSt(p, 'akick'); p.vx = p.f * 360; p.vy = Math.max(p.vy, 480); }   // havada: dalış tekmesi
    room.ev.push({ k: 'sw', i: p.idx });
  }
  else if (a === 'dash') { if (p.cdD > 0) return; p.cdD = ATK.dash.cd; setSt(p, 'dash'); room.ev.push({ k: 'da', i: p.idx }); }
  else if (a === 'upper') { if (p.cdU > 0) return; p.cdU = ATK.upper.cd; setSt(p, 'upper'); if (g) p.vx = 0; room.ev.push({ k: 'up', i: p.idx }); }
  else if (a === 'ulti' && room.finish) {                     // FINISH HIM'de ulti tuşu = bitirici
    const F = room.finish;
    if (F.done || F.w !== p.idx || !g) return;
    F.done = true; room.proj = null;
    setSt(p, 'fatal'); p.vx = 0; p.uh = 0; p.tp = false; p.f = o.x >= p.x ? 1 : -1;
    setSt(o, 'fvic'); o.vx = 0;
    room.ev.push({ k: 'fa', i: p.idx, c: p.ch });
  }
  else if (a === 'ulti') {
    if (p.meter < ULTI_HITS) return;
    if (p.ch === 1) {
      if (room.proj) return;
      p.meter = 0; setSt(p, 'ulti2'); p.vx = 0; p.tp = false; p.inv = 1.0;
      room.ev.push({ k: 'ul', i: p.idx });
    } else {
      if (o.st === 'ko' || o.st === 'down' || o.inv > 0) return;
      p.meter = 0; setSt(p, 'ulti'); p.vx = 0; p.uh = 0; p.tp = false; p.ublk = o.st === 'block' && grounded(o); p.inv = U_DUR + .2;
      o.q = null; o.combo = 0; if (o.st !== 'launch') setSt(o, p.ublk ? 'block' : 'hurt'); o.stun = 1; o.vx = 0;
      room.ev.push({ k: 'ul', i: p.idx });
    }
  }
}
function ulti(room, p, o) {
  const T = p.at;
  if (o.st === 'ko' || room.finish) { setSt(p, 'idle'); p.inv = .3; return; }
  if (T < U_FINAL_T && o.st !== 'launch') {
    if (p.ublk) { o.st = 'block'; o.bs = Math.max(o.bs, .3); } else { o.st = 'hurt'; o.stun = Math.max(o.stun, .4); }
    o.vx = 0;
  }
  p.vx = 0;
  if (T >= .4 && !p.tp) {          // rakibin dibine ışınlan
    p.tp = true;
    const side = p.x <= o.x ? 1 : -1;
    let nx = o.x - side * 46;
    if (nx < LEFT || nx > RIGHT) nx = o.x + side * 46;
    p.x = clampX(nx); p.f = o.x >= p.x ? 1 : -1;
    room.ev.push({ k: 'tp', i: p.idx });
  }
  while (p.uh < U_TIMES.length && T >= U_TIMES[p.uh]) { p.uh++; hit(room, p, o, U_SMALL, p.ublk); if (o.hp <= 0 || room.finish) return; }
  if (p.uh === U_TIMES.length && T >= U_FINAL_T) { p.uh++; hit(room, p, o, U_FINAL, p.ublk); }
  if (T >= U_DUR) { setSt(p, 'idle'); p.inv = 0; }
}
function stepProj(room, dt) {
  const w = room.proj; if (!w) return;
  const a = room.players[w.own], o = room.players[1 - w.own];
  if (!w.eng) {
    w.x += w.f * W_SPEED * dt;
    if (w.x < LEFT - 30 || w.x > RIGHT + 30) { room.proj = null; return; }
    if (Math.abs(o.x - w.x) < 26 && o.y > FLOOR - 48 && canBeHit(o)) {
      w.eng = true; w.blk = o.st === 'block' && grounded(o); w.ht = 0; w.hits = 0; o.combo = 0; o.q = null;
      room.ev.push({ k: 'we', i: o.idx });
    }
    return;
  }
  if (o.st === 'ko' || room.finish) { room.proj = null; return; }
  w.x = o.x;
  if (w.blk) { o.st = 'block'; o.bs = Math.max(o.bs, .3); o.vx = 0; }
  else if (o.st !== 'launch') { o.st = 'hurt'; o.stun = Math.max(o.stun, .4); o.vx = 0; }
  w.ht -= dt;
  if (w.ht <= 0) {
    w.hits++; w.ht = .09;
    if (w.hits < 6) hit(room, a, o, W_SMALL, w.blk);
    else { hit(room, a, o, W_FINAL, w.blk); room.proj = null; }
    if (room.finish) room.proj = null;
  }
}

// ---------- BOT (1-20 seviye) ----------
// k: 0 (Sv.1) .. 1 (Sv.20). Seviye arttıkça: daha hızlı tepki, daha çok blok, daha isabetli saldırı, daha az hata.
function botThink(room, p, o, dt) {
  const B = p.bot, k = B.k, R = Math.random;
  const F = room.finish, myFin = F && !F.done && F.w === p.idx;
  if (room.phase !== 'fight' || (room.winner >= 0 && !myFin)) { p.in = { mx: 0, up: false, dn: false }; return; }
  B.tt -= dt; if (B.tt > 0) return;
  B.tt = B.think * (0.7 + R() * 0.6);
  if (myFin) {                                                               // bot da bitirici yapar
    const fx = o.x - p.x;
    p.in = { mx: Math.abs(fx) > 55 ? Math.sign(fx) : 0, up: false, dn: false };
    if (F.t < FIN_T - 1.2) {
      if (R() < .3 + .65 * k) { p.q = 'ulti'; p.qT = .25; }
      else if (Math.abs(fx) < 55) { p.q = 'punch'; p.qT = .25; }
    }
    return;
  }
  const dx = o.x - p.x, d = Math.abs(dx), dir = dx >= 0 ? 1 : -1, g = grounded(p);
  const oAtk = ['punch', 'kick', 'akick', 'dash', 'upper'].includes(o.st) && o.at < .22;
  const A = ATK[o.st];
  const oVuln = o.st === 'hurt' || o.st === 'launch' || (A && o.at > A.a1) || o.st === 'ulti2';
  let mx = 0, up = false, dn = false, act = null;
  const w = room.proj;
  if (w && w.own === o.idx && !w.eng && Math.sign(p.x - w.x) === w.f && Math.abs(p.x - w.x) < 150 && R() < .1 + .85 * k) {
    up = g; mx = 0;                                                          // dalgadan zıplayarak kaç
  } else if (p.meter >= ULTI_HITS && R() < .3 + .6 * k && (p.ch === 1 ? (d > 60 && o.y > FLOOR - 40) : (o.inv <= 0 && o.st !== 'down'))) {
    act = 'ulti';
  } else if (oAtk && d < 95 && g && R() < .03 + .85 * k) {
    dn = true;                                                               // blok
  } else if (o.y < FLOOR - 50 && d < 70 && p.cdU <= 0 && R() < .6 * k) {
    act = 'upper';                                                           // havadakine aparkat
  } else if (d < 58) {
    if (R() < .25 + .7 * k || (oVuln && R() < k)) {
      act = (oVuln && p.cdU <= 0 && R() < .35 * k) ? 'upper' : (R() < .55 ? 'punch' : 'kick');
    } else if (R() < .5 * (1 - k)) mx = -dir;
    else if (R() < .12) { up = g; mx = -dir; }
  } else if (d < 210 && p.cdD <= 0 && R() < .12 + .4 * k) {
    act = 'dash';
  } else {
    mx = dir;
    if (g && d > 60 && d < 115 && R() < .22 * k) up = true;                  // üstüne zıplayıp gir
    else if (g && d > 130 && R() < .04) up = true;
  }
  if (!g && d < 85 && o.y >= p.y && R() < .3 + .6 * k) act = 'kick';        // havadan dalış tekmesi
  if (R() < .35 * (1 - k)) { act = null; dn = false; mx = R() < .5 ? -1 : 1; } // düşük seviyede hatalar
  p.in = { mx, up, dn };
  if (act) { p.q = act; p.qT = .25; }
}

// ---------- GÜNCELLEME ----------
function update(room, p, o, dt) {
  const F = room.finish;
  const fight = room.phase === 'fight' && (room.winner < 0 || (F && !F.done && F.w === p.idx));
  p.at += dt;
  if (p.inv > 0) p.inv -= dt;
  if (p.cdD > 0) p.cdD = Math.max(0, p.cdD - dt);
  if (p.cdU > 0) p.cdU = Math.max(0, p.cdU - dt);
  if (p.qT > 0) { p.qT -= dt; if (p.qT <= 0) p.q = null; }
  p.gT += dt; if (p.gT > 1) p.guard = Math.min(GUARD, p.guard + 15 * dt);
  if (CTRL.has(p.st) && p.bs <= 0) p.combo = 0;
  const g = grounded(p);
  const A = ATK[p.st];
  switch (p.st) {
    case 'punch': case 'kick': case 'upper':
      if (g) p.vx *= Math.max(0, 1 - dt * 12);
      if (!p.hit && p.at >= A.a0 && p.at <= A.a1) tryHit(room, p, o, A);
      if (p.at >= A.dur) setSt(p, g ? 'idle' : 'jump');
      break;
    case 'akick':
      if (!p.hit && p.at >= A.a0) {
        const dx = (o.x - p.x) * p.f, dy = o.y - p.y;
        if (dx > -12 && dx < A.range && dy > -10 && dy < 95 && canBeHit(o)) { p.hit = true; hit(room, p, o, A, false); p.vy = -320; p.vx = -p.f * 120; }
      }
      if (g && p.at > .05) { setSt(p, 'idle'); p.bs = .14; }
      else if (p.at >= A.dur) setSt(p, 'jump');
      break;
    case 'dash':
      if (p.at < .24) p.vx = p.hit ? p.f * 80 : p.f * DASH_V; else p.vx *= Math.max(0, 1 - dt * 12);
      if (!p.hit && p.at >= A.a0 && p.at <= A.a1) tryHit(room, p, o, A);
      if (p.at >= A.dur) setSt(p, g ? 'idle' : 'jump');
      break;
    case 'ulti': ulti(room, p, o); break;
    case 'ulti2':
      p.vx = 0;
      if (p.at >= .5 && !p.tp) {
        p.tp = true;
        room.proj = { x: clampX(p.x + p.f * 30), f: p.f, own: p.idx, eng: false, blk: false, ht: 0, hits: 0 };
        room.ev.push({ k: 'wv', i: p.idx });
      }
      if (p.at >= 1.0) { setSt(p, 'idle'); p.inv = 0; }
      break;
    case 'hurt':
      p.stun -= dt; p.vx *= Math.max(0, 1 - dt * 6);
      if (p.stun <= 0 && g) setSt(p, 'idle');
      break;
    case 'launch':
      if (g && p.at > .1) { setSt(p, 'down'); p.vx = 0; p.inv = Math.max(p.inv, .9); }
      break;
    case 'down':
      p.vx *= Math.max(0, 1 - dt * 8);
      if (p.at >= .6) { setSt(p, 'idle'); p.inv = Math.max(p.inv, .35); }
      break;
    case 'ko':
      if (g) p.vx *= Math.max(0, 1 - dt * 5);
      if (p.at >= 1.3 && p.lives > 0) { p.hp = MAXHP; p.guard = GUARD; setSt(p, 'idle'); p.inv = 1.2; room.ev.push({ k: 're', i: p.idx }); }
      break;
    case 'dizzy': p.vx *= Math.max(0, 1 - dt * 8); break;     // sersem, bitirici bekliyor
    case 'fvic': p.vx = 0; break;                              // bitiricide kilitli
    case 'fly': break;                                         // gökyüzüne uçuyor
    case 'fatal':
      p.vx = 0; FATAL[p.ch](room, p, o, p.at);
      if (p.at >= 2.2) setSt(p, 'idle');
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
  if (p.st === 'fly') { p.y += p.vy * dt; return; }            // yerçekimsiz, ekrandan çıkar
  if (!grounded(p) || p.vy < 0) {
    p.vy += GRAV * dt; p.y += p.vy * dt;
    if (p.y >= FLOOR) { p.y = FLOOR; p.vy = 0; }
  }
  p.x = clampX(p.x + p.vx * dt);
}
function separate(a, b) {
  const skip = s => s === 'ko' || s === 'down' || s === 'fly';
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
  if (room.phase === 'fight' && room.endAt && now >= room.endAt) {
    room.phase = 'over'; room.score[room.winner]++;
    const fat = !!(room.finish && room.finish.fat);
    for (const p of room.players) send(p.ws, { t: 'over', w: room.winner, sc: room.score, fat });
  }
  if (room.hs > 0) { room.hs -= dt; return; }                 // vuruş donması: simülasyon kısa süre durur
  if (room.slow > 0) { room.slow -= dt; dt *= .3; }
  const F = room.finish;
  if (F && !F.done) {                                          // FINISH HIM süresi doldu: rakip yığılır
    F.t -= dt;
    if (F.t <= 0) {
      F.done = true; F.fat = false; const o = room.players[1 - F.w];
      setSt(o, 'ko'); o.vy = -200; o.vx = 0; o.inv = 99;
      room.ev.push({ k: 'ko', i: o.idx, l: 0 }); room.endAt = now + 2600;
    }
  }
  if (room.phase === 'count') { room.cd -= dt; if (room.cd <= 0) { room.cd = 0; room.phase = 'fight'; room.ev.push({ k: 'go' }); } }
  for (const p of room.players) if (p.bot) botThink(room, p, room.players[1 - p.idx], dt);
  const [a, b] = room.players;
  if (tick & 1) { update(room, a, b, dt); update(room, b, a, dt); } else { update(room, b, a, dt); update(room, a, b, dt); }
  stepProj(room, dt);
  separate(a, b);
}
function broadcast(room) {
  const w = room.proj;
  const msg = JSON.stringify({
    t: 's', ph: room.phase, cd: Math.ceil(room.cd), ev: room.ev,
    pj: w ? { x: Math.round(w.x), f: w.f, e: w.eng ? 1 : 0 } : 0,
    fn: room.finish && !room.finish.done ? { w: room.finish.w, t: Math.ceil(room.finish.t) } : 0,
    sl: room.hs > 0 ? 0 : room.slow > 0 ? .3 : 1,
    p: room.players.map(p => ({
      x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, f: p.f, s: p.st, a: Math.round(p.at * 100) / 100,
      h: p.hp, l: p.lives, m: p.meter, d: Math.round(p.cdD * 10) / 10, u: Math.round(p.cdU * 10) / 10,
      g: Math.round(p.guard), v: (p.inv > 0 && p.st !== 'ulti' && p.st !== 'ulti2' && p.st !== 'ko') ? 1 : 0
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
function me(ws) { const r = ws.room; return r && r.players[ws.idx] && r.players[ws.idx].ws === ws ? r.players[ws.idx] : null; }
function leave(ws) {
  const r = ws.room; if (!r) return;
  ws.room = null; rooms.delete(r.code);
  for (const p of r.players) if (p.ws !== ws) { p.ws.room = null; send(p.ws, { t: 'left' }); }
}
function mkRoom(ws, m, quick) {
  const code = newCode();
  const room = { code, quick, players: [mkPlayer(ws, m, 0)], phase: 'wait', cd: 0, ev: [], rematch: [false, false], winner: -1, endAt: 0, score: [0, 0], hs: 0, slow: 0, proj: null };
  rooms.set(code, room); ws.room = room; ws.idx = 0;
  return room;
}
function joinRoom(room, ws, m) {
  room.players.push(mkPlayer(ws, m, 1)); ws.room = room; ws.idx = 1;
  startMatch(room); sendStart(room);
}
function handle(ws, m) {
  switch (m.t) {
    case 'create': { leave(ws); const r = mkRoom(ws, m, false); send(ws, { t: 'created', code: r.code }); break; }
    case 'quick': {
      leave(ws);
      let room = null;
      for (const r of rooms.values()) if (r.quick && r.phase === 'wait' && r.players.length === 1) { room = r; break; }
      if (room) joinRoom(room, ws, m); else { mkRoom(ws, m, true); send(ws, { t: 'queued' }); }
      break;
    }
    case 'bot': {
      leave(ws);
      const r = mkRoom(ws, m, false); r.bot = true;
      const lv = Math.max(1, Math.min(20, Math.round(+m.lv) || 1)), k = (lv - 1) / 19;
      const fake = { readyState: 0, send() {}, room: null };   // botun gerçek bağlantısı yok
      const bp = mkPlayer(fake, { name: 'BOT Sv.' + lv, ch: m.bch === 1 ? 1 : 0 }, 1);
      bp.bot = { lv, k, think: .6 - .52 * k, tt: 0 };          // düşünme aralığı: 0.60 sn → 0.08 sn
      r.players.push(bp);
      startMatch(r); sendStart(r);
      break;
    }
    case 'join': {
      const code = String(m.code || '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room || room.quick || room.bot) return send(ws, { t: 'err', msg: 'Oda bulunamadı. Kodu kontrol et.' });
      if (room.players[0].ws === ws) return;
      if (room.players.length > 1 || room.phase !== 'wait') return send(ws, { t: 'err', msg: 'Bu oda dolu.' });
      leave(ws); joinRoom(room, ws, m);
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
      if (r.bot) r.rematch[1] = true;                         // bot rövanşı her zaman kabul eder
      r.players.forEach(p => send(p.ws, { t: 'rm', v: r.rematch }));
      if (r.rematch[0] && r.rematch[1]) { startMatch(r); sendStart(r); }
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
