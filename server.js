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

const ADMIN_PIN = process.env.ADMIN_PIN || '8888'; // 大螢幕控制密碼
const GAME_DURATION = 30;

// 主網址入口（避免出現 Cannot GET /）
app.get('/', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="zh-HK">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Mr. Penta 綠色發電大賽</title>
    </head>
    <body style="font-family:sans-serif;text-align:center;padding:50px 20px;background:#e8f5e9;color:#1b5e20;">
      <h2>⚡ Mr. Penta 綠色發電大賽 ⚡</h2>
      <p><a href="/screen.html" style="display:inline-block;padding:15px 28px;background:#2e7d32;color:#fff;text-decoration:none;border-radius:10px;font-weight:bold;margin:10px;">🖥️ 開啟大螢幕 (Screen)</a></p>
      <p><a href="/play.html" style="display:inline-block;padding:15px 28px;background:#ffca28;color:#333;text-decoration:none;border-radius:10px;font-weight:bold;margin:10px;">📱 進入手機版 (Play)</a></p>
    </body>
    </html>
  `);
});

// 直接讀取同一層嘅 HTML 同圖片（唔使 public 資料夾）
app.get(['/screen', '/screen.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'screen.html'));
});

app.get(['/play', '/play.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'play.html'));
});

app.get('/mr-penta.png', (req, res) => {
  res.sendFile(path.join(__dirname, 'mr-penta.png'), { maxAge: '1h' }, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});

let gameState = 'waiting'; // waiting | playing | finished
let timeLeft = GAME_DURATION;
let gameStartTime = 0;
let players = {}; // { playerId: { id, name, score } }
let socketToPlayer = {}; // { socketId: playerId }
let timerInterval = null;
let broadcastInterval = null;
let finalTimeout = null;

function getTopPlayers() {
  return Object.values(players)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
}

function getPlayerCount() {
  return Object.keys(players).length;
}

io.on('connection', (socket) => {
  // 大螢幕專用頻道
  socket.on('register_screen', () => {
    socket.join('screens');
    socket.emit('state_update', {
      gameState,
      timeLeft,
      playerCount: getPlayerCount(),
      leaderboard: getTopPlayers()
    });
  });

  // 同事加入或斷線自動重連
  socket.on('join', ({ playerId, name } = {}) => {
    if (!playerId || typeof playerId !== 'string') return;
    const pid = playerId.slice(0, 64);
    const cleanName = String(name || '匿名特工').trim().slice(0, 12) || '匿名特工';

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

  // 接收打包好嘅搖一搖次數（每 250ms 一包）
  socket.on('shake_batch', (count) => {
    if (gameState !== 'playing') return;
    const pid = socketToPlayer[socket.id];
    const player = pid && players[pid];
    if (!player) return;

    const add = Math.min(Math.max(0, Math.floor(Number(count) || 0)), 10);
    if (add === 0) return;

    const elapsedSec = Math.max(0.5, (Date.now() - gameStartTime) / 1000);
    const maxAllowedScore = Math.ceil(elapsedSec * 12) + 5;
    player.score = Math.min(player.score + add, maxAllowedScore);
  });

  // 大螢幕：開始遊戲
  socket.on('start_game', (pin) => {
    if (pin !== ADMIN_PIN) return socket.emit('auth_error', '管理員 PIN 碼錯誤！');
    if (gameState === 'playing') return;

    clearTimeout(finalTimeout);
    gameState = 'playing';
    timeLeft = GAME_DURATION;
    gameStartTime = Date.now();
    Object.values(players).forEach((p) => { p.score = 0; });

    io.emit('game_started', { timeLeft });
    io.to('screens').emit('leaderboard', getTopPlayers());

    timerInterval = setInterval(() => {
      timeLeft -= 1;
      io.to('screens').emit('timer', timeLeft);
      if (timeLeft <= 0) {
        clearInterval(timerInterval);
        clearInterval(broadcastInterval);
        gameState = 'finished';
        io.emit('game_over');
        finalTimeout = setTimeout(() => {
          io.to('screens').emit('final_leaderboard', getTopPlayers());
        }, 300);
      }
    }, 1000);

    broadcastInterval = setInterval(() => {
      io.to('screens').emit('leaderboard', getTopPlayers());
    }, 250);
  });

  // 大螢幕：重設分數
  socket.on('reset_game', (pin) => {
    if (pin !== ADMIN_PIN) return socket.emit('auth_error', '管理員 PIN 碼錯誤！');
    clearInterval(timerInterval);
    clearInterval(broadcastInterval);
    clearTimeout(finalTimeout);
    gameState = 'waiting';
    timeLeft = GAME_DURATION;
    Object.values(players).forEach((p) => { p.score = 0; });

    io.emit('game_reset');
    io.to('screens').emit('state_update', {
      gameState,
      timeLeft,
      playerCount: getPlayerCount(),
      leaderboard: []
    });
  });

  // 大螢幕：清空名單
  socket.on('clear_players', (pin) => {
    if (pin !== ADMIN_PIN) return socket.emit('auth_error', '管理員 PIN 碼錯誤！');
    clearInterval(timerInterval);
    clearInterval(broadcastInterval);
    clearTimeout(finalTimeout);
    gameState = 'waiting';
    timeLeft = GAME_DURATION;
    players = {};
    socketToPlayer = {};
    io.emit('force_rejoin');
    io.to('screens').emit('state_update', {
      gameState,
      timeLeft,
      playerCount: 0,
      leaderboard: []
    });
  });

  socket.on('disconnect', () => {
    delete socketToPlayer[socket.id];
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
