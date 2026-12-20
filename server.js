const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const PORT = Number(process.env.PORT || 3000);
const clients = new Map();
const rooms = new Map();
function roomMembers(room) { return [...clients.values()].filter(p => p.room === room).length; }
function roomList() { return [...rooms.values()].map(r => ({ id:r.id, name:r.name, players:roomMembers(r.id) })).sort((a,b) => a.name.localeCompare(b.name)); }
function json(res, code, data) { res.writeHead(code, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); res.end(JSON.stringify(data)); }
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url.pathname === '/api/rooms' && req.method === 'GET') return json(res, 200, { rooms:roomList() });
  if (url.pathname === '/api/rooms' && req.method === 'POST') {
    let body = ''; req.on('data', chunk => { body += chunk; if (body.length > 2048) req.destroy(); });
    req.on('end', () => {
      let input; try { input = JSON.parse(body || '{}'); } catch { return json(res, 400, { error:'Некорректный JSON' }); }
      const name = String(input.name || '').trim().replace(/[<>]/g,'').slice(0,32);
      if (!name) return json(res, 400, { error:'Укажите название мира' });
      let id; do { id = Math.random().toString(36).slice(2,8).toUpperCase(); } while (rooms.has(id));
      const room = { id, name, createdAt:Date.now(), world:{ version:1, id, name, seed:String(Math.floor(Math.random()*2147483647)), mode:'survival', difficulty:'normal', type:'normal', time:.34, changes:{} } }; rooms.set(id, room);
      return json(res, 201, { room:{ id:room.id, name:room.name, seed:room.world.seed, players:0 } });
    }); return;
  }
  if (req.method !== 'GET' || !['/','/index.html'].includes(url.pathname)) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
});
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
function send(ws, data) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); }
function roomPeers(room, except) { return [...clients].filter(([ws, p]) => ws !== except && p.room === room); }
wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'join' && !clients.has(ws)) {
      const room = String(msg.room || '').toUpperCase();
      if (!rooms.has(room)) return send(ws, { type:'error', message:'Такого мира нет в списке серверов' });
      const peer = { id:Math.random().toString(36).slice(2,10), room, name:String(msg.name || 'Игрок').slice(0,20), x:0, y:0, z:0, yaw:0 };
      clients.set(ws, peer);
      send(ws, { type:'welcome', id:peer.id, room:rooms.get(room).name, world:rooms.get(room).world, players:roomPeers(room, ws).map(([,p]) => p) });
      for (const [other] of roomPeers(room, ws)) send(other, { type:'joined', player:peer });
    } else if (msg.type === 'position' && clients.has(ws)) {
      const p = clients.get(ws);
      for (const k of ['x','y','z','yaw']) if (Number.isFinite(msg[k])) p[k] = Math.max(-100000, Math.min(100000, msg[k]));
      for (const [other] of roomPeers(p.room, ws)) send(other, { type:'position', player:p });
    }
  });
  ws.on('close', () => { const p = clients.get(ws); if (p) for (const [other] of roomPeers(p.room, ws)) send(other, { type:'left', id:p.id }); clients.delete(ws); });
});
server.listen(PORT, '0.0.0.0', () => console.log(`VoxelCraft listening on ${PORT}`));
