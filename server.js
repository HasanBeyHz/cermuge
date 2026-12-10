'use strict';
// CERMUGE - yetkili oyun sunucusu (Node.js + ws) · 10 karakter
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

// =====================================================================
//  OYUN SABİTLERİ
// =====================================================================
const FLOOR = 372, LEFT = 150, RIGHT = 610, GRAV = 2000, SPEED = 245, JUMPV = 690, ULTI_HITS = 10, GUARD = 50;
const DASH_V = 760, FIN_T = 10;  // FIN_T: FINISH HIM için verilen süre (sn)
const CTRL = new Set(['idle', 'walk', 'jump', 'block']);
const VICTIM = new Set(['dizzy', 'fvic', 'fly', 'bury', 'charred', 'grabbed']);

// Karakter sırası (istemciyle aynı): 0 Kartal, 1 Pars, 2 Şero, 3 Sakr, 4 Kenji, 5 Garba, 6 Lin, 7 Niko, 8 Bruno, 9 Rüstem
const KARTAL = 0, PARS = 1, SERO = 2, SAKR = 3, KENJI = 4, GARBA = 5, LIN = 6, NIKO = 7, BRUNO = 8, RUSTEM = 9;
const NCH = 10;

// ---------- TEMEL SALDIRILAR ----------
const BASE = {
  punch: { dur: .22, a0: .05, a1: .13, range: 52, dmg: 6, kb: 160, stun: .28, light: 1 },
  kick:  { dur: .34, a0: .10, a1: .20, range: 64, dmg: 9, kb: 240, stun: .34 },
  akick: { dur: .80, a0: .04, a1: .80, range: 46, dmg: 8, kb: 210, stun: .32 }
};
// ---------- KARAKTER TABLOSU (denge ayarları burada) ----------
// hp: can · spd: yürüme · jmp: zıplama · air: havada hız · pM/kM: yumruk/tekme hasar çarpanı
// pR/kR: menzil eki · pT/kT: süre çarpanı · def: alınan hasar çarpanı · guard: koruma barı çarpanı · meter: ulti dolum çarpanı
const C = [
  /* 0 KARTAL  */ { hp: 93, spd: 1.02, jmp: 1.00, air: .9,  pM: 0.96, kM: 0.96, pR: 0,  kR: 0,  pT: 1,    kT: 1,    def: 1,   guard: 1,   meter: 1.0, cd1: 6, cd2: 10 },
  /* 1 PARS    */ { hp: 108, spd: .98,  jmp: 1.00, air: .9,  pM: 1.1, kM: 1.1, pR: 0,  kR: 4,  pT: 1,    kT: 1,    def: 1,   guard: 1,   meter: 1.1,  cd1: 6, cd2: 3.2 },
  /* 2 ŞERO    */ { hp: 90,  spd: 1.05, jmp: 1.06, air: 1.15, pM: .95, kM: 1.05, pR: 0,  kR: 4,  pT: 1,    kT: .95,  def: 1,   guard: 1,   meter: 1,    cd1: 2.8, cd2: 7 },
  /* 3 SAKR    */ { hp: 88,  spd: 1.1, jmp: 1.00, air: .95, pM: 0.95, kM: 0.95, pR: 0,  kR: 0,  pT: 1.0,   kT: 1.0,   def: 1,   guard: 1,   meter: 1.05, cd1: 6, cd2: 8 },
  /* 4 KENJİ   */ { hp: 99,  spd: 1.03, jmp: 1.00, air: .85, pM: 1.1,  kM: 1.1,  pR: 0,  kR: 6,  pT: 1,    kT: 1,    def: 1,   guard: 1,   meter: 1,    cd1: 3.2, cd2: 7 },
  /* 5 GARBA   */ { hp: 108, spd: 1.0,  jmp: .95,  air: .85, pM: 1.28, kM: 1.0,  pR: 2,  kR: 0,  pT: 1,    kT: 1.08, def: 1,   guard: 1,   meter: 1,    cd1: 4.0, cd2: 9 },
  /* 6 LİN     */ { hp: 98,  spd: 1.04, jmp: 1.02, air: .9,  pM: 1.07, kM: 1.08, pR: 0,  kR: 0,  pT: 1,    kT: 1,    def: 1,   guard: 1,   meter: 1,    cd1: .6, cd2: 4.5 },
  /* 7 NİKO    */ { hp: 112, spd: 0.95,   jmp: .92,  air: .8,  pM: 1.06, kM: 1.0,  pR: 2,  kR: 0,  pT: 1.0, kT: 1.0, def: .96, guard: 2,   meter: 1,    cd1: 5.5, cd2: 6.5 },
  /* 8 BRUNO   */ { hp: 118, spd: 0.85,  jmp: .88,  air: .75, pM: 1.05, kM: 1.05, pR: 2,  kR: 0,  pT: 1.1,  kT: 1.12, def: 1,   guard: 1.2, meter: 1,    cd1: 4.5, cd2: 4.5 },
  /* 9 RÜSTEM  */ { hp: 106, spd: .92,  jmp: .95,  air: .8,  pM: 1.0,  kM: .96,  pR: 10, kR: 8,  pT: 1.28, kT: 1.22, def: 1,   guard: 1,   meter: 1,    cd1: 5.5, cd2: 6.5 }
];
const LIN_ST = [ // Lin duruşları: Turna, Kaplan, Ejder
  { pM: .85, kM: 1.05, kR: 14, kT: .85, pT: 1,    meter: 1 },
  { pM: 1.4, kM: 1.0,  kR: 0,  kT: 1,   pT: 1.12, meter: 1 },
  { pM: 1.0, kM: 1.0,  kR: 0,  kT: 1,   pT: 1,    meter: 1.35 }
];
function atk(p, name) {
  const c = C[p.ch], b = BASE[name], s = p.ch === LIN ? LIN_ST[p.stance] : null;
  const isP = name === 'punch';
  const tM = (isP ? c.pT : c.kT) * (s ? (isP ? s.pT : s.kT) : 1) * (p.rage > 0 ? .75 : 1);
  const dM = (isP ? c.pM : c.kM) * (s ? (isP ? s.pM : s.kM) : 1);
  const rA = (isP ? c.pR : c.kR) + (s && !isP ? s.kR : 0);
  if (name === 'akick') return Object.assign({}, b, { dmg: Math.round(b.dmg * c.kM) });
  return Object.assign({}, b, { dur: b.dur * tM, a0: b.a0 * tM, a1: b.a1 * tM, range: b.range + rA, dmg: Math.round(b.dmg * dM) });
}

// ---------- ULTİ VURUŞLARI ----------
const U_SMALL = { dmg: 3, kb: 20, stun: .5, ulti: 1, hs: .035 };
const U_FINAL = { dmg: 13, kb: 360, stun: .6, launch: -720, ulti: 1, big: 1 };

const rooms = new Map();
const CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() { let c; do { c = ''; for (let i = 0; i < 4; i++) c += CH[Math.floor(Math.random() * CH.length)]; } while (rooms.has(c)); return c; }
function send(ws, o) { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); }
function cleanName(n) { n = String(n || '').replace(/[<>]/g, '').trim().slice(0, 12); return n || 'Oyuncu'; }
function cleanCh(c) { c = Math.round(+c); return c >= 0 && c < NCH ? c : 0; }
function mkPlayer(ws, m, idx) { return { ws, name: cleanName(m.name), ch: cleanCh(m.ch), idx, in: { mx: 0, up: false, dn: false }, q: null, qT: 0 }; }
function resetP(p) {
  const c = C[p.ch];
  Object.assign(p, {
    x: p.idx ? 480 : 280, y: FLOOR, vx: 0, vy: 0, f: p.idx ? -1 : 1, st: 'idle', at: 0, hp: c.hp, maxhp: c.hp, lives: 3,
    meter: 0, cd1: 0, cd2: 0, inv: 0, stun: 0, bs: 0, hit: false, uh: 0, tp: false, ublk: false, q: null, qT: 0,
    combo: 0, guard: GUARD * c.guard, maxg: GUARD * c.guard, gT: 9, mv: '', armor: 0, stance: 0, chg: 0, hold1: false,
    holdT: 0, burn: 0, burnT: 0, burnBy: 0, jumps: 0, upPress: false, slowF: 1, hn: 0, nt: 0, gr: 0, blkAt: 0,
    nazar: 0, invis: 0, focus: 0, rage: 0, noShield: false, pullT: 0, pullX: 0
  });
  p.in = { mx: 0, up: false, dn: false };
}
function setSt(p, s) { p.st = s; p.at = 0; p.hit = false; p.armor = 0; p.hn = 0; p.nt = 0; }
const grounded = p => p.y >= FLOOR - 0.5 && p.vy >= 0;
const clampX = x => Math.max(LEFT, Math.min(RIGHT, x));

function startMatch(room) {
  room.players.forEach(resetP);
  room.phase = 'count'; room.cd = 3.6; room.winner = -1; room.endAt = 0; room.rematch = [false, false];
  room.ev = []; room.hs = 0; room.slow = 0; room.projs = []; room.zones = []; room.finish = null; room.time = 0;
}
function sendStart(room) {
  const names = room.players.map(p => p.name), chars = room.players.map(p => p.ch);
  room.players.forEach(p => send(p.ws, { t: 'start', you: p.idx, names, chars, sc: room.score }));
}

// =====================================================================
//  VURUŞ
// =====================================================================
function canBeHit(o) { return o.inv <= 0 && o.st !== 'down' && o.st !== 'ko' && !VICTIM.has(o.st) || o.st === 'dizzy'; }
function inFront(a, o, range, yr) {
  const dx = (o.x - a.x) * a.f;
  return dx > -12 && dx < range && Math.abs(o.y - a.y) < (yr || 66);
}
function tryHit(room, a, o, A) {
  if (inFront(a, o, A.range, A.yr) && canBeHit(o)) { a.hit = true; hit(room, a, o, A, false); }
}
function gainMeter(a, n) {
  const m = C[a.ch].meter * (a.ch === LIN ? LIN_ST[a.stance].meter : 1);
  a.meter = Math.min(ULTI_HITS, a.meter + n * m);
}
function hit(room, a, o, A, forceBlk) {
  // FINISH HIM aşamasında: sersemlemiş rakibe sıradan vuruş = düz K.O. (bitirici yerine)
  if (room.finish) return;                                       // FINISH HIM: sadece bitirici geçerli
  const front = (a.x - o.x) * o.f > -4;
  // Kenji: Kiai Karşılama
  if (o.st === 'sp1' && o.mv === 'parry' && o.at < .36 && !A.ulti && !A.grab) {
    setSt(o, 'counter'); o.f = a.x >= o.x ? 1 : -1; o.inv = .25;
    room.ev.push({ k: 'pa', i: o.idx, x: Math.round((a.x + o.x) / 2), y: Math.round(o.y - 50) });
    setSt(a, 'hurt'); a.stun = .5; a.vx = 0; a.q = null;
    room.hs = Math.max(room.hs, .12);
    hit(room, o, a, { dmg: 10 + Math.round(A.dmg * .5), kb: 300, stun: .55, big: 1, counter: 1 }, false);
    return;
  }
  // Niko: Falanks (önden gelen yakın saldırıyı iter)
  if (o.st === 'sp2' && o.mv === 'phalanx' && o.at < .5 && front && !A.ulti && !A.grab) {
    room.ev.push({ k: 'pb', i: o.idx, x: Math.round(o.x + o.f * 18), y: Math.round(o.y - 40) });
    if (!A.proj) { a.vx = -a.f * 340; a.x = clampX(a.x - a.f * 10); }
    room.hs = Math.max(room.hs, .06);
    return;
  }
  // Kartal: Nazar Boncuğu (ilk darbeyi saldırana geri yansıtır)
  if (o.nazar > 0 && !A.ulti && !A.grab && !A.refl) {
    o.nazar = 0; room.hs = Math.max(room.hs, .12);
    room.ev.push({ k: 'nz', i: o.idx, x: Math.round(o.x), y: Math.round(o.y - 50) });
    const f0 = o.f; o.f = a.x >= o.x ? 1 : -1;
    hit(room, o, a, { dmg: Math.round(A.dmg * .6) + 2, kb: 260, stun: .45, big: 1, refl: 1 }, false);
    o.f = f0; return;
  }
  o.invis = 0;
  let blk = A.ulti ? forceBlk : (o.st === 'block' && grounded(o) && !A.grab);
  // Kenji: Tam Zaman (tam zamanlı blok)
  if (blk && !A.ulti && o.ch === KENJI && o.at < .16) {
    o.guard = o.maxg; o.bs = .08;
    room.ev.push({ k: 'jb', i: o.idx, x: Math.round(o.x + o.f * 14), y: Math.round(o.y - 48) });
    gainMeter(o, .5);
    return;
  }
  let dmg;
  const def = C[o.ch].def * (o.noShield ? 1.05 : 1);
  if (blk) dmg = Math.ceil(A.dmg * def / 2);                     // blok = yarı hasar
  else {
    o.combo = (o.st === 'hurt' || o.st === 'launch') ? o.combo + 1 : 1;
    const sc = (A.ulti || o.combo <= 2) ? 1 : Math.max(.5, 1 - (o.combo - 2) * .1);   // kombo hasar azalması
    dmg = Math.max(1, Math.round(A.dmg * sc * def));
  }
  // Zırh: hareket durmaz, hasar yine alınır
  const armored = !blk && !A.ulti && !A.grab && ((o.armor > 0) || (o.ch === BRUNO && o.st === 'walk' && A.light));
  o.hp = Math.max(0, o.hp - dmg);
  if (!A.ulti) gainMeter(a, 1);
  if (!blk) gainMeter(o, .25);                                    // dayak yiyen de biraz ulti doldurur
  const big = !!(A.big || A.dmg >= 12);
  room.hs = Math.max(room.hs, A.hs || (big ? .1 : .06));          // vuruş donması
  room.ev.push({ k: 'h', x: Math.round(o.x - a.f * 6), y: Math.round(o.y - 52), d: dmg, b: blk ? 1 : 0, g: big ? 1 : 0, i: o.idx, c: blk ? 0 : o.combo, a: armored ? 1 : 0 });
  if (A.burn && !blk) { o.burn = A.burn; o.burnT = .5; o.burnBy = a.idx; }
  if (o.hp <= 0) { ko(room, a, o); return; }
  if (armored) { if (o.armor > 0) o.armor--; return; }
  if (blk) {
    o.vx = a.f * A.kb * (A.ulti ? .3 : .5);
    if (!A.ulti) {
      o.guard -= A.gbreak ? 999 : A.dmg * 2.5; o.gT = 0;
      if (o.guard <= 0) {                                        // blok kırıldı
        o.guard = o.maxg; setSt(o, 'hurt'); o.stun = .9; o.vx = a.f * 120; o.q = null;
        room.ev.push({ k: 'gb', i: o.idx, x: Math.round(o.x), y: Math.round(o.y - 50) });
        return;
      }
    }
    o.bs = A.ulti ? .25 : .18;
    return;
  }
  o.q = null; o.hold1 = false;
  if (A.ulti) {
    if (A.launch) { setSt(o, 'launch'); o.vy = A.launch; o.vx = a.f * A.kb; }
    else { o.st = 'hurt'; o.stun = Math.max(o.stun, A.stun); }
    return;
  }
  // Sonsuz kombo koruması: kombo uzadıkça sersemleme kısalır, 6. vuruşta rakip yere düşer
  const decay = Math.max(.45, 1 - Math.max(0, o.combo - 2) * .12);
  if (o.combo >= 6 && o.st !== 'launch') { setSt(o, 'launch'); o.vy = -400; o.vx = a.f * Math.max(220, A.kb); room.ev.push({ k: 'cb', i: o.idx }); return; }
  if (A.stunOnly) { setSt(o, 'hurt'); o.stun = A.stun * decay; o.vx = a.f * A.kb; return; }
  if (o.st === 'launch' && !A.launch) { o.vx = a.f * A.kb * .4; }
  else if (A.launch || !grounded(o)) { setSt(o, 'launch'); o.vy = A.launch || Math.min(o.vy, -220); o.vx = a.f * A.kb * (A.launch ? 1 : .6); }
  else { setSt(o, 'hurt'); o.stun = A.stun * decay; o.vx = a.f * A.kb; }
}
function ko(room, a, o) {
  o.lives--; o.q = null; o.combo = 0; o.burn = 0; o.hold1 = false;
  room.projs = room.projs.filter(w => !w.eng);
  if (o.lives <= 0 && room.winner < 0) {                         // son can: FINISH HIM!
    room.winner = a.idx; room.finish = { w: a.idx, t: FIN_T, done: false };
    room.projs = []; room.zones = [];
    setSt(o, 'dizzy'); o.vx = 0; if (o.vy < 0) o.vy = 0; o.inv = 0; o.stun = 0; o.bs = 0;
    a.q = null; room.slow = .6;
    // saldıran özel/ulti hareketin ortasındaysa serbest kalsın
    if (!CTRL.has(a.st) && a.st !== 'fatal') { setSt(a, grounded(a) ? 'idle' : 'jump'); a.inv = 0; }
    room.ev.push({ k: 'fh', i: o.idx });
    return;
  }
  setSt(o, 'ko'); o.vy = -380; o.vx = a.f * 260; o.inv = 99;
  room.slow = .9;                                                // KO yavaş çekim
  room.ev.push({ k: 'ko', i: o.idx, l: o.lives });
}
function plainFinish(room, a, o) {
  room.finish.done = true; room.finish.fat = false;
  setSt(o, 'ko'); o.vy = -420; o.vx = a.f * 300; o.inv = 99;
  room.slow = .9; room.hs = .12;
  room.ev.push({ k: 'ko', i: o.idx, l: 0 });
  room.endAt = Date.now() + 2600;
}

// =====================================================================
//  ÖZEL HAREKETLER  (sp1 / sp2)
// =====================================================================
// Her hareket: dur (süre), start(room,p,o,g), tick(room,p,o,dt,g). Çoklu vuruş için p.hn / p.nt.
function multi(room, p, o, times, A, rangeOverride) {
  while (p.hn < times.length && p.at >= times[p.hn]) {
    p.hn++;
    const last = p.hn === times.length;
    const AA = typeof A === 'function' ? A(last) : A;
    if (inFront(p, o, rangeOverride || AA.range, AA.yr) && canBeHit(o)) hit(room, p, o, AA, false);
  }
}
const MOVES = {
  // --- KARTAL ---
  dash: { dur: .34, start(room, p) { room.ev.push({ k: 'da', i: p.idx }); },
    tick(room, p, o, dt) {
      if (p.at < .24) p.vx = p.hit ? p.f * 80 : p.f * DASH_V; else p.vx *= Math.max(0, 1 - dt * 12);
      if (!p.hit && p.at >= .03 && p.at <= .26) tryHit(room, p, o, { range: 52, dmg: 13, kb: 340, stun: .42 });
    } },
  upper: { dur: .46, start(room, p, o, g) { if (g) p.vx = 0; room.ev.push({ k: 'up', i: p.idx }); },
    tick(room, p, o, dt, g) {
      if (g) p.vx *= Math.max(0, 1 - dt * 12);
      if (!p.hit && p.at >= .10 && p.at <= .22) tryHit(room, p, o, { range: 50, dmg: 14, kb: 140, stun: .45, launch: -760 });
    } },
  // --- PARS ---
  steam: { dur: .38, start(room, p, o, g) {
      if (g) p.vx = 0;
      room.zones = room.zones.filter(z => !(z.k === 'steam' && z.own === p.idx));
      room.zones.push({ k: 'steam', x: clampX(p.x + p.f * 60), t: 3.2, own: p.idx });
      room.ev.push({ k: 'st', i: p.idx });
    } },
  ball: { dur: .42, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p) {
      if (!p.tp && p.at >= .14) { p.tp = true; spawnProj(room, p, 'ball', { x: p.x + p.f * 26, y: FLOOR - 44, vx: p.f * 460, dmg: 9, kb: 190, stun: .35, w: 14, h: 14 }); }
    } },
  // --- ŞERO ---
  dive: { dur: 1.1, start(room, p, o, g) {
      p.gr = g ? 0 : 1;
      if (g) { p.vy = -560; p.vx = p.f * 260; }
      room.ev.push({ k: 'dv', i: p.idx });
    },
    tick(room, p, o, dt, g) {
      if (p.gr === 0 && p.at >= .22) { p.gr = 1; p.at = .22; }
      if (p.gr === 1) { p.gr = 2; p.vy = 760; p.vx = p.f * 470; }
      if (p.gr === 2) {
        if ((p.x <= LEFT + 1 && p.f < 0) || (p.x >= RIGHT - 1 && p.f > 0)) { p.f = -p.f; p.vx = p.f * 470; p.vy = Math.min(p.vy, 300); room.ev.push({ k: 'bo', i: p.idx }); }
        if (!p.hit) {
          const dx = (o.x - p.x) * p.f, dy = o.y - p.y;
          if (dx > -14 && dx < 50 && dy > -10 && dy < 95 && canBeHit(o)) { p.hit = true; hit(room, p, o, { dmg: 9, kb: 230, stun: .38 }, false); p.vy = -340; p.vx = -p.f * 140; }
        }
        if (g) { setSt(p, 'idle'); p.bs = .16; }
      }
    } },
  spin: { dur: .72, start(room, p, o, g) { room.ev.push({ k: 'sw', i: p.idx }); },
    tick(room, p, o, dt) {
      p.vx = p.f * 210 * (p.at < .6 ? 1 : 0);
      multi(room, p, o, [.12, .26, .40, .56], last => last ? { range: 54, dmg: 5, kb: 260, stun: .4 } : { range: 54, dmg: 3, kb: 40, stun: .3, hs: .03 });
    } },
  // --- SAKR ---
  falcon: { dur: .32, start(room, p, o) {
      const up = p.in.up || o.y < FLOOR - 60;
      spawnProj(room, p, 'falcon', { x: p.x + p.f * 20, y: FLOOR - (up ? 70 : 50), vx: p.f * 540, vy: up ? -260 : 0, dmg: 7, kb: 130, stun: .32, w: 16, h: 12 });
      room.ev.push({ k: 'fc', i: p.idx });
    } },
  sand: { dur: .45, start(room, p, o, g) { if (g) p.vx = 0; room.ev.push({ k: 'sd', i: p.idx, x: Math.round(p.x + p.f * 40) }); },
    tick(room, p, o) {
      if (!p.hit && p.at >= .1 && p.at <= .2) tryHit(room, p, o, { range: 78, dmg: 3, kb: 40, stun: .75, stunOnly: 1, yr: 70 });
    } },
  // --- KENJİ ---
  parry: { dur: .6, start(room, p, o, g) { if (g) p.vx = 0; room.ev.push({ k: 'ki', i: p.idx }); } },
  backkick: { dur: .5, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p, o) { if (!p.hit && p.at >= .16 && p.at <= .27) tryHit(room, p, o, { range: 78, dmg: 13, kb: 400, stun: .42 }); } },
  // --- GARBA ---
  charge: { dur: 9, start(room, p) { p.chg = 0; p.armor = 1; },
    tick(room, p, o, dt, g) {
      p.chg = Math.min(1.2, p.chg + dt);
      p.vx = g ? p.in.mx * SPEED * .45 : p.vx;
      const holding = p.bot ? p.at < p.holdT : p.hold1;
      if (!holding || p.chg >= 1.2) {
        const k = p.chg / 1.2; setSt(p, 'sp1'); p.mv = 'spear'; p.gr = k; p.cd1 = C[p.ch].cd1;
        room.ev.push({ k: 'sp', i: p.idx, c: k >= .95 ? 1 : 0 });
      }
    } },
  spear: { dur: .4, start() {},
    tick(room, p, o, dt) {
      const k = p.gr;
      p.vx = p.at < .14 ? p.f * (180 + 260 * k) : p.vx * Math.max(0, 1 - dt * 12);
      if (!p.hit && p.at >= .08 && p.at <= .2) tryHit(room, p, o, { range: 60 + 10 * k, dmg: Math.round(9 + 13 * k), kb: 220 + 320 * k, stun: .4 + .2 * k, gbreak: k >= .95, big: k >= .95 });
    } },
  step: { dur: .5, start(room, p) { p.inv = Math.max(p.inv, .26); room.ev.push({ k: 'ss', i: p.idx }); },
    tick(room, p, o, dt) {
      if (p.at < .22) p.vx = -p.f * 280;
      else { if (p.at < .26) { p.f = o.x >= p.x ? 1 : -1; } p.vx = p.at < .36 ? p.f * 300 : p.vx * Math.max(0, 1 - dt * 12); }
      if (!p.hit && p.at >= .26 && p.at <= .38) tryHit(room, p, o, { range: 58, dmg: 12, kb: 260, stun: .4 });
    } },
  // --- LİN ---
  stance: { dur: .26, start(room, p) { p.stance = (p.stance + 1) % 3; room.ev.push({ k: 'sc', i: p.idx, s: p.stance }); },
    tick(room, p, o) { if (!p.hit && p.at >= .05 && p.at <= .15) tryHit(room, p, o, { range: 46, dmg: 4, kb: 120, stun: .25 }); } },
  crane: { dur: .55, start(room, p, o, g) { if (g) { p.vy = -520; p.vx = p.f * 80; } room.ev.push({ k: 'up', i: p.idx }); },
    tick(room, p, o) { if (!p.hit && p.at >= .06 && p.at <= .24) tryHit(room, p, o, { range: 54, dmg: 11, kb: 140, stun: .4, launch: -700, yr: 90 }); } },
  tiger: { dur: .46, start(room, p, o, g) { if (g) p.vx = p.f * 160; room.ev.push({ k: 'sw', i: p.idx }); },
    tick(room, p, o, dt) { p.vx *= Math.max(0, 1 - dt * 8); if (!p.hit && p.at >= .12 && p.at <= .24) tryHit(room, p, o, { range: 58, dmg: 12, kb: 280, stun: .45, gbreak: 1 }); } },
  dragon: { dur: .52, start(room, p, o, g) { p.vy = g ? -260 : Math.min(p.vy, -100); room.ev.push({ k: 'da', i: p.idx }); },
    tick(room, p, o, dt) {
      p.vx = p.at < .32 ? p.f * 560 : p.vx * Math.max(0, 1 - dt * 10);
      if (!p.hit && p.at >= .06 && p.at <= .34) tryHit(room, p, o, { range: 52, dmg: 13, kb: 330, stun: .45, yr: 80 });
    } },
  // --- NİKO ---
  bash: { dur: .48, start(room, p) { p.armor = 1; room.ev.push({ k: 'da', i: p.idx }); },
    tick(room, p, o, dt) {
      p.vx = p.at >= .08 && p.at < .3 ? p.f * 430 : p.vx * Math.max(0, 1 - dt * 12);
      if (!p.hit && p.at >= .1 && p.at <= .32) tryHit(room, p, o, { range: 52, dmg: 9, kb: 300, stun: .42, gbreak: 1 });
    } },
  phalanx: { dur: .7, start(room, p, o, g) { if (g) p.vx = 0; room.ev.push({ k: 'ph', i: p.idx }); } },
  // --- BRUNO ---
  suplex: { dur: .55, start(room, p, o, g) { if (g) p.vx = 0; p.gr = 0; },
    tick(room, p, o, dt) {
      if (p.gr === 0 && p.at >= .08 && p.at <= .18) {
        const dx = (o.x - p.x) * p.f;
        if (dx > -8 && dx < 50 && grounded(o) && Math.abs(o.y - p.y) < 20 && canBeHit(o) && o.st !== 'dizzy') {
          if (o.q === 'punch' && o.qT > .15) {                     // tutmadan kurtulma (tam zamanında yumruk)
            o.q = null; p.gr = -1; p.vx = -p.f * 260; o.vx = p.f * 260; setSt(o, 'idle'); o.bs = .2;
            room.ev.push({ k: 'th', x: Math.round((o.x + p.x) / 2), y: Math.round(o.y - 45) });
          } else {
            p.gr = 1; p.at = 0; p.inv = .9; o.q = null; o.hold1 = false;
            setSt(o, 'grabbed'); o.vx = 0; o.vy = 0;
            room.ev.push({ k: 'gr2', i: p.idx });
          }
        }
      }
      if (p.gr === 1) {
        p.vx = 0;
        const T = p.at;
        if (T < .45) { o.x = clampX(p.x + p.f * (24 - T * 40)); o.y = FLOOR - Math.min(1, T / .3) * 46; }
        if (T >= .45 && !p.hit) {
          p.hit = true; o.x = clampX(p.x - p.f * 30); o.y = FLOOR; setSt(o, 'hurt');
          hit(room, p, o, { dmg: 15, kb: 60, stun: .5, grab: 1, big: 1 }, false);
          if (o.hp > 0 && !room.finish) { setSt(o, 'down'); o.inv = Math.max(o.inv, .2); }
          room.ev.push({ k: 'sl', x: Math.round(o.x), y: FLOOR });
        }
        if (T >= .75) { p.gr = 2; setSt(p, 'idle'); p.f = o.x >= p.x ? 1 : -1; }
      }
    } },
  shoulder: { dur: .5, start(room, p) { p.armor = 1; room.ev.push({ k: 'da', i: p.idx }); },
    tick(room, p, o, dt) {
      p.vx = p.at < .32 ? p.f * 520 : p.vx * Math.max(0, 1 - dt * 12);
      if (!p.hit && p.at >= .06 && p.at <= .32) tryHit(room, p, o, { range: 52, dmg: 12, kb: 320, stun: .45 });
    } },
  // --- RÜSTEM ---
  mil: { dur: .62, start(room, p, o, g) { if (g) p.vx = 0; room.ev.push({ k: 'sw', i: p.idx }); },
    tick(room, p, o) { multi(room, p, o, [.16, .36], last => last ? { range: 88, dmg: 8, kb: 270, stun: .42 } : { range: 88, dmg: 6, kb: 120, stun: .35 }); } },
  charkh: { dur: .92, start(room, p, o, g) { if (g) p.vx = 0; room.ev.push({ k: 'ck', i: p.idx }); },
    tick(room, p, o) {
      if (p.hn < 5 && p.at >= .1 + p.hn * .17) {
        p.hn++;
        const dx = Math.abs(o.x - p.x);
        if (dx < 66 && Math.abs(o.y - p.y) < 70 && canBeHit(o)) { const f0 = p.f; p.f = o.x >= p.x ? 1 : -1; hit(room, p, o, p.hn === 5 ? { dmg: 5, kb: 280, stun: .4 } : { dmg: 3, kb: 60, stun: .3, hs: .03 }, false); p.f = f0; }
      }
    } },
  // ================= ÖZGÜN YETENEKLER =================
  // KARTAL — Kartal Süzülüşü: yükselir, havada süzülür, ikinci basışta pike dalış
  glide: { dur: 2.4, start(room, p, o, g) { p.gr = 0; p.vy = g ? -820 : Math.min(p.vy, -420); p.vx = p.f * 120; room.ev.push({ k: 'gl', i: p.idx }); },
    tick(room, p, o, dt, g) {
      if (p.gr === 0 && p.vy >= -40) p.gr = 1;
      if (p.gr === 1) {
        p.vy = 70; p.vx = p.in.mx * 210;
        if (p.q && p.at > .25) { p.q = null; p.gr = 2; p.f = o.x >= p.x ? 1 : -1; p.vy = 980; p.vx = p.f * 520; room.ev.push({ k: 'dv', i: p.idx }); }
        else if (p.at > 1.7) { setSt(p, 'jump'); return; }
      }
      if (p.gr === 2) {
        if (!p.hit) { const dx = (o.x - p.x) * p.f, dy = o.y - p.y; if (dx > -16 && dx < 56 && dy > -14 && dy < 100 && canBeHit(o)) { p.hit = true; hit(room, p, o, { dmg: 11, kb: 280, stun: .45, launch: -380, big: 1 }, false); p.vy = -320; p.vx = -p.f * 140; } }
        if (g) { setSt(p, 'idle'); p.bs = .18; room.ev.push({ k: 'sl', x: Math.round(p.x), y: FLOOR }); return; }
      }
      if (p.gr < 2 && g && p.at > .2) setSt(p, 'idle');
    } },
  // KARTAL — Nazar Boncuğu
  nazar: { dur: .32, start(room, p) { p.nazar = 3; room.ev.push({ k: 'nzs', i: p.idx }); } },
  // PARS — Kaynak: rakibin altından gecikmeli fışkıran sıcak su
  spring: { dur: .45, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p, o) { if (!p.tp && p.at >= .15) { p.tp = true; room.zones.push({ k: 'spring', x: clampX(o.x), t: .6, own: p.idx }); room.ev.push({ k: 'sb', x: Math.round(o.x) }); } } },
  // ŞERO — Sapan: kavis çizip seken taş
  sling: { dur: .4, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p) { if (!p.tp && p.at >= .16) { p.tp = true; spawnProj(room, p, 'stone', { x: p.x + p.f * 18, y: FLOOR - 58, vx: p.f * 360, vy: -430, grav: 1300, bounce: 1, dmg: 7, kb: 150, stun: .32, w: 8, h: 8 }); room.ev.push({ k: 'ssl', i: p.idx }); } } },
  // ŞERO — Halay Çekişi: mendille rakibi yanına çeker
  halay: { dur: .6, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p, o) {
      if (!p.tp && p.at >= .16) {
        p.tp = true;
        const dx = (o.x - p.x) * p.f, ok = dx > 20 && dx < 270 && Math.abs(o.y - p.y) < 90 && canBeHit(o);
        room.ev.push({ k: 'hl', i: p.idx, x0: Math.round(p.x), x1: Math.round(ok ? o.x : clampX(p.x + p.f * 270)), ok: ok ? 1 : 0 });
        if (ok) {
          hit(room, p, o, { dmg: 3, kb: 0, stun: .7, grab: 1, stunOnly: 1 }, false);
          if (o.hp > 0 && !room.finish) { o.pullT = .3; o.pullX = clampX(p.x + p.f * 40); }
        }
      }
    } },
  // SAKR — Güdümlü şahin (rakibi kovalar, 3 kez vurur)
  hawk: { dur: .3, start(room, p) { spawnProj(room, p, 'hawk', { x: p.x + p.f * 14, y: FLOOR - 80, vx: p.f * 300, vy: -100, life: 2.2, dmg: 3, kb: 60, stun: .28, w: 14, h: 12, hits: 0, hcd: 0 }); room.ev.push({ k: 'fc', i: p.idx }); } },
  // SAKR — Serap: görünmez olur, yerinde sahte bir kopya kalır
  mirage: { dur: .25, start(room, p) {
      room.zones = room.zones.filter(z => !(z.k === 'mirage' && z.own === p.idx));
      room.zones.push({ k: 'mirage', x: p.x, t: 1.8, own: p.idx, f: p.f }); p.invis = 1.8;
      room.ev.push({ k: 'mr', i: p.idx, x: Math.round(p.x) });
    } },
  // KENJİ — Zen Odak: meditasyon, sonraki vuruş 2.2 kat ve blok kırar
  focus: { dur: .75, start(room, p, o, g) { if (g) p.vx = 0; room.ev.push({ k: 'zf', i: p.idx }); },
    tick(room, p) { if (p.at >= .72 && !p.tp) { p.tp = true; p.focus = 3.5; room.ev.push({ k: 'fo', i: p.idx }); } } },
  // GARBA — Savaş Davulu: öfke (daha hızlı, zırhlı yumruklar)
  drum: { dur: .6, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p) { if (!p.tp && p.at >= .3) { p.tp = true; p.rage = 4.5; room.ev.push({ k: 'dr', i: p.idx }); } } },
  // LİN (Ejder duruşu) — Havai fişek dizisi
  firecracker: { dur: .42, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p) { if (!p.tp && p.at >= .14) { p.tp = true; for (let i = 0; i < 5; i++) room.zones.push({ k: 'fire', x: clampX(p.x + p.f * (46 + i * 30)), t: .3 + i * .13, own: p.idx }); room.ev.push({ k: 'fk0', i: p.idx }); } } },
  // NİKO — Kalkan Fırlatma (bumerang)
  throwShield: { dur: .38, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p) { if (!p.tp && p.at >= .12) { p.tp = true; p.noShield = true; spawnProj(room, p, 'shield', { x: p.x + p.f * 20, y: FLOOR - 46, vx: p.f * 560, life: 3, dmg: 9, kb: 200, stun: .35, w: 12, h: 16, t0: 0, back: false, h1: false, h2: false }); room.ev.push({ k: 'ts', i: p.idx }); } } },
  // BRUNO — Kara Orman Kütüğü (yerde yuvarlanır)
  log: { dur: .5, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p) { if (!p.tp && p.at >= .2) { p.tp = true; spawnProj(room, p, 'log', { x: p.x + p.f * 30, y: FLOOR - 12, vx: p.f * 270, life: 2.6, dmg: 12, kb: 260, stun: .4, launch: -320, w: 20, h: 12 }); room.ev.push({ k: 'lg', i: p.idx }); } } },
  // RÜSTEM — Mil Depremi (iki yöne yer dalgası)
  quake: { dur: .62, start(room, p, o, g) { if (g) p.vx = 0; },
    tick(room, p) { if (!p.tp && p.at >= .3) { p.tp = true; for (const sd of [1, -1]) spawnProj(room, p, 'quake', { x: p.x + sd * 24, y: FLOOR - 10, vx: sd * 400, life: .85, dmg: 8, kb: 160, stun: .4, launch: -380, w: 14, h: 10 }); room.ev.push({ k: 'qk', i: p.idx, x: Math.round(p.x) }); } } }
};
const KIT = [ // her karakterin Özel 1 / Özel 2 hareketi
  ['glide', 'nazar'], ['steam', 'spring'], ['sling', 'halay'], ['hawk', 'mirage'], ['parry', 'focus'],
  ['charge', 'drum'], ['stance', null], ['throwShield', 'phalanx'], ['suplex', 'log'], ['quake', 'charkh']
];
const LIN_SP2 = ['crane', 'tiger', 'firecracker'];
const LOW = new Set(['wave', 'log', 'quake']);   // yerde giden: zıplayarak kaçılır

// =====================================================================
//  MERMİLER ve ALANLAR
// =====================================================================
function spawnProj(room, p, k, o) {
  room.projs.push(Object.assign({ k, own: p.idx, f: p.f, vy: 0, life: 3, eng: false, id: (room.pid = (room.pid || 0) + 1) }, o));
}
// Ulti mermileri (rakibi yakalayıp çoklu vurur): Pars dalga, Sakr kum hortumu, Lin ejder
const ENG = {
  wave:    { small: { dmg: 6, kb: 10, stun: .4, ulti: 1, hs: .03 }, final: { dmg: 15, kb: 320, stun: .6, launch: -650, ulti: 1, big: 1 }, n: 6, int: .09, low: 1 },
  tornado: { small: { dmg: 4, kb: 0, stun: .5, ulti: 1, hs: .03 },  final: { dmg: 16, kb: 300, stun: .6, launch: -760, ulti: 1, big: 1 }, n: 7, int: .11, lift: 70 },
  dragon:  { small: { dmg: 5, kb: 10, stun: .4, ulti: 1, hs: .03 }, final: { dmg: 15, kb: 340, stun: .6, launch: -700, ulti: 1, big: 1 }, n: 6, int: .08 }
};
function projHits(w, o) {
  if (w.k === 'wave') return Math.abs(o.x - w.x) < 26 && o.y > FLOOR - 48;
  if (LOW.has(w.k)) return Math.abs(o.x - w.x) < (w.w || 16) + 10 && o.y > FLOOR - 44;
  const oy = o.y - 34; // gövde merkezi
  return Math.abs(o.x - w.x) < (w.w || 16) + 12 && Math.abs(oy - w.y) < (w.h || 14) + 34;
}
const bigP = w => !!ENG[w.k] || w.k === 'simurg';   // ulti mermileri küçük mermilerle çarpışmaz
function stepProjs(room, dt) {
  const L = room.projs;
  for (const w of L) {
    if (w.dead) continue;
    const a = room.players[w.own], o = room.players[1 - w.own];
    if (w.eng) { stepEngaged(room, w, a, o, dt); continue; }
    if (w.k === 'hawk') {                                        // güdümlü şahin
      const an = Math.atan2(o.y - 46 - w.y, o.x - w.x), k = Math.min(1, dt * 3.2);
      w.vx += (Math.cos(an) * 420 - w.vx) * k; w.vy += (Math.sin(an) * 420 - w.vy) * k; w.hcd -= dt;
    }
    if (w.k === 'shield') {                                      // bumerang kalkan
      w.t0 += dt;
      if (!w.back && (w.t0 > .42 || w.x < LEFT - 30 || w.x > RIGHT + 30)) w.back = true;
      if (w.back) { const an = Math.atan2(a.y - 46 - w.y, a.x - w.x); w.vx = Math.cos(an) * 620; w.vy = Math.sin(an) * 620;
        if (Math.abs(a.x - w.x) < 22 && Math.abs(a.y - 46 - w.y) < 40) { w.dead = true; room.ev.push({ k: 'sc2', i: a.idx }); continue; } }
    }
    if (w.grav) {
      w.vy += w.grav * dt;
      if (w.y >= FLOOR - 6) { if (w.bounce) { w.bounce = 0; w.y = FLOOR - 6; w.vy = -Math.abs(w.vy) * .45; room.ev.push({ k: 'bn', x: Math.round(w.x) }); } else { w.dead = true; room.ev.push({ k: 'bn', x: Math.round(w.x) }); continue; } }
    }
    w.x += w.vx * dt; w.y += w.vy * dt; w.life -= dt;
    if (w.k === 'falcon' && w.vy) { if (w.y < FLOOR - 170) w.vy = 0; }
    if (w.k !== 'shield' && (w.x < LEFT - 60 || w.x > RIGHT + 60) || w.life <= 0) { w.dead = true; continue; }
    // mermi-mermi çarpışması
    for (const v of L) {
      if (v === w || v.dead || v.own === w.own || bigP(w) || bigP(v)) continue;
      if (Math.abs(v.x - w.x) < 24 && Math.abs(v.y - w.y) < 30) {
        if (w.k === 'log' && v.k !== 'log') v.dead = true; else if (v.k === 'log' && w.k !== 'log') w.dead = true; else v.dead = w.dead = true;
        room.ev.push({ k: 'pc', x: Math.round(w.x), y: Math.round(w.y) });
      }
    }
    if (w.dead || room.finish) { if (room.finish) w.dead = true; continue; }
    if (!projHits(w, o)) continue;
    // savunmalar
    if (o.st === 'sp1' && o.mv === 'parry' && o.at < .36) { w.dead = true; room.ev.push({ k: 'pa', i: o.idx, x: Math.round(w.x), y: Math.round(w.y) }); continue; }
    const shield = o.st === 'sp2' && o.mv === 'phalanx' && o.at < .65 && (w.x - o.x) * o.f > -6;
    if (shield && w.k === 'simurg') {                            // Simurg kalkana çarpar: bloklanmış sayılır
      w.dead = true; const f1 = a.f; a.f = w.vx >= 0 ? 1 : -1;
      hit(room, a, o, { dmg: w.dmg, kb: w.kb, stun: w.stun, ulti: 1, proj: 1, hs: w.hs }, true); a.f = f1; continue;
    }
    if (shield) {
      if (w.k === 'ball' || w.k === 'stone' || w.k === 'falcon') { w.own = o.idx; w.vx = -w.vx; w.f = -w.f; w.vy = w.grav ? -300 : 0; w.life = 2; }
      else if (w.k === 'shield') w.back = true;
      else w.dead = true;
      room.ev.push({ k: 'rf', i: o.idx, x: Math.round(w.x), y: Math.round(w.y) }); continue;
    }
    if (o.st === 'sp2' && o.mv === 'charkh' && !ENG[w.k] && w.k !== 'simurg') { w.dead = true; room.ev.push({ k: 'pc', x: Math.round(w.x), y: Math.round(w.y) }); continue; }
    if (!canBeHit(o)) continue;
    if (w.k === 'hawk') {                                        // şahin dağılmadan 3 kez vurur
      if (w.hcd > 0) continue;
      w.hits++; w.hcd = .45; if (w.hits >= 3) w.dead = true;
      const f1 = a.f; a.f = w.vx >= 0 ? 1 : -1; hit(room, a, o, { dmg: w.dmg, kb: w.kb, stun: w.stun, proj: 1 }, false); a.f = f1;
      continue;
    }
    if (w.k === 'shield') {
      if (w.back ? w.h2 : w.h1) continue;
      if (w.back) w.h2 = true; else { w.h1 = true; w.back = true; }
      const f1 = a.f; a.f = w.vx >= 0 ? 1 : -1; hit(room, a, o, { dmg: w.dmg, kb: w.kb, stun: w.stun, proj: 1 }, false); a.f = f1;
      continue;
    }
    if (ENG[w.k]) {
      w.eng = true; w.blk = o.st === 'block' && grounded(o); w.ht = 0; w.hits = 0; o.combo = 0; o.q = null; o.hold1 = false;
      room.ev.push({ k: 'we', i: o.idx, t: w.k });
      continue;
    }
    w.dead = true;
    const f0 = a.f; a.f = w.vx >= 0 ? 1 : -1;
    hit(room, a, o, { dmg: w.dmg, kb: w.kb, stun: w.stun, launch: w.launch, burn: w.burn, big: w.big, proj: 1, ulti: w.ulti, hs: w.hs }, w.ulti ? (o.st === 'block' && grounded(o)) : false);
    a.f = f0;
  }
  room.projs = L.filter(w => !w.dead);
  for (const p of room.players) if (p.ch === NIKO) p.noShield = room.projs.some(v => v.k === 'shield' && v.own === p.idx);
}
function stepEngaged(room, w, a, o, dt) {
  const E = ENG[w.k];
  if (o.st === 'ko' || room.finish || o.hp <= 0) { w.dead = true; return; }
  w.x = o.x; w.y = FLOOR - 40;
  if (w.blk) { o.st = 'block'; o.bs = Math.max(o.bs, .3); o.vx = 0; }
  else if (o.st !== 'launch') { o.st = 'hurt'; o.stun = Math.max(o.stun, .4); o.vx = 0; if (E.lift) { o.y = Math.max(FLOOR - E.lift, o.y - 220 * dt); o.vy = 0; } }
  w.ht -= dt;
  if (w.ht <= 0) {
    w.hits++; w.ht = E.int;
    const f0 = a.f; a.f = w.f;
    if (w.hits < E.n) hit(room, a, o, E.small, w.blk);
    else { hit(room, a, o, E.final, w.blk); w.dead = true; }
    a.f = f0;
  }
}
function zoneHit(room, z, A, rad, yr) {
  const a = room.players[z.own], o = room.players[1 - z.own];
  if (room.finish || Math.abs(o.x - z.x) >= rad || o.y <= FLOOR - yr || !canBeHit(o)) return;
  const f0 = a.f; a.f = o.x >= z.x ? 1 : -1; hit(room, a, o, A, false); a.f = f0;
}
function stepZones(room, dt) {
  for (const z of room.zones) {
    z.t -= dt;
    if (z.k === 'spring' && z.t <= 0 && !z.done) { z.done = true; room.ev.push({ k: 'sg', x: Math.round(z.x) }); zoneHit(room, z, { dmg: 13, kb: 40, stun: .5, launch: -780, grab: 1, big: 1 }, 38, 80); }
    if (z.k === 'fire' && z.t <= 0 && !z.done) { z.done = true; room.ev.push({ k: 'fk', x: Math.round(z.x) }); zoneHit(room, z, { dmg: 4, kb: 110, stun: .3 }, 24, 70); }
    if (z.k === 'bolt' && z.t <= 0 && !z.done) {
      z.done = true;
      const a = room.players[z.own], o = room.players[1 - z.own];
      room.ev.push({ k: 'bs', x: Math.round(z.x), n: z.n });
      if (!room.finish && Math.abs(o.x - z.x) < 38 && canBeHit(o)) {
        hit(room, a, o, z.n === 2 ? { dmg: 14, kb: 260, stun: .6, launch: -700, ulti: 1, big: 1 } : { dmg: 8, kb: 30, stun: .6, ulti: 1 }, false);
      }
    }
  }
  room.zones = room.zones.filter(z => z.t > ((z.k === 'bolt' || z.k === 'spring' || z.k === 'fire') ? -.3 : 0));
}

// =====================================================================
//  ULTİLER
// =====================================================================
// 'lock' tipi: rakibe kilitlenip seri vuruş (Kartal, Şero, Garba, Bruno)
const LOCK = {
  [KARTAL]: { tp: .4, times: [.5, .62, .74, .86, .98, 1.1, 1.22], finalT: 1.45, dur: 1.9, gap: 46 },
  [SERO]:   { tp: .3, times: [.5, .66, .82, .98, 1.14, 1.3], finalT: 1.55, dur: 1.95, gap: 40 },
  [GARBA]:  { tp: .35, times: [.5, .7, .88, 1.02, 1.14, 1.24, 1.32, 1.4], finalT: 1.62, dur: 2.0, gap: 44 },
  [BRUNO]:  { tp: .35, times: [.6, .8, 1.0, 1.2, 1.4], finalT: 1.65, dur: 2.05, gap: 40, spin: 1 }
};
function ultiStart(room, p, o) {
  if (p.meter < ULTI_HITS) return;
  const L = LOCK[p.ch];
  if (L) {
    if (o.st === 'ko' || o.st === 'down' || o.inv > 0 || VICTIM.has(o.st)) return;
    p.meter = 0; setSt(p, 'ulti'); p.vx = 0; p.uh = 0; p.tp = false; p.ublk = o.st === 'block' && grounded(o); p.inv = L.dur + .2;
    o.q = null; o.combo = 0; o.hold1 = false; if (o.st !== 'launch') setSt(o, p.ublk ? 'block' : 'hurt'); o.stun = 1; o.vx = 0;
  } else if (p.ch === PARS || p.ch === SAKR || p.ch === LIN) {
    if (room.projs.some(w => w.own === p.idx && ENG[w.k])) return;
    p.meter = 0; setSt(p, 'ulti'); p.vx = 0; p.tp = false; p.inv = 1.0;
  } else if (p.ch === KENJI) {
    p.meter = 0; setSt(p, 'ulti'); p.vx = 0; p.tp = false; p.inv = .7;
  } else if (p.ch === NIKO) {
    p.meter = 0; setSt(p, 'ulti'); p.vx = 0; p.uh = 0; p.inv = .6;
  } else if (p.ch === RUSTEM) {
    p.meter = 0; setSt(p, 'ulti'); p.vx = 0; p.tp = false; p.inv = .9;
  }
  room.ev.push({ k: 'ul', i: p.idx });
}
function ultiTick(room, p, o, dt) {
  const T = p.at; p.vx = 0;
  const L = LOCK[p.ch];
  if (L) {
    if (o.st === 'ko' || room.finish) { setSt(p, 'idle'); p.inv = .3; return; }
    if (T < L.finalT && o.st !== 'launch') {
      if (p.ublk) { o.st = 'block'; o.bs = Math.max(o.bs, .3); } else { o.st = 'hurt'; o.stun = Math.max(o.stun, .4); }
      o.vx = 0;
    }
    if (T >= L.tp && !p.tp) {          // rakibin dibine ışınlan / koş
      p.tp = true;
      const side = p.x <= o.x ? 1 : -1;
      let nx = o.x - side * L.gap;
      if (nx < LEFT || nx > RIGHT) nx = o.x + side * L.gap;
      p.x = clampX(nx); p.f = o.x >= p.x ? 1 : -1;
      room.ev.push({ k: 'tp', i: p.idx });
    }
    if (L.spin && p.tp && T < L.finalT && !p.ublk) {             // Bruno: bacaklarından tutup döndürür
      const an = (T - L.tp) * 15;
      o.x = clampX(p.x + Math.cos(an) * 44); o.y = FLOOR - 26 - Math.sin(an) * 6; o.vy = 0;
    }
    while (p.uh < L.times.length && T >= L.times[p.uh]) { p.uh++; hit(room, p, o, U_SMALL, p.ublk); if (o.hp <= 0 || room.finish) return; }
    if (p.uh === L.times.length && T >= L.finalT) {
      p.uh++;
      if (L.spin) { o.y = FLOOR - 30; p.f = o.x >= p.x ? 1 : -1; }
      hit(room, p, o, U_FINAL, p.ublk);
    }
    if (T >= L.dur) { setSt(p, 'idle'); p.inv = 0; }
    return;
  }
  switch (p.ch) {
    case PARS:
      if (T >= .5 && !p.tp) { p.tp = true; spawnProj(room, p, 'wave', { x: clampX(p.x + p.f * 30), y: FLOOR - 20, vx: p.f * 640, life: 4 }); room.ev.push({ k: 'wv', i: p.idx }); }
      if (T >= 1.0) { setSt(p, 'idle'); p.inv = 0; }
      break;
    case SAKR:
      if (T >= .5 && !p.tp) { p.tp = true; spawnProj(room, p, 'tornado', { x: clampX(p.x + p.f * 34), y: FLOOR - 40, vx: p.f * 300, life: 4, w: 22, h: 50 }); room.ev.push({ k: 'wv', i: p.idx }); }
      if (T >= 1.0) { setSt(p, 'idle'); p.inv = 0; }
      break;
    case LIN:
      if (T >= .5 && !p.tp) { p.tp = true; spawnProj(room, p, 'dragon', { x: clampX(p.x + p.f * 30), y: FLOOR - 46, vx: p.f * 620, life: 4, w: 24, h: 26 }); room.ev.push({ k: 'wv', i: p.idx }); }
      if (T >= 1.0) { setSt(p, 'idle'); p.inv = 0; }
      break;
    case RUSTEM:
      if (T >= .55 && !p.tp) { p.tp = true; spawnProj(room, p, 'simurg', { x: clampX(p.x + p.f * 30), y: FLOOR - 62, vx: p.f * 600, life: 4, w: 30, h: 40, dmg: 18, kb: 300, stun: .6, launch: -640, burn: 3, big: 1, ulti: 1, hs: .14 }); room.ev.push({ k: 'wv', i: p.idx }); }
      if (T >= 1.05) { setSt(p, 'idle'); p.inv = 0; }
      break;
    case KENJI:
      if (T >= .45 && !p.tp) {
        p.tp = true;
        const dx = (o.x - p.x) * p.f, x0 = p.x;
        if (dx > -10 && dx < 320 && Math.abs(o.y - p.y) < 90 && canBeHit(o)) {
          p.x = clampX(o.x + p.f * 52);
          if (Math.abs(p.x - o.x) < 30) p.x = clampX(o.x - p.f * 52);
          const blk = o.st === 'block' && grounded(o);
          hit(room, p, o, { dmg: 22, kb: 300, stun: .7, launch: -700, ulti: 1, big: 1, hs: .25 }, blk);
          p.f = o.x >= p.x ? 1 : -1;
        } else p.x = clampX(p.x + p.f * 220);
        room.ev.push({ k: 'ik', i: p.idx, x0: Math.round(x0), x1: Math.round(p.x) });
      }
      if (T >= 1.05) { setSt(p, 'idle'); p.inv = 0; }
      break;
    case NIKO:
      while (p.uh < 3 && T >= .35 + p.uh * .5) {                // 3 yıldırım, her biri rakibin o anki yerine
        room.zones.push({ k: 'bolt', x: clampX(o.x), t: .42, own: p.idx, n: p.uh });
        room.ev.push({ k: 'bw', x: Math.round(o.x) });
        p.uh++;
      }
      if (T >= 1.85) { setSt(p, 'idle'); p.inv = 0; }
      break;
  }
}

// =====================================================================
//  BİTİRİCİLER (FINISH HIM) — her karakterin kendi bitiricisi
// =====================================================================
// fx olayları: istemci karaktere özel efekti oynatır (c = karakter, n = adım)
function fx(room, p, n, x) { room.ev.push({ k: 'fx', i: p.idx, c: p.ch, n, x: Math.round(x == null ? p.x : x) }); }
function endVictim(room, p, o, kind) {
  room.finish.fat = true; room.hs = .15;
  if (kind === 'up') { setSt(o, 'fly'); o.vy = -1500; o.vx = 0; }
  else if (kind === 'upslow') { setSt(o, 'fly'); o.vy = -620; o.vx = 0; }
  else if (kind === 'side') { setSt(o, 'fly'); o.vy = -40; o.vx = p.f * 1350; }
  else if (kind === 'bury') { setSt(o, 'bury'); o.vx = 0; o.vy = 0; o.y = FLOOR; }
  else if (kind === 'char') { setSt(o, 'charred'); o.vx = 0; }
  else if (kind === 'fall') { setSt(o, 'ko'); o.vy = -120; o.vx = 0; o.inv = 99; }
  room.ev.push({ k: 'fb', i: p.idx, x: Math.round(o.x), c: p.ch, v: kind });
  room.endAt = Date.now() + 3400;
}
function tpNear(room, p, o, gap) {
  const side = p.x <= o.x ? 1 : -1; let nx = o.x - side * gap;
  if (nx < LEFT || nx > RIGHT) nx = o.x + side * gap;
  p.x = clampX(nx); p.f = o.x >= p.x ? 1 : -1;
}
const FATAL = [
  // 0 KARTAL — Kartal Pençesi
  (room, p, o, T) => {
    if (T >= .45 && !p.tp) { p.tp = true; tpNear(room, p, o, 40); room.ev.push({ k: 'tp', i: p.idx }); }
    while (p.uh < 8 && T >= .55 + p.uh * .11) { p.uh++; room.ev.push({ k: 'fs', x: Math.round(o.x - p.f * 6), y: Math.round(o.y - 40 - (p.uh % 3) * 8), i: o.idx }); }
    if (p.uh === 8 && T >= 1.45) { p.uh++; endVictim(room, p, o, 'up'); }
  },
  // 1 PARS — Kaynar Geyzer
  (room, p, o, T) => {
    if (T >= .6 && !p.tp) { p.tp = true; room.ev.push({ k: 'gr', x: Math.round(o.x) }); }
    if (p.uh === 0 && T >= 1.35) { p.uh = 1; endVictim(room, p, o, 'up'); }
  },
  // 2 ŞERO — Zagros Çığı
  (room, p, o, T) => {
    if (T >= .4 && !p.tp) { p.tp = true; fx(room, p, 0, o.x); }                 // dağ titrer
    if (p.uh === 0 && T >= 1.15) { p.uh = 1; endVictim(room, p, o, 'bury'); }   // kayalar düşer
  },
  // 3 SAKR — Şahin Sürüsü
  (room, p, o, T) => {
    if (T >= .35 && !p.tp) { p.tp = true; fx(room, p, 0, o.x); }
    while (p.uh < 5 && T >= .65 + p.uh * .12) { p.uh++; room.ev.push({ k: 'fs', x: Math.round(o.x + (p.uh % 2 ? -10 : 10)), y: Math.round(o.y - 30 - (p.uh % 3) * 12), i: o.idx }); }
    if (p.uh === 5 && T >= 1.4) { p.uh++; endVictim(room, p, o, 'upslow'); }
  },
  // 4 KENJİ — Bin Sakura
  (room, p, o, T) => {
    if (T >= .35 && !p.tp) { p.tp = true; fx(room, p, 0, o.x); }
    while (p.uh < 9 && T >= .5 + p.uh * .1) { p.uh++; room.ev.push({ k: 'fs', x: Math.round(o.x + (p.uh % 2 ? -14 : 14)), y: Math.round(o.y - 24 - (p.uh % 4) * 10), i: o.idx }); }
    if (p.uh === 9 && T >= 1.45) { p.uh++; p.x = clampX(o.x + p.f * 70); p.f = -p.f; room.ev.push({ k: 'tp', i: p.idx }); }
    if (p.uh === 10 && T >= 1.75) { p.uh++; endVictim(room, p, o, 'fall'); }
  },
  // 5 GARBA — Çınar Yumruğu
  (room, p, o, T) => {
    if (T >= .2 && !p.tp) { p.tp = true; tpNear(room, p, o, 44); fx(room, p, 0); }
    if (p.uh === 0 && T >= 1.15) { p.uh = 1; endVictim(room, p, o, 'side'); }
  },
  // 6 LİN — Bahar Bayramı
  (room, p, o, T) => {
    if (T >= .35 && !p.tp) { p.tp = true; tpNear(room, p, o, 40); room.ev.push({ k: 'tp', i: p.idx }); }
    if (p.uh === 0 && T >= .75) { p.uh = 1; endVictim(room, p, o, 'upslow'); }
  },
  // 7 NİKO — Olimpos Yıldırımı
  (room, p, o, T) => {
    if (T >= .3 && !p.tp) { p.tp = true; fx(room, p, 0, o.x); }               // gökyüzü kararır
    if (p.uh === 0 && T >= 1.25) { p.uh = 1; endVictim(room, p, o, 'char'); }
  },
  // 8 BRUNO — Üçlü Suplex
  (room, p, o, T) => {
    if (T >= .25 && !p.tp) { p.tp = true; tpNear(room, p, o, 30); }
    while (p.uh < 3 && T >= .6 + p.uh * .45) {
      p.uh++; const nx = clampX(p.x - p.f * 32); o.x = nx; p.f = o.x >= p.x ? 1 : -1;
      room.ev.push({ k: 'sl', x: Math.round(o.x), y: FLOOR, big: 1 });
      room.ev.push({ k: 'fs', x: Math.round(o.x), y: FLOOR - 20, i: o.idx });
    }
    if (p.uh === 3 && T >= 1.75) { p.uh++; endVictim(room, p, o, 'bury'); }
  },
  // 9 RÜSTEM — Rüstem'in Gürzü
  (room, p, o, T) => {
    if (T >= .25 && !p.tp) { p.tp = true; tpNear(room, p, o, 52); fx(room, p, 0, o.x); }
    if (p.uh === 0 && T >= 1.3) { p.uh = 1; endVictim(room, p, o, 'bury'); }
  }
];

// =====================================================================
//  AKSİYONLAR
// =====================================================================
function startAction(room, p, o, a) {
  const g = grounded(p);
  if (a === 'punch' || a === 'kick') {
    if (a === 'punch') { p.A = atk(p, 'punch'); setSt(p, 'punch'); if (g) p.vx = 0; }
    else if (g) { p.A = atk(p, 'kick'); setSt(p, 'kick'); p.vx = 0; }
    else { p.A = atk(p, 'akick'); setSt(p, 'akick'); p.vx = p.f * 360; p.vy = Math.max(p.vy, 480); }   // havada: dalış tekmesi
    if (p.focus > 0) { p.focus = 0; p.A.dmg = Math.round(p.A.dmg * 2.2); p.A.gbreak = 1; p.A.big = 1; p.A.hs = .2; room.ev.push({ k: 'fu', i: p.idx }); }
    if (p.invis > 0) { p.invis = 0; p.A.dmg = Math.round(p.A.dmg * 1.3); room.ev.push({ k: 'mx', i: p.idx }); }
    if (p.rage > 0 && a === 'punch') p.armor = 1;
    room.ev.push({ k: 'sw', i: p.idx });
  }
  else if (a === 'sp1' || a === 'sp2') {
    const isOne = a === 'sp1';
    if (isOne ? p.cd1 > 0 : p.cd2 > 0) return;
    let key = KIT[p.ch][isOne ? 0 : 1];
    if (p.ch === LIN && !isOne) key = LIN_SP2[p.stance];
    if (!key) return;
    if (p.ch === NIKO && p.noShield) return;                     // kalkan havadayken Niko özel kullanamaz
    const M = MOVES[key];
    if (key !== 'mirage') p.invis = 0;
    if (isOne) p.cd1 = C[p.ch].cd1; else p.cd2 = C[p.ch].cd2;
    if (key === 'charge') p.cd1 = 0;                              // bekleme süresi bırakınca başlar
    setSt(p, isOne ? 'sp1' : 'sp2'); p.mv = key; p.tp = false; p.gr = 0;
    if (key === 'charge') { p.hold1 = p.bot ? false : p.hold1; p.holdT = p.bot ? p.holdT : 0; }
    M.start(room, p, o, g);
  }
  else if (a === 'ulti' && room.finish) {                        // FINISH HIM'de ulti tuşu = bitirici
    const F = room.finish;
    if (F.done || F.w !== p.idx || !g) return;
    F.done = true; room.projs = []; room.zones = [];
    setSt(p, 'fatal'); p.vx = 0; p.uh = 0; p.tp = false; p.f = o.x >= p.x ? 1 : -1;
    setSt(o, 'fvic'); o.vx = 0;
    room.ev.push({ k: 'fa', i: p.idx, c: p.ch });
  }
  else if (a === 'ulti') ultiStart(room, p, o);
}

// =====================================================================
//  BOT (1-20 seviye) — ortak çekirdek + karaktere özel oyun planı
// =====================================================================
// k: 0 (Sv.1) .. 1 (Sv.20)
const PLAN = [
  /* KARTAL */ { dist: 55, think(c) { const { p, o, d, k, R, oAtk, thr } = c;
      if ((oAtk && d < 110 || thr) && p.cd2 <= 0 && p.nazar <= 0 && R() < .15 + .5 * k) return 'sp2';
      if (d > 130 && d < 330 && p.cd1 <= 0 && R() < .15 + .35 * k) return 'sp1'; } },
  /* PARS */ { dist: 125, think(c) { const { p, o, d, k, R, mine } = c;
      if (d > 80 && p.cd2 <= 0 && R() < .3 + .5 * k) return 'sp2';
      if (d < 120 && p.cd1 <= 0 && R() < .2 + .5 * k) return 'sp1';
      if (d < 80 && R() < .3 * k && mine) c.mx = -c.dir; } },
  /* ŞERO */ { dist: 70, think(c) { const { p, o, d, k, R, g } = c;
      if (d > 110 && d < 260 && p.cd2 <= 0 && R() < .25 + .45 * k) return 'sp2';
      if (d > 100 && p.cd1 <= 0 && R() < .3 + .4 * k) return 'sp1';
      if (g && d < 140 && d > 60 && R() < .2 * k) c.up = true;
      if (!g && p.jumps === 0 && R() < .2 * k) c.up = true; } },
  /* SAKR */ { dist: 110, think(c) { const { p, o, d, k, R } = c;
      if (d > 60 && p.cd1 <= 0 && R() < .3 + .5 * k) return 'sp1';
      if (d < 100 && p.cd2 <= 0 && R() < .15 + .35 * k) return 'sp2';
      if (p.invis > 0) { c.mx = c.dir; if (d < 64) return R() < .5 ? 'punch' : 'kick'; } } },
  /* KENJİ */ { dist: 70, think(c) { const { p, o, d, k, R, oAtk } = c;
      if (oAtk && d < 100 && p.cd1 <= 0 && R() < .15 + .6 * k) return 'sp1';
      if (d > 170 && p.cd2 <= 0 && p.focus <= 0 && R() < .2 + .5 * k) return 'sp2';
      if (p.focus > 0) { c.mx = c.dir; if (d < 62) return R() < .5 ? 'punch' : 'kick'; } } },
  /* GARBA */ { dist: 56, think(c) { const { p, o, d, k, R } = c;
      if (d < 170 && p.cd1 <= 0 && R() < .2 + .4 * k) { p.holdT = .3 + R() * (.4 + .5 * k) + (o.st === 'block' ? .6 * k : 0); return 'sp1'; }
      if (d > 110 && p.cd2 <= 0 && p.rage <= 0 && R() < .2 + .5 * k) return 'sp2'; } },
  /* LİN */ { dist: 64, think(c) { const { p, o, d, k, R } = c;
      const want = d > 110 ? 2 : (o.st === 'block' ? 1 : (p.meter < 8 ? 2 : 0));
      if (p.stance !== want && p.cd1 <= 0 && R() < .25 + .5 * k) return 'sp1';
      if (p.cd2 <= 0 && R() < .2 + .4 * k && ((p.stance === 0 && d < 66) || (p.stance === 1 && d < 64) || (p.stance === 2 && d > 60 && d < 210))) return 'sp2'; } },
  /* NİKO */ { dist: 60, think(c) { const { p, o, d, k, R, thr } = c;
      if (thr && !p.noShield && p.cd2 <= 0 && R() < .3 + .6 * k) return 'sp2';
      if (d > 90 && d < 360 && !p.noShield && p.cd1 <= 0 && R() < .2 + .4 * k) return 'sp1'; } },
  /* BRUNO */ { dist: 40, think(c) { const { p, o, d, k, R } = c;
      if (d < 52 && p.cd1 <= 0 && R() < .3 + .55 * k) return 'sp1';
      if (d > 100 && p.cd2 <= 0 && R() < .2 + .4 * k) return 'sp2'; } },
  /* RÜSTEM */ { dist: 78, think(c) { const { p, o, d, k, R, thr } = c;
      if (thr && p.cd2 <= 0 && R() < .3 + .5 * k) return 'sp2';
      if (d > 70 && d < 320 && p.cd1 <= 0 && R() < .2 + .45 * k) return 'sp1';
      if (d < 46 && p.cd2 <= 0 && R() < .3 * k) return 'sp2'; } }
];
function botThink(room, p, o, dt) {
  const B = p.bot, k = B.k, R = Math.random;
  const F = room.finish, myFin = F && !F.done && F.w === p.idx;
  if (room.phase !== 'fight' || (room.winner >= 0 && !myFin)) { p.in = { mx: 0, up: false, dn: false }; return; }
  B.tt -= dt; if (B.tt > 0) return;
  B.tt = B.think * (0.7 + R() * 0.6);
  if (myFin) {                                                               // bot da bitirici yapar
    const fx_ = o.x - p.x;
    p.in = { mx: Math.abs(fx_) > 55 ? Math.sign(fx_) : 0, up: false, dn: false };
    if (F.t < FIN_T - 1.2 && R() < .3 + .65 * k) { p.q = 'ulti'; p.qT = .25; }
    return;
  }
  if (p.st === 'sp1' && p.mv === 'glide') {                                  // Kartal süzülürken: rakibin üstüne gelince dal
    const gx = o.x - p.x;
    p.in = { mx: Math.abs(gx) > 30 ? Math.sign(gx) : 0, up: false, dn: false };
    if (p.gr === 1 && Math.abs(gx) < 120 && R() < .4 + .6 * k) { p.q = 'punch'; p.qT = .25; }
    return;
  }
  let ox = o.x;
  if (o.invis > 0) { const z = room.zones.find(z => z.k === 'mirage' && z.own === o.idx); if (z && R() < .55 - .4 * k) ox = z.x; }
  const dx = ox - p.x, d = Math.abs(dx), dir = dx >= 0 ? 1 : -1, g = grounded(p);
  const oAtk = (['punch', 'kick', 'akick', 'sp1', 'sp2'].includes(o.st) && o.at < .25 && !(o.st === 'sp1' && (o.mv === 'parry' || o.mv === 'charge')));
  const oVuln = o.st === 'hurt' || o.st === 'launch' || o.st === 'counter' || (o.st === 'sp1' && o.mv === 'parry' && o.at > .36) || (o.A && ['punch', 'kick'].includes(o.st) && o.at > o.A.a1);
  // yaklaşan rakip mermisi
  let thr = null;
  for (const w of room.projs) if (w.own === o.idx && !w.eng && Math.sign(p.x - w.x) === Math.sign(w.vx) && Math.abs(p.x - w.x) < 170) thr = w;
  const c = { p, o, d, k, R, g, dir, oAtk, oVuln, oV: oVuln, thr, mx: 0, up: false, dn: false, mine: room.zones.some(z => z.k === 'steam' && z.own === p.idx && Math.abs(z.x - p.x) < 50) };
  let act = null;
  const P = PLAN[p.ch];
  const trap = room.zones.find(z => (z.k === 'spring' || z.k === 'fire') && z.own === o.idx && Math.abs(z.x - p.x) < 40 && z.t > 0);
  if (trap && R() < .1 + .8 * k) {
    c.mx = p.x >= trap.x ? 1 : -1; if (g && R() < .3) c.up = true;
  } else if (thr && !(p.ch === NIKO || p.ch === RUSTEM) && R() < .1 + .85 * k) {
    if (LOW.has(thr.k) || thr.k === 'ball' || (thr.k === 'stone' && thr.y > FLOOR - 70) || (thr.k === 'falcon' && thr.y > FLOOR - 60)) { c.up = g; }
    else if (p.ch === KENJI && p.cd1 <= 0 && R() < k) act = 'sp1';
    else c.dn = g;
  } else if (p.meter >= ULTI_HITS && R() < .3 + .6 * k && ultiOk(room, p, o, d)) {
    act = 'ulti';
  } else if (oAtk && d < 95 && g && p.ch !== KENJI && R() < .03 + .8 * k) {
    c.dn = true;                                                           // blok
    if (p.ch === NIKO && p.cd2 <= 0 && R() < .5 * k) { c.dn = false; act = 'sp2'; }
  } else {
    act = P.think(c) || null;
    if (!act && !c.mx) {
      const melee = (p.ch === RUSTEM ? 66 : 60);
      if (d < melee) {                                                       // yakın dövüş
        if (R() < .25 + .7 * k || (oVuln && R() < k)) act = R() < .55 ? 'punch' : 'kick';
        else if (R() < .5 * (1 - k)) c.mx = -dir;
        else if (R() < .12) { c.up = g; c.mx = -dir; }
        if (P.dist > 100 && R() < .35 + .3 * k) { act = R() < .5 ? act : null; c.mx = -dir; if (R() < .25 && g) c.up = true; }
      } else if (d < P.dist - 30) {                                         // uzak dövüşçü: mesafe aç
        const cornered = (dir > 0 && p.x < LEFT + 40) || (dir < 0 && p.x > RIGHT - 40);
        if (cornered) { c.mx = dir; if (g && R() < .5) c.up = true; }       // köşede: rakibin üstünden atla
        else { c.mx = -dir; if (g && R() < .05) c.up = true; }
      } else if (d > P.dist + 20) {                                         // yaklaş
        c.mx = dir;
        if (g && d > 60 && d < 115 && R() < .22 * k) c.up = true;
        else if (g && d > 130 && R() < .04) c.up = true;
      } else if (R() < .3) c.mx = R() < .5 ? dir : -dir;
    }
  }
  if (!g && d < 85 && o.y >= p.y && !act && R() < .3 + .6 * k) act = 'kick';        // havadan dalış tekmesi
  if (R() < .35 * (1 - k)) { act = null; c.dn = false; c.mx = R() < .5 ? -1 : 1; }  // düşük seviyede hatalar
  const prevUp = p.in.up;
  p.in = { mx: c.mx, up: c.up, dn: c.dn };
  if (c.up && !prevUp) p.upPress = true;
  if (act) { p.q = act; p.qT = .25; }
}
function ultiOk(room, p, o, d) {
  if (LOCK[p.ch]) return o.inv <= 0 && o.st !== 'down' && !VICTIM.has(o.st);
  if (p.ch === KENJI) return d < 300 && o.inv <= 0;
  if (p.ch === PARS) return d > 60 && o.y > FLOOR - 40;
  return d > 50;
}

// =====================================================================
//  GÜNCELLEME
// =====================================================================
function update(room, p, o, dt) {
  const F = room.finish;
  const fight = room.phase === 'fight' && (room.winner < 0 || (F && !F.done && F.w === p.idx));
  const c = C[p.ch];
  p.at += dt;
  if (p.inv > 0) p.inv -= dt;
  if (p.cd1 > 0) p.cd1 = Math.max(0, p.cd1 - dt);
  if (p.cd2 > 0) p.cd2 = Math.max(0, p.cd2 - dt);
  if (p.nazar > 0) p.nazar -= dt; if (p.invis > 0) p.invis -= dt; if (p.focus > 0) p.focus -= dt; if (p.rage > 0) p.rage -= dt;
  if (p.pullT > 0) { p.pullT -= dt; p.x = clampX(p.x + (p.pullX - p.x) * Math.min(1, dt * 14)); p.vx = 0; }
  if (p.qT > 0) { p.qT -= dt; if (p.qT <= 0) p.q = null; }
  p.gT += dt; if (p.gT > 1) p.guard = Math.min(p.maxg, p.guard + 15 * c.guard * dt);
  if (CTRL.has(p.st) && p.bs <= 0) p.combo = 0;
  // durum etkileri
  if (p.burn > 0 && !room.finish) { p.burn -= dt; p.burnT -= dt; if (p.burnT <= 0) { p.burnT = .5; p.hp = Math.max(1, p.hp - 1); } }
  p.slowF = 1;
  for (const z of room.zones) if (z.k === 'steam' && Math.abs(z.x - p.x) < 48) {
    if (z.own !== p.idx) p.slowF = .5;
    else if (!room.finish && p.hp > 0) p.hp = Math.min(p.maxhp, p.hp + 1.2 * dt);
  }
  const g = grounded(p);
  if (g) p.jumps = 0;
  const A = p.A;
  switch (p.st) {
    case 'punch': case 'kick':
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
    case 'sp1': case 'sp2': {
      const M = MOVES[p.mv];
      if (!M) { setSt(p, 'idle'); break; }
      if (M.tick) M.tick(room, p, o, dt, g);
      if ((p.st === 'sp1' || p.st === 'sp2') && MOVES[p.mv] === M && p.at >= M.dur) setSt(p, grounded(p) ? 'idle' : 'jump');
      break;
    }
    case 'counter':
      p.vx = 0;
      if (p.at >= .32) setSt(p, 'idle');
      break;
    case 'ulti': ultiTick(room, p, o, dt); break;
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
      if (p.at >= 1.3 && p.lives > 0) { p.hp = p.maxhp; p.guard = p.maxg; p.burn = 0; setSt(p, 'idle'); p.inv = 1.2; room.ev.push({ k: 're', i: p.idx }); }
      break;
    case 'dizzy': p.vx *= Math.max(0, 1 - dt * 8); break;     // sersem, bitirici bekliyor
    case 'fvic': p.vx = 0; break;                              // bitiricide kilitli
    case 'grabbed':                                            // konumu tutan oyuncu belirler
      if (!(o.st === 'sp1' && o.mv === 'suplex' && o.gr === 1)) { setSt(p, 'jump'); break; }
      return;
    case 'fly': p.x += p.vx * dt; p.y += p.vy * dt; return;    // ekrandan çıkar
    case 'bury': return;
    case 'charred': p.vx = 0; break;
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
      if (p.q) { const a = p.q; p.q = null; if (!(F && !F.done && a !== 'ulti')) startAction(room, p, o, a); }   // FINISH HIM'de sadece bitirici
      if (CTRL.has(p.st)) {
        const i = p.in, spd = SPEED * c.spd * p.slowF * (p.rage > 0 ? 1.12 : 1);
        if (g) {
          if (i.dn) { p.vx = 0; if (p.st !== 'block') setSt(p, 'block'); }
          else if (i.up) { p.vy = -JUMPV * c.jmp; p.vx = i.mx * spd; setSt(p, 'jump'); p.upPress = false; room.ev.push({ k: 'j', i: p.idx }); }
          else { p.vx = i.mx * spd; const s = i.mx ? 'walk' : 'idle'; if (p.st !== s) setSt(p, s); }
        } else {
          p.vx = i.mx * spd * c.air;
          if (p.ch === SERO && p.upPress && p.jumps < 1 && p.vy > -400) {          // Şero: çift zıplama
            p.jumps++; p.vy = -JUMPV * .88; room.ev.push({ k: 'j2', i: p.idx });
          }
          if (p.st !== 'jump') setSt(p, 'jump');
        }
      }
    }
  }
  p.upPress = false;
  // fizik
  if (!grounded(p) || p.vy < 0) {
    p.vy += GRAV * dt; p.y += p.vy * dt;
    if (p.y >= FLOOR) { p.y = FLOOR; p.vy = 0; }
  }
  p.x = clampX(p.x + p.vx * dt);
}
function separate(a, b) {
  const skip = s => s === 'ko' || s === 'down' || VICTIM.has(s) && s !== 'dizzy' && s !== 'fvic';
  if (skip(a.st) || skip(b.st) || Math.abs(a.y - b.y) > 70) return;
  if (a.st === 'fatal' || b.st === 'fatal' || (a.st === 'ulti' && LOCK[a.ch]) || (b.st === 'ulti' && LOCK[b.ch])) return;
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
  room.time += dt;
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
  stepProjs(room, dt);
  stepZones(room, dt);
  separate(a, b);
}
const r1 = v => Math.round(v * 10) / 10;
function broadcast(room) {
  const msg = JSON.stringify({
    t: 's', ph: room.phase, cd: Math.ceil(room.cd), ev: room.ev,
    pj: room.projs.map(w => ({ k: w.k, x: Math.round(w.x), y: Math.round(w.y), f: w.vx >= 0 ? 1 : -1, e: w.eng ? 1 : 0, o: w.own })),
    zn: room.zones.map(z => ({ k: z.k, x: Math.round(z.x), t: r1(z.t), o: z.own, f: z.f || 1 })),
    fn: room.finish && !room.finish.done ? { w: room.finish.w, t: Math.ceil(room.finish.t) } : 0,
    sl: room.hs > 0 ? 0 : room.slow > 0 ? .3 : 1,
    p: room.players.map(p => ({
      x: r1(p.x), y: r1(p.y), f: p.f, s: p.st, a: Math.round(p.at * 100) / 100, mv: p.mv,
      h: Math.ceil(p.hp), mh: p.maxhp, l: p.lives, m: Math.floor(p.meter * 10) / 10, d: r1(p.cd1), u: r1(p.cd2),
      g: Math.round(p.guard / p.maxg * 50), v: (p.inv > 0 && !['ulti', 'fatal', 'ko', 'sp1', 'sp2', 'counter'].includes(p.st)) ? 1 : 0,
      ln: p.stance, cg: p.mv === 'charge' && p.st === 'sp1' ? Math.round(p.chg / 1.2 * 100) / 100 : 0,
      b: p.burn > 0 ? 1 : 0, ar: p.armor > 0 ? 1 : 0, gr: (p.mv === 'suplex' || p.mv === 'glide') ? p.gr : 0,
      nz: p.nazar > 0 ? 1 : 0, iv: p.invis > 0 ? 1 : 0, fo: p.focus > 0 ? 1 : 0, rg: p.rage > 0 ? 1 : 0, ns: p.noShield ? 1 : 0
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

// =====================================================================
//  BAĞLANTI
// =====================================================================
function me(ws) { const r = ws.room; return r && r.players[ws.idx] && r.players[ws.idx].ws === ws ? r.players[ws.idx] : null; }
function leave(ws) {
  const r = ws.room; if (!r) return;
  ws.room = null; rooms.delete(r.code);
  for (const p of r.players) if (p.ws !== ws) { p.ws.room = null; send(p.ws, { t: 'left' }); }
}
function mkRoom(ws, m, quick) {
  const code = newCode();
  const room = { code, quick, players: [mkPlayer(ws, m, 0)], phase: 'wait', cd: 0, ev: [], rematch: [false, false], winner: -1, endAt: 0, score: [0, 0], hs: 0, slow: 0, projs: [], zones: [], finish: null, time: 0 };
  rooms.set(code, room); ws.room = room; ws.idx = 0;
  return room;
}
function joinRoom(room, ws, m) {
  room.players.push(mkPlayer(ws, m, 1)); ws.room = room; ws.idx = 1;
  startMatch(room); sendStart(room);
}
// mesaj sınırı: bir bağlantı saniyede en fazla 120 mesaj
function rateOk(ws) {
  const now = Date.now();
  if (now - (ws.rT || 0) > 1000) { ws.rT = now; ws.rN = 0; }
  return ++ws.rN <= 120;
}
const ACTS = { punch: 'punch', kick: 'kick', sp1: 'sp1', sp2: 'sp2', ulti: 'ulti', dash: 'sp1', upper: 'sp2' };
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
      const bp = mkPlayer(fake, { name: 'BOT Sv.' + lv, ch: cleanCh(m.bch) }, 1);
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
      const mx = +m.mx, up = !!m.up;
      if (up && !p.in.up) p.upPress = true;
      p.in.mx = mx > 0 ? 1 : mx < 0 ? -1 : 0; p.in.up = up; p.in.dn = !!m.dn;
      break;
    }
    case 'act': {
      const p = me(ws); if (!p) return;
      const a = ACTS[m.a];
      if (a) { p.q = a; p.qT = .25; if (a === 'sp1') p.hold1 = true; }
      break;
    }
    case 'rel': {                                             // tuş bırakıldı (Garba: Mızrak Yumruğu)
      const p = me(ws); if (!p) return;
      if (ACTS[m.a] === 'sp1') p.hold1 = false;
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
  ws.on('message', raw => { if (!rateOk(ws)) return; let m; try { m = JSON.parse(raw); } catch (e) { return; } if (m && typeof m.t === 'string') handle(ws, m); });
  ws.on('close', () => leave(ws));
  ws.on('error', () => {});
});
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; try { ws.ping(); } catch (e) {}
  }
}, 15000);

// test düzeneği için dışa aktarım (oyunu etkilemez)
module.exports = { rooms, step, startMatch, mkPlayer, C, NCH };
if (require.main === module || !process.env.CERMUGE_TEST) server.listen(PORT, () => console.log('Cermuge sunucusu calisiyor, port ' + PORT));
