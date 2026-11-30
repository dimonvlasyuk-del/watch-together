const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();

function cleanRoom(value) {
  return String(value || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
}

io.on("connection", (socket) => {
  socket.on("join-room", (data = {}) => {
    const room = cleanRoom(data.room);
    if (!room) {
      socket.emit("room-error", "Укажи код комнаты.");
      return;
    }

    if (socket.data.room && socket.data.room !== room) {
      socket.leave(socket.data.room);
    }

    socket.join(room);
    socket.data.room = room;

    if (!rooms.has(room)) {
      rooms.set(room, {
        videoUrl: "",
        currentTime: 0,
        paused: true,
        updatedAt: Date.now()
      });
    }

    const state = rooms.get(room);
    socket.emit("room-state", state);
    io.to(room).emit("room-users", io.sockets.adapter.rooms.get(room)?.size || 1);
  });

  socket.on("set-video", (url) => {
    const room = socket.data.room;
    if (!room || !rooms.has(room) || typeof url !== "string") return;

    const state = rooms.get(room);
    state.videoUrl = url.trim();
    state.currentTime = 0;
    state.paused = true;
    state.updatedAt = Date.now();

    io.to(room).emit("video-changed", state);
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

  socket.on("disconnect", () => {
    const room = socket.data.room;
    if (room) {
      io.to(room).emit("room-users", io.sockets.adapter.rooms.get(room)?.size || 0);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Watch Together running on ${PORT}`));
