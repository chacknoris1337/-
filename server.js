const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const PORT = Number(process.env.PORT || 3000);
const clients = new Map();
const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); return res.end('ok'); }
  const file = path.join(__dirname, 'index.html');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
});
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
function send(ws, data) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); }
function roomPeers(room, except) { return [...clients].filter(([ws, p]) => ws !== except && p.room === room); }
wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'join') {
      const room = String(msg.room || 'default').replace(/[^\w-]/g, '').slice(0, 24) || 'default';
      const peer = { id: Math.random().toString(36).slice(2, 10), room, name: String(msg.name || 'Игрок').slice(0, 20), x: 0, y: 0, z: 0, yaw: 0 };
      clients.set(ws, peer);
      send(ws, { type: 'welcome', id: peer.id, players: roomPeers(room, ws).map(([, p]) => p) });
      for (const [other] of roomPeers(room, ws)) send(other, { type: 'joined', player: peer });
    } else if (msg.type === 'position' && clients.has(ws)) {
      const p = clients.get(ws);
      for (const k of ['x','y','z','yaw']) if (Number.isFinite(msg[k])) p[k] = Math.max(-100000, Math.min(100000, msg[k]));
      for (const [other] of roomPeers(p.room, ws)) send(other, { type: 'position', player: p });
    }
  });
  ws.on('close', () => { const p = clients.get(ws); if (p) for (const [other] of roomPeers(p.room, ws)) send(other, { type: 'left', id: p.id }); clients.delete(ws); });
});
server.listen(PORT, '0.0.0.0', () => console.log(`VoxelCraft listening on ${PORT}`));
