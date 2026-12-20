const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const PORT = Number(process.env.PORT || 3000);
const MAX_ROOMS = 1000;
const MAX_EDITS_PER_ROOM = 50000;
const MAX_TOTAL_EDITS = 500000;
const MAX_BLOCK_ID = 104;
const clients = new Map();
const rooms = new Map();
let pool = null;
let totalStoredEdits = 0;

function roomMembers(room) {
  let count = 0;
  for (const peer of clients.values()) if (peer.room === room) count++;
  return count;
}
function roomList() {
  return [...rooms.values()].map(r => ({ id:r.id, name:r.name, players:roomMembers(r.id) }))
    .sort((a,b) => a.name.localeCompare(b.name));
}
function json(res, code, data) {
  res.writeHead(code, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
  res.end(JSON.stringify(data));
}
function makeRoom({ id, name, seed, createdAt=Date.now(), changes={}, changesLoaded=true }) {
  const world = { version:1, id, name, seed:String(seed), mode:'survival', difficulty:'normal', type:'normal', time:.34, changes };
  return { id, name, createdAt, changes, changesLoaded, changesPromise:null, editKeys:new Set(), world };
}

async function initPersistence() {
  if (!process.env.DATABASE_URL) {
    console.warn('DATABASE_URL is not configured; multiplayer rooms and edits are temporary in process memory.');
    return;
  }
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString:process.env.DATABASE_URL,
    max:5,
    idleTimeoutMillis:30000,
    connectionTimeoutMillis:10000,
    ssl:process.env.PGSSLMODE === 'require' ? { rejectUnauthorized:false } : undefined
  });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS voxelcraft_rooms (
      id VARCHAR(24) PRIMARY KEY,
      name VARCHAR(32) NOT NULL,
      seed TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      mode VARCHAR(16) NOT NULL DEFAULT 'survival',
      difficulty VARCHAR(16) NOT NULL DEFAULT 'normal',
      world_type VARCHAR(16) NOT NULL DEFAULT 'normal'
    );
    CREATE TABLE IF NOT EXISTS voxelcraft_block_changes (
      room_id VARCHAR(24) NOT NULL REFERENCES voxelcraft_rooms(id) ON DELETE CASCADE,
      chunk_key VARCHAR(48) NOT NULL,
      block_index INTEGER NOT NULL CHECK (block_index >= 0 AND block_index < 32768),
      block_id SMALLINT NOT NULL CHECK (block_id >= 0 AND block_id <= 104),
      PRIMARY KEY (room_id, chunk_key, block_index)
    );
  `);
  const result = await pool.query('SELECT id, name, seed, created_at, mode, difficulty, world_type FROM voxelcraft_rooms ORDER BY created_at');
  for (const row of result.rows) {
    const room = makeRoom({ id:row.id, name:row.name, seed:row.seed, createdAt:new Date(row.created_at).getTime(), changes:{}, changesLoaded:false });
    room.world.mode = row.mode;
    room.world.difficulty = row.difficulty;
    room.world.type = row.world_type;
    rooms.set(room.id, room);
  }
  const edits = await pool.query('SELECT COUNT(*)::bigint AS count FROM voxelcraft_block_changes');
  totalStoredEdits = Number(edits.rows[0].count);
  console.log(`PostgreSQL persistence enabled; restored ${rooms.size} rooms and ${totalStoredEdits} edits.`);
}

async function loadRoomChanges(room) {
  if (room.changesLoaded) return;
  if (room.changesPromise) return room.changesPromise;
  room.changesPromise = (async () => {
    const result = await pool.query(
      'SELECT chunk_key, block_index, block_id FROM voxelcraft_block_changes WHERE room_id = $1',
      [room.id]
    );
    for (const row of result.rows) {
      if (!room.changes[row.chunk_key]) room.changes[row.chunk_key] = {};
      room.changes[row.chunk_key][row.block_index] = row.block_id;
      room.editKeys.add(`${row.chunk_key}:${row.block_index}`);
    }
    room.changesLoaded = true;
  })();
  try { await room.changesPromise; }
  finally { room.changesPromise = null; }
}

async function persistRoom(room) {
  if (!pool) return;
  await pool.query(
    'INSERT INTO voxelcraft_rooms (id,name,seed,mode,difficulty,world_type) VALUES ($1,$2,$3,$4,$5,$6)',
    [room.id, room.name, room.world.seed, room.world.mode, room.world.difficulty, room.world.type]
  );
}
async function persistBlock(room, chunk, index, id) {
  if (!pool) return;
  await pool.query(
    `INSERT INTO voxelcraft_block_changes (room_id,chunk_key,block_index,block_id)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (room_id,chunk_key,block_index) DO UPDATE SET block_id=EXCLUDED.block_id`,
    [room.id, chunk, index, id]
  );
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url.pathname === '/api/rooms' && req.method === 'GET') return json(res, 200, { rooms:roomList() });
  if (url.pathname === '/api/rooms' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 2048) { res.writeHead(413); res.end('Payload too large'); req.destroy(); }
    });
    req.on('end', async () => {
      let input;
      try { input = JSON.parse(body || '{}'); }
      catch { return json(res, 400, { error:'Некорректный JSON' }); }
      const name = String(input.name || '').trim().replace(/[<>]/g,'').slice(0,32);
      if (!name) return json(res, 400, { error:'Укажите название мира' });
      if (rooms.size >= MAX_ROOMS) return json(res, 503, { error:'Достигнут лимит комнат сервера' });
      let id;
      do { id = Math.random().toString(36).slice(2,8).toUpperCase(); } while (rooms.has(id));
      const room = makeRoom({ id, name, seed:String(Math.floor(Math.random()*2147483647)) });
      try {
        await persistRoom(room);
        rooms.set(id, room);
        return json(res, 201, { room:{ id:room.id, name:room.name, seed:room.world.seed, players:0 } });
      } catch (error) {
        console.error('Could not persist room:', error.message);
        return json(res, 503, { error:'Не удалось сохранить сервер. Проверьте подключение хранилища.' });
      }
    });
    return;
  }
  if (req.method !== 'GET' || !['/','/index.html'].includes(url.pathname)) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-cache' });
  fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
});

const wss = new WebSocketServer({ server, path:'/ws', maxPayload:4096 });
function send(ws, data) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); }
function roomPeers(room, except) { return [...clients].filter(([ws,p]) => ws !== except && p.room === room); }

async function onMessage(ws, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (msg.type === 'join' && !clients.has(ws)) {
    const roomId = String(msg.room || '').toUpperCase();
    const room = rooms.get(roomId);
    if (!room) return send(ws, { type:'error', message:'Такого мира нет в списке серверов' });
    try { await loadRoomChanges(room); }
    catch (error) {
      console.error('Could not load room changes:', error.message);
      return send(ws, { type:'error', message:'Не удалось загрузить сохранённый мир' });
    }
    const peer = { id:Math.random().toString(36).slice(2,10), room:roomId, name:String(msg.name || 'Игрок').slice(0,20), x:0, y:0, z:0, yaw:0 };
    clients.set(ws, peer);
    send(ws, { type:'welcome', id:peer.id, room:room.name, world:{ ...room.world, changes:room.changes }, players:roomPeers(roomId,ws).map(([,p]) => p) });
    for (const [other] of roomPeers(roomId,ws)) send(other, { type:'joined', player:peer });
    return;
  }
  if (msg.type === 'position' && clients.has(ws)) {
    const peer = clients.get(ws);
    for (const k of ['x','y','z','yaw']) if (Number.isFinite(msg[k])) peer[k] = Math.max(-100000,Math.min(100000,msg[k]));
    for (const [other] of roomPeers(peer.room,ws)) send(other, { type:'position', player:peer });
    return;
  }
  if (msg.type !== 'block:update' || !clients.has(ws)) return;
  const peer = clients.get(ws);
  const room = rooms.get(peer.room);
  const { x,y,z,id } = msg;
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z) ||
      y < 1 || y >= 128 || Math.abs(x) > 100000 || Math.abs(z) > 100000 ||
      !Number.isInteger(id) || id < 0 || id > MAX_BLOCK_ID) {
    return send(ws, { type:'block:error', message:'Некорректные координаты или ID блока' });
  }
  const now = Date.now();
  if (now - (peer.lastEditAt || 0) < 20) return;
  peer.lastEditAt = now;
  if (Math.hypot(x+.5-peer.x,y+.5-peer.y,z+.5-peer.z) > 8) {
    return send(ws, { type:'block:error', message:'Блок слишком далеко от игрока' });
  }
  const cx = Math.floor(x/16), cz = Math.floor(z/16);
  const lx = x-cx*16, lz = z-cz*16;
  const index = lx + lz*16 + y*256;
  const chunk = `${cx},${cz}`;
  const editKey = `${chunk}:${index}`;
  const newEdit=!room.editKeys.has(editKey);
  if (newEdit && (room.editKeys.size >= MAX_EDITS_PER_ROOM || totalStoredEdits >= MAX_TOTAL_EDITS)) {
    return send(ws, { type:'block:error', message:'Достигнут лимит сохранённых изменений мира' });
  }
  try { await persistBlock(room,chunk,index,id); }
  catch (error) {
    console.error('Could not persist block edit:', error.message);
    return send(ws, { type:'block:error', message:'Не удалось сохранить изменение блока' });
  }
  room.editKeys.add(editKey);
  if(newEdit)totalStoredEdits++;
  if (!room.changes[chunk]) room.changes[chunk] = {};
  room.changes[chunk][index] = id;
  const update = { type:'block:update', x,y,z,id,player:peer.id };
  for (const [other] of roomPeers(peer.room,ws)) send(other,update);
}

wss.on('connection', ws => {
  ws.on('message', raw => {
    onMessage(ws,raw).catch(error => {
      console.error('WebSocket message failed:', error.message);
      send(ws,{type:'error',message:'Ошибка обработки сообщения'});
    });
  });
  ws.on('close', () => {
    const peer = clients.get(ws);
    if (peer) for (const [other] of roomPeers(peer.room,ws)) send(other,{type:'left',id:peer.id});
    clients.delete(ws);
  });
});

async function shutdown(signal) {
  console.log(`Received ${signal}; shutting down.`);
  const httpClosed = new Promise(resolve => server.close(resolve));
  for (const ws of wss.clients) ws.close(1001, 'Server is restarting');
  wss.close();
  await httpClosed;
  if (pool) await pool.end();
  process.exit(0);
}
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));

initPersistence().then(() => {
  server.listen(PORT,'0.0.0.0',() => console.log(`VoxelCraft listening on ${PORT}`));
}).catch(error => {
  console.error('Persistent storage initialization failed:',error);
  process.exit(1);
});
