const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();

io.on("connection", (socket) => {
  socket.on("join-room", ({ room, videoUrl }) => {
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
    socket.emit("room-state", state);
    socket.to(room).emit("room-users", io.sockets.adapter.rooms.get(room)?.size || 1);
    socket.emit("room-users", io.sockets.adapter.rooms.get(room)?.size || 1);
  });

  socket.on("playback", (payload) => {
    const room = socket.data.room;
    if (!room || !rooms.has(room)) return;
    const state = rooms.get(room);
    state.currentTime = Math.max(0, Number(payload.currentTime) || 0);
    state.paused = Boolean(payload.paused);
    state.updatedAt = Date.now();
    io.to(room).emit("playback", { ...state, sender: socket.id });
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
