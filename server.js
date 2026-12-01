const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static(path.join(__dirname, "public")));

const MAX_USERS = 3;
const AVATARS = [
  { emoji: "🦊", name: "Лиса", color: "#f97316" },
  { emoji: "🐼", name: "Панда", color: "#64748b" },
  { emoji: "🐙", name: "Осьминог", color: "#a855f7" },
  { emoji: "🦉", name: "Сова", color: "#b45309" },
  { emoji: "🐸", name: "Лягушка", color: "#16a34a" },
  { emoji: "🐳", name: "Кит", color: "#0ea5e9" },
  { emoji: "🦄", name: "Единорог", color: "#ec4899" },
  { emoji: "🐯", name: "Тигр", color: "#eab308" }
];

const rooms = new Map();

function cleanRoom(value) {
  return String(value || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
}

const userList = (r) => [...r.users.values()];

function leaveRoom(socket) {
  const room = socket.data.room;
  if (!room) return;
  socket.leave(room);
  socket.data.room = "";
  const r = rooms.get(room);
  if (!r) return;
  r.users.delete(socket.id);
  if (!r.users.size) rooms.delete(room);
  else io.to(room).emit("room-users", userList(r));
}

io.on("connection", (socket) => {
  socket.on("join-room", (data = {}) => {
    const room = cleanRoom(data.room);
    if (!room) {
      socket.emit("room-error", "Укажи код комнаты.");
      return;
    }

    if (socket.data.room && socket.data.room !== room) leaveRoom(socket);

    if (!rooms.has(room)) {
      rooms.set(room, {
        videoUrl: "",
        currentTime: 0,
        paused: true,
        updatedAt: Date.now(),
        users: new Map()
      });
    }
    const r = rooms.get(room);

    if (!r.users.has(socket.id)) {
      if (r.users.size >= MAX_USERS) {
        socket.emit("room-full", MAX_USERS);
        return;
      }
      const taken = new Set(userList(r).map((u) => u.avatar));
      const wanted = Number(data.avatar);
      const avatar = Number.isInteger(wanted) && AVATARS[wanted] && !taken.has(wanted)
        ? wanted
        : AVATARS.findIndex((_, i) => !taken.has(i));
      const a = AVATARS[avatar];
      r.users.set(socket.id, { id: socket.id, avatar, emoji: a.emoji, name: a.name, color: a.color });
    }

    socket.join(room);
    socket.data.room = room;

    socket.emit("room-state", {
      videoUrl: r.videoUrl,
      currentTime: r.paused ? r.currentTime : r.currentTime + (Date.now() - r.updatedAt) / 1000,
      paused: r.paused,
      me: r.users.get(socket.id),
      users: userList(r)
    });
    socket.to(room).emit("room-users", userList(r));
  });

  socket.on("set-video", (url) => {
    const room = socket.data.room;
    if (!room || !rooms.has(room) || typeof url !== "string") return;

    const state = rooms.get(room);
    state.videoUrl = url.trim().slice(0, 2000);
    state.currentTime = 0;
    state.paused = true;
    state.updatedAt = Date.now();

    // отправляем всем, кроме автора (он уже показал видео у себя)
    socket.to(room).emit("video-changed", { videoUrl: state.videoUrl });
  });

  socket.on("playback", (payload = {}) => {
    const room = socket.data.room;
    if (!room || !rooms.has(room)) return;

    const state = rooms.get(room);
    const time = Number(payload.currentTime);
    state.currentTime = Number.isFinite(time) ? Math.max(0, time) : 0;
    state.paused = Boolean(payload.paused);
    state.updatedAt = Date.now();

    socket.to(room).emit("playback", {
      currentTime: state.currentTime,
      paused: state.paused,
      updatedAt: state.updatedAt
    });
  });

  socket.on("disconnect", () => leaveRoom(socket));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Watch Together running on ${PORT}`));
