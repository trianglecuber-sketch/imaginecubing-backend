require('dotenv').config();
const express   = require('express');
const http      = require('http');
const { Server } = require('socket.io');
const cors      = require('cors');
const mongoose  = require('mongoose');
const { v4: uuid } = require('uuid');
const { generateScramble } = require('./scramble');
const { User, Match } = require('./models');

const app    = express();
const server = http.createServer(app);

// ─── CORS ─────────────────────────────────────────────────────────────────────
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',')
  : ['http://localhost:3000', 'http://localhost:5173'];

app.use(cors({ origin: ALLOWED_ORIGINS, credentials: true }));
app.use(express.json());

const io = new Server(server, {
  cors: { origin: ALLOWED_ORIGINS, methods: ['GET','POST'] }
});

// ─── MongoDB ──────────────────────────────────────────────────────────────────
if (process.env.MONGODB_URI) {
  mongoose.connect(process.env.MONGODB_URI)
    .then(() => console.log('✅ MongoDB connected'))
    .catch(err => console.error('❌ MongoDB error:', err));
} else {
  console.log('⚠️  No MONGODB_URI set — running without database (matches will not be saved)');
}

// ─── In-Memory Room Store ─────────────────────────────────────────────────────
// Structure: rooms[roomId] = { ...room data }
const rooms = {};

function calcElo(winnerElo, loserElo) {
  const K = 32;
  const expected = 1 / (1 + Math.pow(10, (loserElo - winnerElo) / 400));
  const change = Math.round(K * (1 - expected));
  return change;
}

function getEffectiveTime(time, plusTwo, dnf) {
  if (dnf) return Infinity;
  if (plusTwo) return time + 2000;
  return time;
}

async function saveMatch(room) {
  if (!process.env.MONGODB_URI) return;
  try {
    const p1 = room.players[0];
    const p2 = room.players[1];
    if (!p1 || !p2 || p1.time === null || p2.time === null) return;

    const t1 = getEffectiveTime(p1.time, p1.plusTwo, p1.dnf);
    const t2 = getEffectiveTime(p2.time, p2.plusTwo, p2.dnf);
    const winnerUsername = t1 < t2 ? p1.username : p2.username;
    const eloChange = calcElo(
      t1 < t2 ? p1.elo : p2.elo,
      t1 < t2 ? p2.elo : p1.elo
    );

    await Match.create({
      roomId: room.id, roomName: room.name,
      event: room.event, mode: room.mode, raceType: room.raceType,
      scramble: room.scramble,
      player1: { userId: p1.id, username: p1.username, time: p1.time, dnf: p1.dnf, plusTwo: p1.plusTwo, elo: p1.elo },
      player2: { userId: p2.id, username: p2.username, time: p2.time, dnf: p2.dnf, plusTwo: p2.plusTwo, elo: p2.elo },
      winner: winnerUsername, eloChange
    });
    console.log(`Match saved: ${p1.username} vs ${p2.username}`);
  } catch (err) {
    console.error('Save match error:', err);
  }
}

// ─── REST API ─────────────────────────────────────────────────────────────────
app.get('/health', (_, res) => res.json({ ok: true, rooms: Object.keys(rooms).length }));

app.get('/api/rooms', (_, res) => {
  const list = Object.values(rooms).map(r => ({
    id: r.id, name: r.name, event: r.event, mode: r.mode,
    raceType: r.raceType, playerCount: r.players.length,
    capacity: 2, host: r.host, live: r.phase !== 'waiting'
  }));
  res.json(list);
});

app.get('/api/leaderboard', async (_, res) => {
  if (!process.env.MONGODB_URI) return res.json([]);
  try {
    const users = await User.find().sort({ elo: -1 }).limit(20).select('username elo wins losses pbs');
    res.json(users);
  } catch { res.json([]); }
});

// Simple auth (no hashing for beginner-friendliness; add bcrypt for production)
app.post('/api/register', async (req, res) => {
  const { username, email, password } = req.body;
  if (!username || !email || !password) return res.status(400).json({ error: 'All fields required' });
  if (!process.env.MONGODB_URI) {
    // No DB mode — just return a fake user
    return res.json({ id: uuid(), username, email, elo: 1200, wins: 0, losses: 0, pbs: {} });
  }
  try {
    const existing = await User.findOne({ $or: [{ username }, { email }] });
    if (existing) return res.status(400).json({ error: 'Username or email already taken' });
    const user = await User.create({ username, email, password });
    res.json({ id: user._id, username: user.username, elo: user.elo, wins: user.wins, losses: user.losses, pbs: user.pbs });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  if (!process.env.MONGODB_URI) {
    return res.json({ id: uuid(), username, elo: 1200 + Math.floor(Math.random()*500), wins: 12, losses: 8, pbs: {} });
  }
  try {
    const user = await User.findOne({ username, password });
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    res.json({ id: user._id, username: user.username, elo: user.elo, wins: user.wins, losses: user.losses, pbs: user.pbs });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── SOCKET.IO ────────────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  console.log(`🔌 Socket connected: ${socket.id}`);
  let currentRoomId = null;
  let currentUser   = null;

  // ── Create Room ──────────────────────────────────────────────────────────────
  socket.on('create_room', ({ name, event, mode, raceType, user }) => {
    const roomId = uuid().slice(0, 8).toUpperCase();
    currentUser = user;
    currentRoomId = roomId;

    rooms[roomId] = {
      id: roomId, name, event, mode,
      raceType: raceType || 'SIMULTANEOUS',
      host: user.username,
      scramble: generateScramble(event),
      phase: 'waiting',         // waiting | countdown | inspecting | solving | result
      h2hTurn: 1,               // for H2H: 1 = player1's turn, 2 = player2's turn
      h2hPhase: 'p1_inspect',   // p1_inspect | p1_solve | p2_inspect | p2_solve | done
      players: [{
        id: user.id, username: user.username, socketId: socket.id,
        elo: user.elo || 1200, status: 'waiting',
        time: null, dnf: false, plusTwo: false,
        timerMode: 'builtin', // 'builtin' | 'manual'
        inspectionStart: null,
        solveStart: null,
      }],
      chat: [],
      rematchVotes: []
    };

    socket.join(roomId);
    socket.emit('room_created', { roomId, room: sanitizeRoom(rooms[roomId]) });
    io.emit('rooms_updated', publicRoomList());
    console.log(`Room created: ${roomId} by ${user.username}`);
  });

  // ── Join Room ─────────────────────────────────────────────────────────────────
  socket.on('join_room', ({ roomId, user }) => {
    const room = rooms[roomId];
    if (!room) return socket.emit('error', { msg: 'Room not found' });
    if (room.players.length >= 2) return socket.emit('error', { msg: 'Room is full' });
    if (room.phase !== 'waiting') return socket.emit('error', { msg: 'Race already in progress' });

    currentUser = user;
    currentRoomId = roomId;

    room.players.push({
      id: user.id, username: user.username, socketId: socket.id,
      elo: user.elo || 1200, status: 'waiting',
      time: null, dnf: false, plusTwo: false,
      timerMode: 'builtin',
      inspectionStart: null, solveStart: null,
    });

    socket.join(roomId);
    socket.emit('room_joined', { room: sanitizeRoom(room) });
    io.to(roomId).emit('room_updated', sanitizeRoom(room));
    io.emit('rooms_updated', publicRoomList());
    console.log(`${user.username} joined room ${roomId}`);
  });

  // ── Set Timer Mode ────────────────────────────────────────────────────────────
  socket.on('set_timer_mode', ({ roomId, mode }) => {
    const room = rooms[roomId];
    if (!room) return;
    const player = room.players.find(p => p.socketId === socket.id);
    if (player) { player.timerMode = mode; io.to(roomId).emit('room_updated', sanitizeRoom(room)); }
  });

  // ── Player Ready / Start Race ─────────────────────────────────────────────────
  socket.on('player_ready', ({ roomId }) => {
    const room = rooms[roomId];
    if (!room || room.phase !== 'waiting') return;
    if (room.players.length < 2) return socket.emit('error', { msg: 'Waiting for opponent to join' });

    const player = room.players.find(p => p.socketId === socket.id);
    if (player) player.status = 'ready';

    const allReady = room.players.every(p => p.status === 'ready');
    if (allReady) {
      // Generate fresh scramble
      room.scramble = generateScramble(room.event);
      room.phase = 'countdown';
      room.players.forEach(p => { p.status = 'countdown'; p.time = null; p.dnf = false; p.plusTwo = false; });

      io.to(roomId).emit('race_countdown', { scramble: room.scramble });

      // Countdown: 3s then start
      let count = 3;
      const tick = setInterval(() => {
        io.to(roomId).emit('countdown_tick', { count });
        count--;
        if (count < 0) {
          clearInterval(tick);
          if (room.raceType === 'H2H') {
            room.phase = 'h2h';
            room.h2hTurn = 1;
            room.h2hPhase = 'p1_inspect';
            room.players.forEach(p => { p.status = 'waiting'; });
            room.players[0].status = 'inspecting';
            room.players[0].inspectionStart = Date.now();
            io.to(roomId).emit('h2h_turn_start', { turn: 1, phase: 'inspect', room: sanitizeRoom(room) });
          } else {
            room.phase = 'inspecting';
            room.players.forEach(p => { p.status = 'inspecting'; p.inspectionStart = Date.now(); });
            io.to(roomId).emit('race_start', { scramble: room.scramble, phase: 'inspecting' });
          }
        }
      }, 1000);
    } else {
      io.to(roomId).emit('room_updated', sanitizeRoom(room));
    }
  });

  // ── Inspection Done → Start Solve ─────────────────────────────────────────────
  socket.on('inspection_done', ({ roomId }) => {
    const room = rooms[roomId];
    if (!room) return;
    const player = room.players.find(p => p.socketId === socket.id);
    if (!player) return;

    const inspDuration = Date.now() - player.inspectionStart;
    if (inspDuration > 17000) { player.dnf = true; player.time = 0; }
    else if (inspDuration > 15000) player.plusTwo = true;

    player.status = 'solving';
    player.solveStart = Date.now();

    if (room.raceType === 'H2H') {
      // Only the active player can proceed
      const activeIdx = room.h2hTurn - 1;
      if (room.players[activeIdx].socketId !== socket.id) return;
      room.h2hPhase = room.h2hTurn === 1 ? 'p1_solve' : 'p2_solve';
      io.to(roomId).emit('h2h_phase_update', { phase: room.h2hPhase, room: sanitizeRoom(room) });
    } else {
      io.to(roomId).emit('room_updated', sanitizeRoom(room));
    }
  });

  // ── Submit Time ───────────────────────────────────────────────────────────────
  socket.on('submit_time', ({ roomId, time, dnf, plusTwo, timerMode }) => {
    const room = rooms[roomId];
    if (!room) return;
    const player = room.players.find(p => p.socketId === socket.id);
    if (!player) return;

    // Server-side validation
    if (timerMode === 'manual') {
      // Validate that time is a plausible number (> 0, < 10 minutes)
      if (typeof time !== 'number' || time <= 0 || time > 600000) {
        return socket.emit('error', { msg: 'Invalid time submitted' });
      }
      // Check inspection penalty
      if (player.inspectionStart) {
        const inspDuration = Date.now() - player.inspectionStart;
        if (inspDuration > 17000) { dnf = true; }
        else if (inspDuration > 15000) { plusTwo = true; }
      }
    }

    player.time    = time;
    player.dnf     = dnf || false;
    player.plusTwo = plusTwo || false;
    player.status  = 'finished';

    if (room.raceType === 'H2H') {
      const activeIdx = room.h2hTurn - 1;
      if (room.players[activeIdx].socketId !== socket.id) return;

      io.to(roomId).emit('h2h_player_finished', {
        turn: room.h2hTurn,
        username: player.username,
        time: player.time, dnf: player.dnf, plusTwo: player.plusTwo
      });

      if (room.h2hTurn === 1 && room.players.length === 2) {
        // Switch to player 2
        room.h2hTurn = 2;
        room.h2hPhase = 'p2_inspect';
        room.players[1].status = 'inspecting';
        room.players[1].inspectionStart = Date.now();
        io.to(roomId).emit('h2h_turn_start', { turn: 2, phase: 'inspect', room: sanitizeRoom(room) });
      } else {
        // Both done
        room.phase = 'result';
        finishMatch(room);
      }
    } else {
      // Simultaneous — check if both finished
      const allDone = room.players.every(p => p.status === 'finished');
      if (allDone) {
        room.phase = 'result';
        finishMatch(room);
      } else {
        io.to(roomId).emit('room_updated', sanitizeRoom(room));
      }
    }
  });

  // ── Chat ──────────────────────────────────────────────────────────────────────
  socket.on('chat_message', ({ roomId, username, text }) => {
    if (!text || text.length > 200) return;
    const msg = { username, text, ts: Date.now() };
    if (rooms[roomId]) rooms[roomId].chat.push(msg);
    io.to(roomId).emit('chat_message', msg);
  });

  // ── Rematch ───────────────────────────────────────────────────────────────────
  socket.on('vote_rematch', ({ roomId }) => {
    const room = rooms[roomId];
    if (!room) return;
    if (!room.rematchVotes.includes(socket.id)) room.rematchVotes.push(socket.id);
    if (room.rematchVotes.length >= 2) {
      room.phase = 'waiting';
      room.scramble = generateScramble(room.event);
      room.rematchVotes = [];
      room.h2hTurn = 1; room.h2hPhase = 'p1_inspect';
      room.players.forEach(p => { p.status = 'waiting'; p.time = null; p.dnf = false; p.plusTwo = false; p.inspectionStart = null; p.solveStart = null; });
      io.to(roomId).emit('rematch_start', { room: sanitizeRoom(room) });
    } else {
      io.to(roomId).emit('rematch_vote', { count: room.rematchVotes.length });
    }
  });

  // ── Disconnect ────────────────────────────────────────────────────────────────
  socket.on('disconnect', () => {
    console.log(`🔌 Disconnected: ${socket.id}`);
    if (!currentRoomId || !rooms[currentRoomId]) return;
    const room = rooms[currentRoomId];
    room.players = room.players.filter(p => p.socketId !== socket.id);

    if (room.players.length === 0) {
      delete rooms[currentRoomId];
      console.log(`Room ${currentRoomId} deleted (empty)`);
    } else {
      room.phase = 'waiting';
      room.players.forEach(p => { p.status = 'waiting'; p.time = null; });
      io.to(currentRoomId).emit('opponent_disconnected', { room: sanitizeRoom(room) });
    }
    io.emit('rooms_updated', publicRoomList());
  });

  // ─── Helpers ─────────────────────────────────────────────────────────────────
  function finishMatch(room) {
    const p1 = room.players[0], p2 = room.players[1];
    if (!p1 || !p2) return;

    const t1 = getEffectiveTime(p1.time, p1.plusTwo, p1.dnf);
    const t2 = getEffectiveTime(p2.time, p2.plusTwo, p2.dnf);
    const winner = t1 < t2 ? p1.username : p2.username;
    const loser  = t1 < t2 ? p2.username : p1.username;
    let eloChange = 0;

    if (room.mode === 'RANKED') {
      const winnerElo = t1 < t2 ? p1.elo : p2.elo;
      const loserElo  = t1 < t2 ? p2.elo : p1.elo;
      eloChange = calcElo(winnerElo, loserElo);
      if (t1 < t2) { p1.elo += eloChange; p2.elo -= eloChange; }
      else { p2.elo += eloChange; p1.elo -= eloChange; }
    }

    io.to(room.id).emit('match_result', {
      winner, loser, eloChange,
      players: room.players.map(p => ({
        username: p.username, time: p.time, dnf: p.dnf, plusTwo: p.plusTwo, elo: p.elo
      }))
    });

    saveMatch(room);
    io.emit('rooms_updated', publicRoomList());
  }
});

// ─── Helpers ──────────────────────────────────────────────────────────────────
function sanitizeRoom(room) {
  return {
    id: room.id, name: room.name, event: room.event,
    mode: room.mode, raceType: room.raceType, host: room.host,
    scramble: room.scramble, phase: room.phase,
    h2hTurn: room.h2hTurn, h2hPhase: room.h2hPhase,
    players: room.players.map(p => ({
      id: p.id, username: p.username, status: p.status,
      elo: p.elo, time: p.time, dnf: p.dnf, plusTwo: p.plusTwo, timerMode: p.timerMode
    })),
    chat: room.chat.slice(-50)
  };
}

function publicRoomList() {
  return Object.values(rooms).map(r => ({
    id: r.id, name: r.name, event: r.event, mode: r.mode,
    raceType: r.raceType, playerCount: r.players.length,
    capacity: 2, host: r.host, live: r.phase !== 'waiting'
  }));
}

// ─── Start Server ─────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 4000;
server.listen(PORT, () => console.log(`🚀 CubeRace server running on port ${PORT}`));
