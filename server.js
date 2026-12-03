const express = require("express"), http = require("http"), path = require("path"), fs = require("fs");
const crypto = require("crypto"), dns = require("dns").promises;
const { Server } = require("socket.io");

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" }, maxHttpBufferSize: 1e5 });
app.use(express.static(path.join(__dirname, "public")));

const MAX = 3;
const AVATARS = [
  { emoji: "🦊", name: "Лиса", color: "#f97316" }, { emoji: "🐼", name: "Панда", color: "#64748b" },
  { emoji: "🐙", name: "Осьминог", color: "#a855f7" }, { emoji: "🦉", name: "Сова", color: "#b45309" },
  { emoji: "🐸", name: "Лягушка", color: "#16a34a" }, { emoji: "🐳", name: "Кит", color: "#0ea5e9" },
  { emoji: "🦄", name: "Единорог", color: "#ec4899" }, { emoji: "🐯", name: "Тигр", color: "#eab308" }
];
const REACTIONS = ["❤️", "😂", "😮", "👏", "🔥"];

/* ---------- утилиты ---------- */
const clean = v => String(v || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
const cleanName = v => String(v || "").replace(/[<>&"'`]/g, "").trim().slice(0, 16);
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const hp = (p, salt) => crypto.scryptSync(p, salt, 32).toString("hex");
const cur = r => (r.paused ? r.time : r.time + (Date.now() - r.at) / 1000);
const hits = new Map();
function limit(key, max, ms) {
  const n = Date.now(), h = (hits.get(key) || []).filter(t => n - t < ms);
  h.push(n); hits.set(key, h); return h.length <= max;
}
setInterval(() => hits.clear(), 600000);

/* ---------- хранение комнат (файл; на Render укажите DATA_DIR на Disk) ---------- */
const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, "data"), "rooms.json");
const rooms = new Map();
let saveT;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      const o = {}; for (const [k, r] of rooms) o[k] = { ...r, users: undefined };
      fs.writeFileSync(FILE, JSON.stringify(o));
    } catch (e) { console.error("save:", e.message); }
  }, 1000);
}
const touch = r => { r.updated = Date.now(); save(); };
try {
  for (const [k, r] of Object.entries(JSON.parse(fs.readFileSync(FILE))))
    if (Date.now() - r.updated < 7 * 864e5) rooms.set(k, { ...r, paused: true, users: new Map() });
} catch (e) {}
setInterval(() => {
  for (const [k, r] of rooms) if (!r.users.size && Date.now() - r.updated > 7 * 864e5) rooms.delete(k);
  save();
}, 3600000);

const full = r => ({ videoUrl: r.videoUrl, time: cur(r), paused: r.paused, at: Date.now(), queue: r.queue, mode: r.mode, locked: !!r.pw });
const users = r => [...r.users.values()];
const say = (code, text, except) => (except ? except.to(code) : io.to(code)).emit("sys", text);
const tag = u => u.emoji + " " + u.name;

function leave(socket) {
  const code = socket.data.room, r = rooms.get(code);
  if (!code) return;
  socket.leave(code); socket.data.room = "";
  if (!r) return;
  const u = r.users.get(socket.id);
  r.users.delete(socket.id);
  if (!r.users.size) { r.time = cur(r); r.paused = true; r.at = Date.now(); touch(r); }
  else { io.to(code).emit("room-users", users(r)); if (u) say(code, tag(u) + " вышел(а)"); }
}

function setVideo(code, r, url, autoplay) {
  Object.assign(r, { videoUrl: url, time: 0, paused: !autoplay, at: Date.now() });
  touch(r);
  return full(r);
}

/* ---------- проверка ссылки ---------- */
const PRIV = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|::1|::ffff:|fc|fd|fe80)/i;
async function safeFetch(u, hops = 0) {
  const url = new URL(u);
  if (!/^https?:$/.test(url.protocol)) throw new Error("proto");
  const { address } = await dns.lookup(url.hostname);
  if (PRIV.test(address)) throw new Error("blocked");
  const r = await fetch(url, { headers: { Range: "bytes=0-1023" }, redirect: "manual", signal: AbortSignal.timeout(6000) });
  if (r.status >= 300 && r.status < 400 && r.headers.get("location") && hops < 3)
    return safeFetch(new URL(r.headers.get("location"), url).href, hops + 1);
  return r;
}
async function checkUrl(raw) {
  let u; try { u = new URL(raw); } catch { return { ok: false, message: "Это не похоже на ссылку." }; }
  const h = u.hostname.replace(/^www\./, "");
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(h)) {
    const r = await fetch("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(raw), { signal: AbortSignal.timeout(6000) });
    if (r.status === 404) return { ok: false, message: "Видео YouTube не найдено или закрыто." };
    if (r.status === 401 || r.status === 403) return { ok: false, message: "Владелец запретил встраивание этого видео YouTube." };
    return { ok: true };
  }
  if (["vimeo.com", "rutube.ru", "dailymotion.com", "vk.com", "vkvideo.ru"].includes(h))
    return { ok: true, message: "Видео откроется без синхронизации плеера." };
  const r = await safeFetch(raw);
  if (r.status >= 400) return { ok: false, message: "Сервер ответил ошибкой " + r.status + ". Ссылка не откроется." };
  const ct = (r.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("text/html")) return { ok: false, message: "Это страница сайта, а не видеофайл. Нужна прямая ссылка (.mp4, .webm, .m3u8)." };
  const isHls = /\.m3u8/i.test(u.pathname) || ct.includes("mpegurl");
  if (isHls && !r.headers.get("access-control-allow-origin"))
    return { ok: true, message: "⚠ Сервер не разрешает чужие сайты (CORS): m3u8 может не открыться." };
  return { ok: true };
}
app.get("/api/check", async (req, res) => {
  if (!limit("c" + req.ip, 15, 60000)) return res.status(429).json({ ok: false, message: "Слишком много проверок, подождите минуту." });
  try { res.json(await checkUrl(String(req.query.url || "").slice(0, 2000))); }
  catch (e) { res.json({ ok: false, message: e.name === "TimeoutError" ? "Сервер ссылки не отвечает." : "Адрес недоступен или запрещён." }); }
});

/* ---------- сокеты ---------- */
io.on("connection", socket => {
  const ip = () => (socket.handshake.headers["x-forwarded-for"] || socket.handshake.address || "").split(",")[0].trim();
  const on = (ev, fn) => socket.on(ev, (...a) => { if (limit("s" + socket.id, 60, 5000)) fn(...a); });
  const ctx = () => { const r = rooms.get(socket.data.room); return r && r.users.has(socket.id) ? { code: socket.data.room, r, u: r.users.get(socket.id) } : null; };
  const can = c => c.r.mode === "all" || c.u.owner;
  const deny = () => socket.emit("denied");

  on("time", cb => typeof cb === "function" && cb(Date.now()));

  on("join-room", (d = {}) => {
    const code = clean(d.room);
    if (!code) return socket.emit("room-error", "Укажи код комнаты.");
    if (socket.data.room && socket.data.room !== code) leave(socket);
    const key = typeof d.ownerKey === "string" && d.ownerKey.length >= 16 ? sha(d.ownerKey) : "";
    let r = rooms.get(code);
    if (!r) {
      const pw = String(d.password || "").slice(0, 64), salt = crypto.randomBytes(8).toString("hex");
      r = { videoUrl: "", time: 0, paused: true, at: Date.now(), queue: [], mode: "all", owner: key,
            pw: pw ? { salt, hash: hp(pw, salt) } : null, updated: Date.now(), users: new Map() };
      rooms.set(code, r); save();
    } else if (!r.users.has(socket.id)) {
      const isOwner = key && key === r.owner;
      if (r.pw && !isOwner) {
        if (!limit("pw" + ip() + code, 5, 60000)) return socket.emit("room-error", "Слишком много попыток. Подождите минуту.");
        if (hp(String(d.password || ""), r.pw.salt) !== r.pw.hash) return socket.emit("room-error", "Нужен верный пароль комнаты.", { needPassword: true });
      }
      if (r.users.size >= MAX) return socket.emit("room-full", MAX);
    }
    if (!r.users.has(socket.id)) {
      const taken = new Set(users(r).map(u => u.avatar)), want = Number(d.avatar);
      const av = Number.isInteger(want) && AVATARS[want] && !taken.has(want) ? want : AVATARS.findIndex((_, i) => !taken.has(i));
      const a = AVATARS[av];
      r.users.set(socket.id, { id: socket.id, avatar: av, emoji: a.emoji, color: a.color,
        name: cleanName(d.name) || a.name, owner: !!key && key === r.owner });
    }
    socket.join(code); socket.data.room = code;
    const u = r.users.get(socket.id);
    socket.emit("room-state", { ...full(r), me: u, users: users(r), avatars: AVATARS.map(a => a.emoji) });
    socket.to(code).emit("room-users", users(r));
    say(code, tag(u) + " зашёл(ла)", socket);
  });

  on("control", (d = {}) => {
    const c = ctx(); if (!c) return;
    if (!can(c)) return deny();
    const t = Number(d.time); if (!Number.isFinite(t) || !["play", "pause", "seek"].includes(d.action)) return;
    const { r } = c, wasPaused = r.paused;
    r.time = Math.max(0, t); r.at = Date.now();
    if (d.action !== "seek") r.paused = d.action === "pause";
    touch(r);
    socket.to(c.code).emit("playback", { time: r.time, paused: r.paused, at: r.at });
    if (d.action === "seek") say(c.code, tag(c.u) + " перемотал(а)");
    else if (wasPaused !== r.paused) say(c.code, tag(c.u) + (r.paused ? " поставил(а) на паузу" : " запустил(а) видео"));
  });

  on("get-state", () => { const c = ctx(); if (c) socket.emit("state-reply", full(c.r)); });

  on("set-video", url => {
    const c = ctx(); if (!c || typeof url !== "string") return;
    if (!can(c)) return deny();
    socket.to(c.code).emit("video-changed", setVideo(c.code, c.r, url.trim().slice(0, 2000), false));
    say(c.code, tag(c.u) + " загрузил(а) новое видео");
  });

  const advance = c => {
    const next = c.r.queue.shift();
    if (!next) return false;
    io.to(c.code).emit("video-changed", { ...setVideo(c.code, c.r, next, true) });
    return true;
  };
  on("queue-add", url => {
    const c = ctx(); if (!c || typeof url !== "string" || c.r.queue.length >= 20) return;
    if (!can(c)) return deny();
    c.r.queue.push(url.trim().slice(0, 2000));
    if (!c.r.videoUrl) advance(c); else { touch(c.r); io.to(c.code).emit("queue", c.r.queue); }
    say(c.code, tag(c.u) + " добавил(а) видео в очередь");
  });
  on("queue-remove", i => {
    const c = ctx(); if (!c) return;
    if (!can(c)) return deny();
    if (Number.isInteger(i) && c.r.queue[i] !== undefined) { c.r.queue.splice(i, 1); touch(c.r); io.to(c.code).emit("queue", c.r.queue); }
  });
  on("queue-next", () => { const c = ctx(); if (!c) return; if (!can(c)) return deny(); advance(c); });
  on("ended", url => { const c = ctx(); if (c && url === c.r.videoUrl) advance(c); });

  on("chat", text => {
    const c = ctx(); if (!c || typeof text !== "string" || !text.trim()) return;
    if (!limit("chat" + socket.id, 8, 10000)) return;
    io.to(c.code).emit("chat", { user: c.u, text: text.trim().slice(0, 300) });
  });
  on("react", e => {
    const c = ctx(); if (!c || !REACTIONS.includes(e)) return;
    io.to(c.code).emit("react", { emoji: e, user: c.u });
  });

  on("profile", (d = {}) => {
    const c = ctx(); if (!c) return;
    const name = cleanName(d.name), want = Number(d.avatar);
    if (name) c.u.name = name;
    if (Number.isInteger(want) && AVATARS[want] && !users(c.r).some(u => u.id !== c.u.id && u.avatar === want))
      Object.assign(c.u, { avatar: want, emoji: AVATARS[want].emoji, color: AVATARS[want].color });
    io.to(c.code).emit("room-users", users(c.r));
  });

  on("settings", (d = {}) => {
    const c = ctx(); if (!c) return;
    if (!c.u.owner) return socket.emit("room-error", "Менять настройки может только создатель комнаты.");
    if (["all", "owner"].includes(d.mode)) c.r.mode = d.mode;
    if (typeof d.password === "string") {
      const pw = d.password.slice(0, 64), salt = crypto.randomBytes(8).toString("hex");
      c.r.pw = pw ? { salt, hash: hp(pw, salt) } : null;
    }
    touch(c.r);
    io.to(c.code).emit("settings", { mode: c.r.mode, locked: !!c.r.pw });
    say(c.code, "Настройки комнаты обновлены");
  });

  on("close-room", () => {
    const c = ctx(); if (!c || !c.u.owner) return;
    io.to(c.code).emit("room-closed");
    for (const id of c.r.users.keys()) { const s = io.sockets.sockets.get(id); if (s) { s.leave(c.code); s.data.room = ""; } }
    rooms.delete(c.code); save();
  });

  socket.on("disconnect", () => leave(socket));
});

server.listen(process.env.PORT || 3000, () => console.log("Watch Together running"));
