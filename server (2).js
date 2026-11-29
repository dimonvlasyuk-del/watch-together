const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();
const hosts = new Map(); // room -> host token (never sent to clients)

io.on("connection", (socket) => {
  socket.on("join-room", ({ room, videoUrl, token } = {}) => {
    if (!room || typeof room !== "string" || room.length > 40) return;
    socket.join(room);
    socket.data.room = room;

    if (!rooms.has(room)) {
      rooms.set(room, {
        videoUrl: typeof videoUrl === "string" ? videoUrl : "",
        currentTime: 0,
        paused: true,
        updatedAt: Date.now()
      });
    }

    const state = rooms.get(room);
    if (videoUrl && !state.videoUrl) state.videoUrl = videoUrl;
    // the first client to join a room claims it as host with its secret token
    if (typeof token === "string" && token.length >= 8 && token.length <= 100) {
      if (!hosts.has(room)) hosts.set(room, token);
      socket.data.isHost = hosts.get(room) === token;
    } else {
      socket.data.isHost = false;
    }
    socket.emit("role", { host: socket.data.isHost });

    socket.emit("room-state", state);
    socket.to(room).emit("room-users", io.sockets.adapter.rooms.get(room)?.size || 1);
    socket.emit("room-users", io.sockets.adapter.rooms.get(room)?.size || 1);
  });

  socket.on("playback", (payload) => {
    const room = socket.data.room;
    if (!room || !rooms.has(room)) return;
    if (!payload || typeof payload !== "object") return;
    // only the host may pause
    if (!socket.data.isHost && Boolean(payload.paused)) return;
    const state = rooms.get(room);
    state.currentTime = Math.max(0, Number(payload.currentTime) || 0);
    state.paused = Boolean(payload.paused);
    state.updatedAt = Date.now();
    io.to(room).emit("playback", { ...state, sender: socket.id });
  });

  socket.on("set-video", (url) => {
    const room = socket.data.room;
    if (!room || !rooms.has(room) || typeof url !== "string") return;
    url = url.trim();
    if (url.length > 2000) return;
    try {
      if (!["http:", "https:"].includes(new URL(url).protocol)) return;
    } catch { return; }
    const state = rooms.get(room);
    state.videoUrl = url;
    state.currentTime = 0;
    state.paused = true;
    state.updatedAt = Date.now();
    io.to(room).emit("video-changed", state);
  });

  socket.on("disconnect", () => {
    const room = socket.data.room;
    if (room) {
      const count = io.sockets.adapter.rooms.get(room)?.size || 0;
      io.to(room).emit("room-users", count);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Watch Together is running on port ${PORT}`));

// Telegram-бот (включается, только если заданы BOT_TOKEN и PUBLIC_URL)
if (process.env.BOT_TOKEN && process.env.PUBLIC_URL) {
  require("./bot")({
    token: process.env.BOT_TOKEN,
    publicUrl: process.env.PUBLIC_URL,
    preload: (room, url) => {
      rooms.set(room, { videoUrl: url, currentTime: 0, paused: true, updatedAt: Date.now() });
    }
  });
}
