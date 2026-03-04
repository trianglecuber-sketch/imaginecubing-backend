const mongoose = require('mongoose');

// ─── User Schema ──────────────────────────────────────────────────────────────
const userSchema = new mongoose.Schema({
  username:  { type: String, required: true, unique: true, trim: true, minlength: 3, maxlength: 20 },
  email:     { type: String, required: true, unique: true, lowercase: true },
  password:  { type: String, required: true },
  wcaId:     { type: String, default: '' },
  elo:       { type: Number, default: 1200 },
  wins:      { type: Number, default: 0 },
  losses:    { type: Number, default: 0 },
  pbs: {
    '3x3': { type: Number, default: null },
    '2x2': { type: Number, default: null },
    '4x4': { type: Number, default: null },
    '5x5': { type: Number, default: null },
    'OH':  { type: Number, default: null },
  },
  createdAt: { type: Date, default: Date.now }
});

// ─── Match Schema ─────────────────────────────────────────────────────────────
const matchSchema = new mongoose.Schema({
  roomId:     String,
  roomName:   String,
  event:      String,
  mode:       { type: String, enum: ['CASUAL', 'RANKED'] },
  raceType:   { type: String, enum: ['SIMULTANEOUS', 'H2H'], default: 'SIMULTANEOUS' },
  scramble:   String,
  player1:    { userId: String, username: String, time: Number, dnf: Boolean, plusTwo: Boolean, elo: Number },
  player2:    { userId: String, username: String, time: Number, dnf: Boolean, plusTwo: Boolean, elo: Number },
  winner:     String,
  eloChange:  Number,
  playedAt:   { type: Date, default: Date.now }
});

const User  = mongoose.model('User',  userSchema);
const Match = mongoose.model('Match', matchSchema);

module.exports = { User, Match };
