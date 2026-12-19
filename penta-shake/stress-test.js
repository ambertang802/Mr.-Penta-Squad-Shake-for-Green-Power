const { io } = require('socket.io-client');

const URL = process.env.URL || 'http://localhost:3000';
const BOT_COUNT = Number(process.env.BOTS) || 380;
let connected = 0;

console.log(`🚀 派出 ${BOT_COUNT} 個模擬特工連線至 ${URL} ...`);

for (let i = 1; i <= BOT_COUNT; i++) {
  setTimeout(() => {
    const socket = io(URL, { forceNew: true });
    const playerId = `bot_${i}`;
    const name = `測試特工#${String(i).padStart(3, '0')}`;
    const power = 0.8 + Math.random() * 2.5; // 模擬每人唔同搖動手速
    let playing = false;

    socket.on('connect', () => {
      connected++;
      if (connected % 30 === 0 || connected === BOT_COUNT) {
        console.log(`✅ 已就緒: ${connected}/${BOT_COUNT}`);
      }
      socket.emit('join', { playerId, name });
    });

    socket.on('joined_ack', (d) => { playing = d.gameState === 'playing'; });
    socket.on('game_started', () => { playing = true; });
    socket.on('game_over', () => { playing = false; });
    socket.on('game_reset', () => { playing = false; });
    socket.on('disconnect', () => { connected--; playing = false; });
    socket.on('force_rejoin', () => {
      socket.disconnect();
      if (i === BOT_COUNT) setTimeout(() => process.exit(0), 300);
    });

    setInterval(() => {
      if (!playing || !socket.connected) return;
      const shakes = Math.round(Math.random() * power);
      if (shakes > 0) socket.emit('shake_batch', shakes);
    }, 250);
  }, i * 15); // 每 15ms 入一個，約 2.3 秒入齊 150 人
}
