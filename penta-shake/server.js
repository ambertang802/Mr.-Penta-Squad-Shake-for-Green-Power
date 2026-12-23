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

// 唔用 public 資料夾：play.html / screen.html 直接放喺根目錄（同 server.js 同一層）
app.get(['/play', '/play.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'play.html'));
});
app.get(['/screen', '/screen.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'screen.html'));
});
app.get('/mr-penta.png', (req, res) => {
  res.sendFile(path.join(__dirname, 'mr-penta.png'));
});
app.get('/mr-penta-sit.png', (req, res) => {
  const sit = path.join(__dirname, 'mr-penta-sit.png');
  res.sendFile(require('fs').existsSync(sit) ? sit : path.join(__dirname, 'mr-penta.png'));
});
app.get('/shake.mp4', (req, res) => {
  res.sendFile(path.join(__dirname, 'shake.mp4'));
});

// 主網址入口（中英雙語對照）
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
      <h2 style="margin-bottom:6px;">⚡ Penta 特工：綠色發電大賽 ⚡</h2>
      <div style="color:#ffeb3b;font-weight:bold;margin-bottom:32px;letter-spacing:0.05em;">Agent Penta: Shake for Green Power</div>
      <p>
        <a href="/screen.html" style="display:inline-block;padding:15px 28px;background:#2e7d32;color:#fff;text-decoration:none;border-radius:10px;font-weight:bold;margin:8px;min-width:230px;box-sizing:border-box;">
          🖥️ 開啟大螢幕<br><span style="font-size:0.9rem;font-weight:normal;">Open Big Screen</span>
        </a>
      </p>
      <p>
        <a href="/play.html" style="display:inline-block;padding:15px 28px;background:#ffca28;color:#333;text-decoration:none;border-radius:10px;font-weight:bold;margin:8px;min-width:230px;box-sizing:border-box;">
          📱 進入手機版<br><span style="font-size:0.9rem;font-weight:normal;">Join on Mobile</span>
        </a>
      </p>
    </body>
    </html>
  `);
});

const ADMIN_PIN = process.env.ADMIN_PIN || '8888'; // 大螢幕控制密碼
const AUTH_ERR_MSG = '管理員 PIN 碼錯誤！\nInvalid Admin PIN!';
const GAME_DURATION = 60;
const TARGET_PER_PLAYER = 400; // 全場總發電量目標：每位玩家平均 400⚡，按已加入人數自動計

let gameState = 'waiting'; // waiting | countdown | playing | finished
let timeLeft = GAME_DURATION;
let gameStartTime = 0;
let acceptShakesUntil = 0;
let players = {}; // { playerId: { id, name, score } }
let socketToPlayer = {}; // { socketId: playerId }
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

// 排行榜連埋全場總分一齊 send 畀大螢幕（只 send 畀 screens，唔 broadcast 畀手機）
function emitLeaderboard(event) {
  io.to('screens').emit(event, {
    // 比賽中只 send 頭 10 名；最終排行榜 send 晒所有人，撳「睇完整排行榜」先真係完整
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
  // 大螢幕專用頻道（只有大螢幕會收到高頻排行榜更新）
  socket.on('register_screen', () => {
    socket.join('screens');
    socket.emit('state_update', {
      gameState,
      timeLeft,
      playerCount: getPlayerCount(),
      leaderboard: { top: gameState === 'finished' ? getTopPlayers(Infinity) : getTopPlayers(), total: getTotalScore(), target: getTotalTarget() }
    });
  });

  // 同事加入或斷線自動重連
  socket.on('join', ({ playerId, name } = {}) => {
    if (!playerId || typeof playerId !== 'string') return;
    const pid = playerId.slice(0, 64);
    const cleanName = String(name || '特工 Agent').trim().slice(0, 24) || '特工 Agent';

    if (!players[pid]) {
      players[pid] = { id: pid, name: cleanName, score: 0 };
    } else {
      players[pid].name = cleanName; // 重連時保留原有分數
    }

    socketToPlayer[socket.id] = pid;

    // 回傳當前遊戲狀態同分數（中途入或者鎖屏重連都即刻接得返）
    socket.emit('joined_ack', {
      gameState,
      timeLeft,
      score: players[pid].score,
      name: players[pid].name
    });

    io.to('screens').emit('player_count', getPlayerCount());
    emitLeaderboard('leaderboard');
  });

  // 接收打包好嘅搖一搖次數（每 250ms 一包）
  socket.on('shake_batch', (count) => {
    if (gameState !== 'playing' && Date.now() > acceptShakesUntil) return;
    const pid = socketToPlayer[socket.id];
    const player = pid && players[pid];
    if (!player) return;

    const add = Math.min(Math.max(0, Math.floor(Number(count) || 0)), 10);
    if (add === 0) return;

    // 伺服器端防外掛上限：每秒最多計 12 下（容許網絡延遲追分）
    const elapsedSec = Math.max(0.5, (Date.now() - gameStartTime) / 1000);
    const maxAllowedScore = Math.ceil(elapsedSec * 12) + 5;
    player.score = Math.min(player.score + add, maxAllowedScore);
  });

  // 大螢幕：開始遊戲（需驗證 PIN），先倒數 5、4、3、2、1 先正式計時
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
        io.emit('time_left', timeLeft); // 手機都要知最後 5 秒
        if (timeLeft <= 0) {
          clearInterval(timerInterval);
          clearInterval(broadcastInterval);
          gameState = 'finished';
          acceptShakesUntil = Date.now() + 1000;
          io.emit('game_over');
          // 預留 1.1 秒收埋最後一包手機訊號先鎖定最終排名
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

  // 大螢幕：重設分數（保留已登入同事，方便試玩完正式開始）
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
      leaderboard: { top: getTopPlayers(), total: 0, target: getTotalTarget() }
    });
  });

  // 大螢幕：徹底清空名單（彩排完清走測試帳號用）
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
    // 注意：唔好喺度刪除 players[pid]，等鎖屏重連嘅同事可以保住分數！
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
