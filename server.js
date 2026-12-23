const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 10000,
  pingTimeout: 10000
});

// 零資料夾結構：所有檔案放喺根目錄（同 server.js 同一層）
app.get(['/play', '/play.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'play.html'));
});
app.get(['/screen', '/screen.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'screen.html'));
});
app.get('/mr-penta.png', (req, res) => {
  res.sendFile(path.join(__dirname, 'mr-penta.png'), (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});
app.get('/mr-penta-sit.png', (req, res) => {
  res.sendFile(path.join(__dirname, 'mr-penta-sit.png'), (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});

app.get('/', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="zh-HK">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Penta 特工：綠色發電大賽 | Agent Penta: Shake for Green Power</title>
    </head>
    <body style="font-family:sans-serif;text-align:center;padding:50px 20px;background:linear-gradient(#0b1e3a,#123524);color:#fff;min-height:100vh;box-sizing:border-box;margin:0;">
      <h2 style="margin:6px 0;">⚡ Penta 特工：綠色發電大賽 ⚡</h2>
      <div style="color:#ffeb3b;font-weight:bold;margin-bottom:32px;letter-spacing:0.05em;">Agent Penta: Shake for Green Power</div>
      <p>
        <a href="/screen.html" style="display:inline-block;padding:15px 28px;background:#2e7d32;color:#fff;text-decoration:none;border-radius:10px;font-weight:bold;margin:8px;min-width:230px;">
          🖥️ 開啟大螢幕<br><span style="font-size:0.9rem;font-weight:normal;">Open Big Screen</span>
        </a>
      </p>
      <p>
        <a href="/play.html" style="display:inline-block;padding:15px 28px;background:#ffca28;color:#333;text-decoration:none;border-radius:10px;font-weight:bold;margin:8px;min-width:230px;">
          📱 進入手機版<br><span style="font-size:0.9rem;font-weight:normal;">Join on Mobile</span>
        </a>
      </p>
    </body>
    </html>
  `);
});

const ADMIN_PIN = process.env.ADMIN_PIN || '8888';
const AUTH_ERR_MSG = '管理員 PIN 碼錯誤！\nInvalid Admin PIN!';
const GAME_DURATION = 60;
const TARGET_PER_PLAYER = 400;

let gameState = 'waiting';
let timeLeft = GAME_DURATION;
let gameStartTime = 0;
let acceptShakesUntil = 0;
let players = {};
let socketToPlayer = {};
let timerInterval = null;
let broadcastInterval = null;
let countdownInterval = null;

function getTopPlayers(limit = 10) {
  return Object.values(players)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function getPlayerCount() {
  return Object.keys(players).length;
}

function getTotalTarget() {
  return Math.max(10000, getPlayerCount() * TARGET_PER_PLAYER);
}

function getTotalScore() {
  return Object.values(players).reduce((sum, p) => sum + p.score, 0);
}

function emitLeaderboard(event) {
  io.to('screens').emit(event, {
    top: event === 'final_leaderboard' ? getTopPlayers(Infinity) : getTopPlayers(),
    total: getTotalScore(),
    target: getTotalTarget()
  });
}

function clearAllTimers() {
  clearInterval(timerInterval);
  clearInterval(broadcastInterval);
  clearInterval(countdownInterval);
}

io.on('connection', (socket) => {
  socket.on('register_screen', () => {
    socket.join('screens');
    socket.emit('state_update', {
      gameState,
      timeLeft,
      playerCount: getPlayerCount(),
      leaderboard: { top: getTopPlayers(), total: getTotalScore(), target: getTotalTarget() }
    });
  });

  socket.on('join', ({ playerId, name } = {}) => {
    if (!playerId || typeof playerId !== 'string') return;
    const pid = playerId.slice(0, 64);
    const cleanName = String(name || '特工 Agent').trim().slice(0, 24) || '特工 Agent';

    if (!players[pid]) {
      players[pid] = { id: pid, name: cleanName, score: 0 };
    } else {
      players[pid].name = cleanName;
    }

    socketToPlayer[socket.id] = pid;

    socket.emit('joined_ack', {
      gameState,
      timeLeft,
      score: players[pid].score,
      name: players[pid].name
    });

    io.to('screens').emit('player_count', getPlayerCount());
  });

  socket.on('shake_batch', (count) => {
    if (gameState !== 'playing' && Date.now() > acceptShakesUntil) return;
    const pid = socketToPlayer[socket.id];
    const player = pid && players[pid];
    if (!player) return;

    const add = Math.min(Math.max(0, Math.floor(Number(count) || 0)), 10);
    if (add === 0) return;

    const elapsedSec = Math.max(0.5, (Date.now() - gameStartTime) / 1000);
    const maxAllowedScore = Math.ceil(elapsedSec * 12) + 5;
    player.score = Math.min(player.score + add, maxAllowedScore);
  });

  socket.on('start_game', (pin) => {
    if (pin !== ADMIN_PIN) return socket.emit('auth_error', AUTH_ERR_MSG);
    if (gameState === 'playing' || gameState === 'countdown') return;

    clearAllTimers();
    gameState = 'countdown';
    timeLeft = GAME_DURATION;
    Object.values(players).forEach((p) => { p.score = 0; });
    emitLeaderboard('leaderboard');

    let count = 5;
    io.emit('countdown', count);
    countdownInterval = setInterval(() => {
      count -= 1;
      if (count > 0) {
        io.emit('countdown', count);
        return;
      }
      clearInterval(countdownInterval);
      gameState = 'playing';
      gameStartTime = Date.now();
      io.emit('game_started', { timeLeft });
      emitLeaderboard('leaderboard');

      timerInterval = setInterval(() => {
        timeLeft -= 1;
        io.to('screens').emit('timer', timeLeft);
        io.emit('time_left', timeLeft);
        if (timeLeft <= 0) {
          clearInterval(timerInterval);
          clearInterval(broadcastInterval);
          gameState = 'finished';
          acceptShakesUntil = Date.now() + 1000;
          io.emit('game_over');
          setTimeout(() => {
            emitLeaderboard('final_leaderboard');
          }, 1100);
        }
      }, 1000);

      broadcastInterval = setInterval(() => {
        emitLeaderboard('leaderboard');
      }, 250);
    }, 1000);
  });

  socket.on('reset_game', (pin) => {
    if (pin !== ADMIN_PIN) return socket.emit('auth_error', AUTH_ERR_MSG);
    clearAllTimers();
    gameState = 'waiting';
    timeLeft = GAME_DURATION;
    Object.values(players).forEach((p) => { p.score = 0; });

    io.emit('game_reset');
    io.to('screens').emit('state_update', {
      gameState,
      timeLeft,
      playerCount: getPlayerCount(),
      leaderboard: { top: [], total: 0, target: getTotalTarget() }
    });
  });

  socket.on('clear_players', (pin) => {
    if (pin !== ADMIN_PIN) return socket.emit('auth_error', AUTH_ERR_MSG);
    clearAllTimers();
    gameState = 'waiting';
    timeLeft = GAME_DURATION;
    players = {};
    socketToPlayer = {};
    io.emit('force_rejoin');
    io.to('screens').emit('state_update', {
      gameState,
      timeLeft,
      playerCount: 0,
      leaderboard: { top: [], total: 0, target: getTotalTarget() }
    });
  });

  socket.on('disconnect', () => {
    delete socketToPlayer[socket.id];
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
