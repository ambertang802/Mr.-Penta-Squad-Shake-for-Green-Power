// Mr. Penta 380 人壓測 v2
// 用法：
//   npm install socket.io-client
//   node loadtest.js
// 見到「而家去大螢幕撳開始」之後，即刻去 screen.html 輸入 PIN 撳「開始發電」。
// 唔撳開始嘅話，server 會直接丟棄所有 shake_batch，測唔到正式比賽嗰段。
// 試完記得喺大螢幕撳「清空名單」，清走 TEST0–TEST379。

const { io } = require('socket.io-client');

const URL = process.env.URL || 'https://mr-penta-squad-shake-for-green-power-1.onrender.com';
const N = Number(process.env.N || 380);
const SHAKE_SEC = Number(process.env.SHAKE_SEC || 35); // 預留幾秒俾你撳開始，之後覆蓋足 30 秒比賽
const JOIN_TIMEOUT_MS = Number(process.env.JOIN_TIMEOUT_MS || 60000);

let connected = 0, joined = 0, disconnected = 0, errors = 0, batchesSent = 0;
const joinLatencies = [];
const start = Date.now();
const sockets = [];

// 大螢幕模擬：收排行榜廣播，量度有冇斷續
const screen = { leaderboardMsgs: 0, maxGapMs: 0, lastAt: 0, gameStarted: false, gameOver: false, finalTop: null };
const screenSocket = io(URL, { transports: ['websocket'], reconnection: false, timeout: 20000 });
screenSocket.on('connect', () => screenSocket.emit('register_screen'));
screenSocket.on('leaderboard', () => {
  const now = Date.now();
  if (screen.lastAt) screen.maxGapMs = Math.max(screen.maxGapMs, now - screen.lastAt);
  screen.lastAt = now;
  screen.leaderboardMsgs++;
});
screenSocket.on('game_started', () => { screen.gameStarted = true; });
screenSocket.on('game_over', () => { screen.gameOver = true; });
screenSocket.on('final_leaderboard', (top) => { screen.finalTop = top; });

for (let i = 0; i < N; i++) {
  const t0 = Date.now();
  const s = io(URL, { transports: ['websocket'], reconnection: false, timeout: 20000 });
  sockets.push(s);
  s.on('connect', () => {
    connected++;
    s.emit('join', { playerId: 'loadtest_' + i + '_' + start, name: 'TEST' + i });
  });
  s.on('joined_ack', () => {
    joined++;
    joinLatencies.push(Date.now() - t0);
    if (joined % 50 === 0 || joined === N) {
      console.log(`joined ${joined}/${N}（${((Date.now() - start) / 1000).toFixed(1)}s）`);
    }
  });
  s.on('disconnect', () => { disconnected++; });
  s.on('connect_error', (e) => { errors++; console.log('connect_error', i, e.message); });
}

function beginShaking(reason) {
  console.log(`\n${reason}`);
  console.log('>>> 而家去大螢幕（screen.html）輸入 PIN，撳「開始發電」 <<<');
  console.log(`>>> 之後唔使做任何嘢，等 ${SHAKE_SEC} 秒出報告 <<<\n`);
  const iv = setInterval(() => {
    for (const s of sockets) {
      if (s.connected) { s.emit('shake_batch', 3); batchesSent++; }
    }
  }, 250);
  setTimeout(() => {
    clearInterval(iv);
    // 等多 2 秒收 final_leaderboard
    setTimeout(report, 2000);
  }, SHAKE_SEC * 1000);
}

function report() {
  const sorted = [...joinLatencies].sort((a, b) => a - b);
  const pct = (p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null;
  console.log(JSON.stringify({
    total: N, connected, joined, errors, disconnected, batchesSent,
    joinLatencyMs: { min: sorted[0] ?? null, median: pct(0.5), p95: pct(0.95), max: sorted[sorted.length - 1] ?? null },
    stillConnectedAtEnd: sockets.filter(s => s.connected).length,
    screen: {
      leaderboardMsgs: screen.leaderboardMsgs,
      leaderboardMaxGapMs: screen.maxGapMs,
      gameStartedSeen: screen.gameStarted,
      gameOverSeen: screen.gameOver,
      finalLeaderboardSeen: screen.finalTop !== null,
      finalTop3: screen.finalTop ? screen.finalTop.slice(0, 3) : null,
    },
    totalElapsedSec: ((Date.now() - start) / 1000).toFixed(1),
  }, null, 2));
  if (!screen.gameStarted) {
    console.log('\n注意：冇收到 game_started，即係比賽冇正式開始過，今次只測咗連線，shake 全部被 server 丟棄。要重跑一次，見到提示即刻撳開始。');
  }
  console.log('\n試完記得喺大螢幕撳「清空名單」。');
  sockets.forEach(s => s.close());
  screenSocket.close();
  process.exit(0);
}

// 全部 join 晒就開始搖；等太耐就照開始，並喺報告睇得出 join 唔齊
const waiter = setInterval(() => {
  if (joined === N) {
    clearInterval(waiter);
    beginShaking(`全部 ${N} 人 join 晒，用咗 ${((Date.now() - start) / 1000).toFixed(1)} 秒。`);
  } else if (Date.now() - start > JOIN_TIMEOUT_MS) {
    clearInterval(waiter);
    beginShaking(`等咗 ${JOIN_TIMEOUT_MS / 1000} 秒都只係 join 到 ${joined}/${N}（errors=${errors}），照開始搖，報告會睇得出邊度出事。`);
  }
}, 200);
