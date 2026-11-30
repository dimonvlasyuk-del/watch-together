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

// state as it is "right now" (a playing video keeps advancing)
function snapshot(state) {
  const s = { ...state };
  if (!s.paused) s.currentTime += (Date.now() - s.updatedAt) / 1000;
  return s;
}

function countIn(room) {
  return io.sockets.adapter.rooms.get(room)?.size || 0;
}

function validUrl(url) {
  if (typeof url !== "string" || url.length > 2000) return false;
  try { return ["http:", "https:"].includes(new URL(url.trim()).protocol); }
  catch { return false; }
}

io.on("connection", (socket) => {
  function leave() {
    const old = socket.data.room;
    if (!old) return;
    socket.leave(old);
    socket.data.room = null;
    socket.data.isHost = false;
    io.to(old).emit("room-users", countIn(old));
  }

  socket.on("join-room", ({ room, token, claim } = {}) => {
    if (!room || typeof room !== "string" || room.length > 40) return;
    if (socket.data.room && socket.data.room !== room) leave();
    socket.join(room);
    socket.data.room = room;

    if (!rooms.has(room)) {
      rooms.set(room, { videoUrl: "", currentTime: 0, paused: true, updatedAt: Date.now() });
    }

    // Host = whoever holds the room's secret token.
    // The token can only be claimed by a client that says it created the room
    // (claim: true) while the room has no host yet; plain guests never become host.
    const validToken = typeof token === "string" && token.length >= 8 && token.length <= 100;
    if (validToken && claim === true && !hosts.has(room)) hosts.set(room, token);
    socket.data.isHost = validToken && hosts.get(room) === token;

    socket.emit("role", { host: socket.data.isHost });
    socket.emit("room-state", snapshot(rooms.get(room)));
    io.to(room).emit("room-users", countIn(room));
  });

  socket.on("leave-room", leave);

  // play / pause / seek: host only
  socket.on("playback", (payload) => {
    const room = socket.data.room;
    if (!socket.data.isHost || !room || !rooms.has(room)) return;
    if (!payload || typeof payload !== "object") return;
    const state = rooms.get(room);
    state.currentTime = Math.max(0, Number(payload.currentTime) || 0);
    state.paused = Boolean(payload.paused);
    state.updatedAt = Date.now();
    io.to(room).emit("playback", { ...state, sender: socket.id });
  });

  // changing the video: host only
  socket.on("set-video", (url) => {
    const room = socket.data.room;
    if (!socket.data.isHost || !room || !rooms.has(room) || !validUrl(url)) return;
    const state = rooms.get(room);
    state.videoUrl = url.trim();
    state.currentTime = 0;
    state.paused = true;
    state.updatedAt = Date.now();
    io.to(room).emit("video-changed", state);
  });

  socket.on("disconnect", () => {
    const room = socket.data.room;
    if (room) io.to(room).emit("room-users", countIn(room));
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Watch Together is running on port ${PORT}`));
