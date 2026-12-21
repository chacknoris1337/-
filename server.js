const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const { monitorEventLoopDelay } = require('perf_hooks');
const PORT = Number(process.env.PORT || 3000);
const MAX_ROOMS = 1000;
const MAX_EDITS_PER_ROOM = 50000;
const MAX_TOTAL_EDITS = 500000;
const MAX_BLOCK_ID = 104;
const MOB_HEALTH=[12,10,5,5,14,24,9,16,7,12];
const MOB_DROPS=[[[59,2]],[[59,1],[33,1]],[[59,1]],[[59,1]],[[59,2]],[[4,1],[51,1]],[[51,1]],[[51,1],[55,1]],[[32,1]],[[37,2]]];
const clients = new Map();
const rooms = new Map();
let pool = null;
let totalStoredEdits = 0;
const startedAt=Date.now();
const cpuAtStart=process.cpuUsage();
const eventLoopDelay=monitorEventLoopDelay({resolution:20});
eventLoopDelay.enable();
const networkMetrics={inMessages:0,outMessages:0,inJsonBytes:0,outJsonBytes:0};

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
function makeRoom({ id, name, seed, generatorVersion=3, revision=0, createdAt=Date.now(), changes={}, changesLoaded=true }) {
  const world = { version:1, id, name, seed:String(seed), generatorVersion, revision, mode:'survival', difficulty:'normal', type:'normal', time:.34, elapsed:0, changes };
  return { id, name, createdAt, changes, changesLoaded, changesPromise:null, editPromise:Promise.resolve(), revision, editKeys:new Set(), playerStates:new Map(), containers:new Map(), items:new Map(), mobs:new Map(), mobHostPlayerId:null, pendingPlayers:new Set(), world };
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
      world_type VARCHAR(16) NOT NULL DEFAULT 'normal',
      world_time DOUBLE PRECISION NOT NULL DEFAULT 0.34,
      world_elapsed DOUBLE PRECISION NOT NULL DEFAULT 0,
      generator_version INTEGER NOT NULL DEFAULT 3,
      world_revision BIGINT NOT NULL DEFAULT 0
    );
    ALTER TABLE voxelcraft_rooms ADD COLUMN IF NOT EXISTS generator_version INTEGER NOT NULL DEFAULT 2;
    ALTER TABLE voxelcraft_rooms ADD COLUMN IF NOT EXISTS world_revision BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE voxelcraft_rooms ADD COLUMN IF NOT EXISTS world_time DOUBLE PRECISION NOT NULL DEFAULT 0.34;
    ALTER TABLE voxelcraft_rooms ADD COLUMN IF NOT EXISTS world_elapsed DOUBLE PRECISION NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS voxelcraft_block_changes (
      room_id VARCHAR(24) NOT NULL REFERENCES voxelcraft_rooms(id) ON DELETE CASCADE,
      chunk_key VARCHAR(48) NOT NULL,
      block_index INTEGER NOT NULL CHECK (block_index >= 0 AND block_index < 32768),
      block_id SMALLINT NOT NULL CHECK (block_id >= 0 AND block_id <= 104),
      PRIMARY KEY (room_id, chunk_key, block_index)
    );
    CREATE TABLE IF NOT EXISTS voxelcraft_player_saves (
      room_id VARCHAR(24) NOT NULL REFERENCES voxelcraft_rooms(id) ON DELETE CASCADE,
      player_id VARCHAR(64) NOT NULL,
      state JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (room_id, player_id)
    );
    CREATE TABLE IF NOT EXISTS voxelcraft_containers (
      room_id VARCHAR(24) NOT NULL REFERENCES voxelcraft_rooms(id) ON DELETE CASCADE,
      container_key VARCHAR(48) NOT NULL,
      revision BIGINT NOT NULL DEFAULT 0,
      slots JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (room_id, container_key)
    );
    CREATE TABLE IF NOT EXISTS voxelcraft_items (
      room_id VARCHAR(24) NOT NULL REFERENCES voxelcraft_rooms(id) ON DELETE CASCADE,
      item_id VARCHAR(64) NOT NULL,
      item_data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (room_id,item_id)
    );
  `);
  await pool.query(`UPDATE voxelcraft_rooms AS room SET world_revision=stats.edit_count FROM (SELECT room_id,COUNT(*)::bigint AS edit_count FROM voxelcraft_block_changes GROUP BY room_id) AS stats WHERE room.id=stats.room_id AND room.world_revision=0`);
  const result = await pool.query('SELECT id, name, seed, created_at, mode, difficulty, world_type, world_time, world_elapsed, generator_version, world_revision FROM voxelcraft_rooms ORDER BY created_at');
  for (const row of result.rows) {
    const room = makeRoom({ id:row.id, name:row.name, seed:row.seed, generatorVersion:Number(row.generator_version)||2, revision:Number(row.world_revision)||0, createdAt:new Date(row.created_at).getTime(), changes:{}, changesLoaded:false });
    room.world.mode = row.mode;
    room.world.difficulty = row.difficulty;
    room.world.type = row.world_type;
    room.world.time = Number(row.world_time);
    room.world.elapsed = Number(row.world_elapsed);
    rooms.set(room.id, room);
  }
  const containerRows=await pool.query('SELECT room_id,container_key,revision,slots FROM voxelcraft_containers');
  for(const row of containerRows.rows){const room=rooms.get(row.room_id);if(room)room.containers.set(row.container_key,{revision:Number(row.revision)||0,slots:row.slots})}
  const itemRows=await pool.query('SELECT room_id,item_data FROM voxelcraft_items');
  for(const row of itemRows.rows){const room=rooms.get(row.room_id);if(room&&validWorldItem(row.item_data))room.items.set(row.item_data.id,row.item_data)}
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
    'INSERT INTO voxelcraft_rooms (id,name,seed,mode,difficulty,world_type,world_time,world_elapsed,generator_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [room.id, room.name, room.world.seed, room.world.mode, room.world.difficulty, room.world.type,room.world.time,room.world.elapsed,room.world.generatorVersion]
  );
}
async function persistBlock(room, chunk, index, id) {
  if (!pool) return room.revision+1;
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO voxelcraft_block_changes (room_id,chunk_key,block_index,block_id)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (room_id,chunk_key,block_index) DO UPDATE SET block_id=EXCLUDED.block_id`,
      [room.id, chunk, index, id]
    );
    const result=await client.query(
      'UPDATE voxelcraft_rooms SET world_revision=world_revision+1 WHERE id=$1 RETURNING world_revision',
      [room.id]
    );
    await client.query('COMMIT');
    return Number(result.rows[0]?.world_revision)||room.revision+1;
  }catch(error){
    try{await client.query('ROLLBACK')}catch{}
    throw error;
  }finally{client.release()}
}
async function loadPlayerState(room, playerId) {
  if (room.playerStates.has(playerId)) return room.playerStates.get(playerId);
  if (!pool) return null;
  const result = await pool.query(
    'SELECT state FROM voxelcraft_player_saves WHERE room_id=$1 AND player_id=$2',
    [room.id,playerId]
  );
  const state=result.rows[0]?.state||null;
  if(state)room.playerStates.set(playerId,state);
  return state;
}
async function persistPlayerState(room, playerId, state, time, elapsed) {
  if (pool) {
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO voxelcraft_player_saves (room_id,player_id,state,updated_at)
         VALUES ($1,$2,$3::jsonb,NOW())
         ON CONFLICT (room_id,player_id) DO UPDATE SET state=EXCLUDED.state,updated_at=NOW()`,
        [room.id,playerId,JSON.stringify(state)]
      );
      await client.query('UPDATE voxelcraft_rooms SET world_time=$2,world_elapsed=$3 WHERE id=$1',[room.id,time,elapsed]);
      await client.query('COMMIT');
    }catch(error){
      try{await client.query('ROLLBACK')}catch{}
      throw error;
    }finally{client.release()}
  }
  room.playerStates.set(playerId,state);
  room.world.time=time;
  room.world.elapsed=elapsed;
}
function validPlayerState(data) {
  if(!data||typeof data!=='object'||!data.player||typeof data.player!=='object')return false;
  const p=data.player;
  if(!Number.isFinite(data.time)||data.time<0||data.time>1||!Number.isFinite(data.elapsed)||data.elapsed<0||data.elapsed>1e10)return false;
  if(!Array.isArray(p.pos)||p.pos.length!==3||!p.pos.every(Number.isFinite))return false;
  if(Math.abs(p.pos[0])>100000||p.pos[1]<1||p.pos[1]>=128||Math.abs(p.pos[2])>100000)return false;
  if(!Array.isArray(p.spawn)||p.spawn.length!==3||!p.spawn.every(Number.isFinite)||Math.abs(p.spawn[0])>100000||p.spawn[1]<1||p.spawn[1]>=128||Math.abs(p.spawn[2])>100000)return false;
  if(!Number.isFinite(p.yaw)||Math.abs(p.yaw)>1000||!Number.isFinite(p.pitch)||Math.abs(p.pitch)>Math.PI/2+.01)return false;
  if(!Array.isArray(p.inventory?.slots)||p.inventory.slots.length!==36||!Array.isArray(p.inventory?.armor)||p.inventory.armor.length!==4)return false;
  const validStack=stack=>stack===null||(stack&&Number.isInteger(stack.id)&&stack.id>0&&stack.id<=MAX_BLOCK_ID&&Number.isInteger(stack.n)&&stack.n>0&&stack.n<=64&& (stack.dur===undefined||Number.isFinite(stack.dur)&&stack.dur>=0&&stack.dur<=100000));
  if(!p.inventory.slots.every(validStack)||!p.inventory.armor.every(validStack))return false;
  if(!Number.isFinite(p.health)||p.health<0||p.health>20||!Number.isFinite(p.hunger)||p.hunger<0||p.hunger>20||!Number.isFinite(p.xp)||p.xp<0||p.xp>1000000)return false;
  if(data.achievements!==undefined){
    if(!data.achievements||typeof data.achievements!=='object'||Array.isArray(data.achievements)||Object.keys(data.achievements).length>100)return false;
    for(const [id,at] of Object.entries(data.achievements))if(!/^[a-zA-Z0-9_-]{1,64}$/.test(id)||!Number.isFinite(at)||at<0)return false;
  }
  try { return JSON.stringify(data).length<=8192; } catch { return false; }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/health') { res.writeHead(200); return res.end('ok'); }
  if(url.pathname==='/metrics'&&req.method==='GET'){
    const memory=process.memoryUsage(),cpu=process.cpuUsage(cpuAtStart);
    return json(res,200,{
      uptimeSeconds:Math.floor((Date.now()-startedAt)/1000),
      players:clients.size,rooms:rooms.size,activeEdits:totalStoredEdits,
      databaseConfigured:Boolean(pool),
      memoryBytes:{rss:memory.rss,heapUsed:memory.heapUsed,heapTotal:memory.heapTotal,external:memory.external},
      cpuMicros:{user:cpu.user,system:cpu.system},
      eventLoopDelayMs:{mean:Number.isFinite(eventLoopDelay.mean)?eventLoopDelay.mean/1e6:0,p95:eventLoopDelay.percentile(95)/1e6,max:eventLoopDelay.max/1e6},
      websocket:{openConnections:wss.clients.size,...networkMetrics}
    });
  }
  if (url.pathname === '/api/rooms' && req.method === 'GET') return json(res, 200, { rooms:roomList() });
  if (url.pathname === '/api/rooms' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (Buffer.byteLength(body) > 50*1024*1024) { res.writeHead(413); res.end('Payload too large'); req.destroy(); }
    });
    req.on('end', async () => {
      let input;
      try { input = JSON.parse(body || '{}'); }
      catch { return json(res, 400, { error:'Некорректный JSON' }); }
      const name = String(input.name || '').trim().replace(/[<>]/g,'').slice(0,32);
      if (!name) return json(res, 400, { error:'Укажите название мира' });
      const source=input.world;
      if(source!==undefined&&(!source||source.version!==1||typeof source.seed!=='string'||!source.changes||typeof source.changes!=='object'||Array.isArray(source.changes)))return json(res,400,{error:'Некорректное сохранение мира'});
      if (rooms.size >= MAX_ROOMS) return json(res, 503, { error:'Достигнут лимит комнат сервера' });
      let id;
      do { id = Math.random().toString(36).slice(2,8).toUpperCase(); } while (rooms.has(id));
      const room = makeRoom({ id, name, seed:source?source.seed:String(Math.floor(Math.random()*2147483647)), generatorVersion:3, changes:source?source.changes:{}, revision:0 });
      if(source){room.world.mode=['survival','creative','adventure'].includes(source.mode)?source.mode:'survival';room.world.difficulty=['peaceful','easy','normal','hard'].includes(source.difficulty)?source.difficulty:'normal';room.world.type=typeof source.type==='string'?source.type:'normal';room.world.time=Number.isFinite(source.time)?source.time:.34;room.world.elapsed=Number.isFinite(source.elapsed)?source.elapsed:0;for(const [chunk,blocks] of Object.entries(source.changes)){if(!/^-?\d+,-?\d+,-?\d+$/.test(chunk)||!blocks||typeof blocks!=='object'||Array.isArray(blocks))return json(res,400,{error:'Повреждены изменения блоков'});for(const [index,block] of Object.entries(blocks)){if(!/^\d+$/.test(index)||!Number.isInteger(block)||block<0||block>MAX_BLOCK_ID)return json(res,400,{error:'Повреждён блок в сохранении'});room.editKeys.add(`${chunk}:${index}`)}}}
      try {
        await persistRoom(room);
        if(pool&&source){for(const [chunk,blocks] of Object.entries(room.changes))for(const [index,block] of Object.entries(blocks))await pool.query('INSERT INTO voxelcraft_block_changes(room_id,chunk_key,block_index,block_id) VALUES($1,$2,$3,$4)',[room.id,chunk,Number(index),block]);await pool.query('UPDATE voxelcraft_rooms SET mode=$2,difficulty=$3,world_type=$4,world_time=$5,world_elapsed=$6 WHERE id=$1',[room.id,room.world.mode,room.world.difficulty,room.world.type,room.world.time,room.world.elapsed])}
        totalStoredEdits+=room.editKeys.size;
        rooms.set(id, room);
        return json(res, 201, { room:{ id:room.id, name:room.name, seed:room.world.seed, players:0 } });
      } catch (error) {
        console.error('Could not persist room:', error.message);
        return json(res, 503, { error:'Не удалось сохранить сервер. Проверьте подключение хранилища.' });
      }
    });
    return;
  }
  if(req.method==='GET'&&url.pathname.startsWith('/textures/incoming/')){
    const file=path.basename(url.pathname.slice('/textures/incoming/'.length));
    if(!/^[a-z0-9_]+\\.png$/i.test(file)){res.writeHead(404);return res.end('Not found')}
    const asset=path.join(__dirname,'textures','incoming',file);
    if(!fs.existsSync(asset)){res.writeHead(404);return res.end('Not found')}
    res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public, max-age=86400'});return fs.createReadStream(asset).pipe(res);
  }
  if (req.method !== 'GET' || !['/','/index.html'].includes(url.pathname)) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-cache' });
  fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
});

const wss = new WebSocketServer({ server, path:'/ws', maxPayload:4096 });
function send(ws, data) {
  if(ws.readyState!==WebSocket.OPEN)return;
  const payload=JSON.stringify(data);
  networkMetrics.outMessages++;
  networkMetrics.outJsonBytes+=Buffer.byteLength(payload);
  ws.send(payload);
}
function roomPeers(room, except) { return [...clients].filter(([ws,p]) => ws !== except && p.room === room); }
function rejectBlock(ws,msg,room,message){
  const {x,y,z}=msg,actionId=msg.actionId;
  const chunk=Number.isInteger(x)&&Number.isInteger(z)?`${Math.floor(x/16)},${Math.floor(z/16)}`:null;
  const index=Number.isInteger(x)&&Number.isInteger(y)&&Number.isInteger(z)?(x-Math.floor(x/16)*16)+(z-Math.floor(z/16)*16)*16+y*256:null;
  const currentId=chunk&&room?.changes[chunk]?room.changes[chunk][index]:null;
  send(ws,{type:'block:error',actionId,x,y,z,currentId,revision:room?.revision??0,message});
}
async function applyBlockUpdate(ws,msg){
  if(!clients.has(ws))return;
  const peer=clients.get(ws),room=rooms.get(peer.room),{x,y,z,id}=msg;
  if(!Number.isInteger(x)||!Number.isInteger(y)||!Number.isInteger(z)||y<1||y>=128||Math.abs(x)>100000||Math.abs(z)>100000||!Number.isInteger(id)||id<0||id>MAX_BLOCK_ID){
    return rejectBlock(ws,msg,room,'Некорректные координаты или ID блока');
  }
  const actionId=msg.actionId;
  if(actionId!==undefined&&(!/^[a-zA-Z0-9_-]{8,64}$/.test(actionId)))return rejectBlock(ws,msg,room,'Некорректный ID действия');
  const fingerprint=JSON.stringify([x,y,z,id]);
  if(actionId&&peer.actionResults.has(actionId)){
    const saved=peer.actionResults.get(actionId);
    if(saved.fingerprint!==fingerprint)return rejectBlock(ws,msg,room,'ID действия уже использован');
    return send(ws,{...saved.update,replay:true});
  }
  const now=Date.now();
  if(now-(peer.lastEditAt||0)<20)return rejectBlock(ws,msg,room,'Слишком частые изменения блоков');
  peer.lastEditAt=now;
  if(Math.hypot(x+.5-peer.x,y+.5-peer.y,z+.5-peer.z)>8)return rejectBlock(ws,msg,room,'Блок слишком далеко от игрока');
  const cx=Math.floor(x/16),cz=Math.floor(z/16),lx=x-cx*16,lz=z-cz*16;
  const index=lx+lz*16+y*256,chunk=`${cx},${cz}`,editKey=`${chunk}:${index}`;
  const knownChunk=room.changes[chunk],hasKnownBlock=knownChunk&&Object.prototype.hasOwnProperty.call(knownChunk,index);
  if(msg.previousId!==undefined&&(!Number.isInteger(msg.previousId)||msg.previousId<0||msg.previousId>MAX_BLOCK_ID))return rejectBlock(ws,msg,room,'Некорректный исходный ID блока');
  if(msg.previousId!==undefined&&hasKnownBlock&&knownChunk[index]!==msg.previousId)return rejectBlock(ws,msg,room,'Блок уже изменён другим игроком');
  if(hasKnownBlock&&knownChunk[index]===id){
    const unchanged={type:'block:update',actionId,x,y,z,id,player:peer.id,revision:room.revision};
    if(actionId){peer.actionResults.set(actionId,{fingerprint,update:unchanged});while(peer.actionResults.size>128)peer.actionResults.delete(peer.actionResults.keys().next().value)}
    return send(ws,unchanged);
  }
  const newEdit=!room.editKeys.has(editKey);
  if(newEdit&&(room.editKeys.size>=MAX_EDITS_PER_ROOM||totalStoredEdits>=MAX_TOTAL_EDITS))return rejectBlock(ws,msg,room,'Достигнут лимит сохранённых изменений мира');
  let revision;
  try{revision=await persistBlock(room,chunk,index,id)}
  catch(error){console.error('Could not persist block edit:',error.message);return rejectBlock(ws,msg,room,'Не удалось сохранить изменение блока')}
  room.revision=revision;room.world.revision=revision;
  room.editKeys.add(editKey);if(newEdit)totalStoredEdits++;
  if(!room.changes[chunk])room.changes[chunk]={};
  room.changes[chunk][index]=id;
  const update={type:'block:update',actionId,x,y,z,id,player:peer.id,revision};
  if(actionId){
    peer.actionResults.set(actionId,{fingerprint,update});
    while(peer.actionResults.size>128)peer.actionResults.delete(peer.actionResults.keys().next().value);
  }
  for(const [recipient] of roomPeers(peer.room))send(recipient,update);
}
function queueBlockUpdate(ws,msg){
  if(!clients.has(ws))return;
  const room=rooms.get(clients.get(ws).room);
  const task=room.editPromise.then(()=>applyBlockUpdate(ws,msg));
  room.editPromise=task.catch(()=>{});
  return task;
}

function validContainerKey(key){
  if(typeof key!=='string'||key.length>48)return null;
  const match=/^(-?\d+),(-?\d+),(-?\d+)$/.exec(key);
  if(!match)return null;
  const [x,y,z]=match.slice(1).map(Number);
  if(![x,y,z].every(Number.isSafeInteger)||Math.abs(x)>100000||y<1||y>=128||Math.abs(z)>100000)return null;
  return {x,y,z};
}
function validContainerSlots(slots){
  if(!Array.isArray(slots)||slots.length!==27)return false;
  const valid=slots.every(stack=>stack===null||(stack&&Number.isInteger(stack.id)&&stack.id>0&&stack.id<=MAX_BLOCK_ID&&Number.isInteger(stack.n)&&stack.n>0&&stack.n<=64&&(stack.dur===undefined||Number.isFinite(stack.dur)&&stack.dur>=0&&stack.dur<=100000)));
  return valid&&JSON.stringify(slots).length<=4096;
}
function queueRoomState(room,task){const pending=room.editPromise.then(task);room.editPromise=pending.catch(()=>{});return pending;}
async function loadPersistentContainer(room,key){
  if(!pool)return room.containers.get(key)||null;
  const result=await pool.query('SELECT revision,slots FROM voxelcraft_containers WHERE room_id=$1 AND container_key=$2',[room.id,key]);
  if(!result.rows[0])return null;
  const state={revision:Number(result.rows[0].revision)||0,slots:result.rows[0].slots};room.containers.set(key,state);return state;
}
async function openContainer(ws,msg){
  const peer=clients.get(ws),room=rooms.get(peer.room),pos=validContainerKey(msg.key);
  if(!pos||Math.hypot(pos.x+.5-peer.x,pos.y+.5-peer.y,pos.z+.5-peer.z)>8)return send(ws,{type:'container:error',key:msg.key,message:'Контейнер вне досягаемости'});
  let state=room.containers.get(msg.key)||await loadPersistentContainer(room,msg.key);
  if(!state){
    if(!validContainerSlots(msg.slots))return send(ws,{type:'container:error',key:msg.key,message:'Некорректное содержимое контейнера'});
    state={revision:0,slots:msg.slots.map(stack=>stack?{...stack}:null)};
    if(pool){
      await pool.query('INSERT INTO voxelcraft_containers(room_id,container_key,revision,slots) VALUES($1,$2,0,$3::jsonb) ON CONFLICT(room_id,container_key) DO NOTHING',[room.id,msg.key,JSON.stringify(state.slots)]);
      state=await loadPersistentContainer(room,msg.key)||state;
    }
    room.containers.set(msg.key,state);
  }
  send(ws,{type:'container:state',key:msg.key,revision:state.revision,slots:state.slots});
}
async function updateContainer(ws,msg){
  const peer=clients.get(ws),room=rooms.get(peer.room),pos=validContainerKey(msg.key),current=room.containers.get(msg.key);
  if(!pos||Math.hypot(pos.x+.5-peer.x,pos.y+.5-peer.y,pos.z+.5-peer.z)>8)return send(ws,{type:'container:error',key:msg.key,message:'Контейнер вне досягаемости'});
  if(!current||!Number.isSafeInteger(msg.revision)||!validContainerSlots(msg.slots))return send(ws,{type:'container:error',key:msg.key,message:'Некорректное изменение контейнера'});
  if(current.revision!==msg.revision)return send(ws,{type:'container:error',key:msg.key,revision:current.revision,slots:current.slots,message:'Содержимое контейнера уже изменилось'});
  if(JSON.stringify(current.slots)===JSON.stringify(msg.slots))return send(ws,{type:'container:state',key:msg.key,revision:current.revision,slots:current.slots,actionId:msg.actionId});
  const next={revision:current.revision+1,slots:msg.slots.map(stack=>stack?{...stack}:null)};
  if(pool){
    const result=await pool.query('UPDATE voxelcraft_containers SET revision=$3,slots=$4::jsonb,updated_at=NOW() WHERE room_id=$1 AND container_key=$2 AND revision=$5',[room.id,msg.key,next.revision,JSON.stringify(next.slots),current.revision]);
    if(!result.rowCount){const latest=await loadPersistentContainer(room,msg.key);return send(ws,{type:'container:error',key:msg.key,revision:latest?.revision??current.revision,slots:latest?.slots??current.slots,message:'Контейнер изменён другим сервером'})}
  }
  room.containers.set(msg.key,next);
  const packet={type:'container:update',key:msg.key,revision:next.revision,slots:next.slots,actionId:msg.actionId,player:peer.id};
  for(const [recipient] of roomPeers(peer.room))send(recipient,packet);
}
function validItemStack(stack){return !!stack&&Number.isInteger(stack.id)&&stack.id>0&&stack.id<=MAX_BLOCK_ID&&Number.isInteger(stack.n)&&stack.n>0&&stack.n<=64&&(stack.dur===undefined||Number.isFinite(stack.dur)&&stack.dur>=0&&stack.dur<=100000)}
function validWorldItem(item){return !!item&&typeof item.id==='string'&&/^[a-zA-Z0-9_-]{8,64}$/.test(item.id)&&validItemStack(item.stack)&&item.pos&&[item.pos.x,item.pos.y,item.pos.z].every(Number.isFinite)&&Math.abs(item.pos.x)<=100000&&item.pos.y>=0&&item.pos.y<128&&Math.abs(item.pos.z)<=100000&&Number.isFinite(item.createdAt)}
async function saveWorldItem(room,item){if(pool)await pool.query('INSERT INTO voxelcraft_items(room_id,item_id,item_data,updated_at) VALUES($1,$2,$3::jsonb,NOW()) ON CONFLICT(room_id,item_id) DO UPDATE SET item_data=EXCLUDED.item_data,updated_at=NOW()',[room.id,item.id,JSON.stringify(item)])}
async function deleteWorldItem(room,id){if(pool)await pool.query('DELETE FROM voxelcraft_items WHERE room_id=$1 AND item_id=$2',[room.id,id])}
const itemExpiryTimer=setInterval(()=>{const now=Date.now();for(const room of rooms.values())for(const item of room.items.values())if(now-item.createdAt>=240000){room.items.delete(item.id);deleteWorldItem(room,item.id).catch(error=>console.error('Could not expire world item:',error.message));for(const [recipient] of roomPeers(room.id))send(recipient,{type:'item:remove',id:item.id})}},30000);
itemExpiryTimer.unref();
function itemPacket(type,item,extra={}){return {type,...item,...extra}}
async function handleItemDrop(ws,msg){
  const peer=clients.get(ws),room=rooms.get(peer.room),stack=msg.stack,pos=msg.pos;
  if(!validItemStack(stack)||!pos||![pos.x,pos.y,pos.z].every(Number.isFinite)||Math.abs(pos.x)>100000||pos.y<0||pos.y>=128||Math.abs(pos.z)>100000||Math.hypot(pos.x-peer.x,pos.y-peer.y,pos.z-peer.z)>8||typeof msg.clientToken!=='string'||!/^[a-zA-Z0-9_-]{8,80}$/.test(msg.clientToken))return send(ws,{type:'item:error',clientToken:msg.clientToken,message:'Некорректное создание предмета'});
  if(room.items.size>=160)return send(ws,{type:'item:error',clientToken:msg.clientToken,message:'Достигнут лимит предметов в мире'});
  const now=Date.now(),elapsed=Math.max(0,(now-(peer.itemDropBucketAt||now))/1000);peer.itemDropTokens=Math.min(30,(peer.itemDropTokens??30)+elapsed*10);peer.itemDropBucketAt=now;
  if(peer.itemDropTokens<1)return send(ws,{type:'item:error',clientToken:msg.clientToken,message:'Слишком частое создание предметов'});peer.itemDropTokens--;
  const id=Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2);
  const item={id,clientToken:msg.clientToken,owner:peer.id,ownerPlayerId:peer.playerId,stack:{...stack},pos:{x:pos.x,y:pos.y,z:pos.z},createdAt:now};
  await saveWorldItem(room,item);room.items.set(id,item);
  for(const [recipient] of roomPeers(peer.room))send(recipient,itemPacket('item:spawn',item));
}
async function handleItemMove(ws,msg){
  const peer=clients.get(ws),room=rooms.get(peer.room),item=room.items.get(msg.id),pos=msg.pos,now=Date.now();
  if(!item||item.ownerPlayerId!==peer.playerId||!pos||![pos.x,pos.y,pos.z].every(Number.isFinite)||Math.abs(pos.x)>100000||pos.y<0||pos.y>=128||Math.abs(pos.z)>100000)return;
  if(now-(item.lastMoveAt||0)<100)return;
  const dt=Math.min(1,Math.max(.05,(now-(item.lastMoveAt||item.createdAt))/1000));
  if(Math.hypot(pos.x-item.pos.x,pos.y-item.pos.y,pos.z-item.pos.z)>30*dt+3||Math.hypot(pos.x-peer.x,pos.y-peer.y,pos.z-peer.z)>10)return;
  item.pos={x:pos.x,y:pos.y,z:pos.z};item.lastMoveAt=now;
  if(pool&&now-(item.lastPersistAt||item.createdAt)>=1000){await saveWorldItem(room,item);item.lastPersistAt=now}
  for(const [recipient] of roomPeers(peer.room))send(recipient,itemPacket('item:move',item));
}
async function handleItemPickup(ws,msg){
  const peer=clients.get(ws),room=rooms.get(peer.room),item=room.items.get(msg.id);
  if(!item)return send(ws,{type:'item:pickup:error',id:msg.id,message:'Предмет уже подобран'});
  if(Math.hypot(item.pos.x-peer.x,item.pos.y-peer.y,item.pos.z-peer.z)>2.5)return send(ws,{type:'item:pickup:error',id:msg.id,message:'Подойдите ближе к предмету'});
  await deleteWorldItem(room,item.id);room.items.delete(item.id);
  send(ws,{type:'item:pickup:grant',id:item.id,stack:item.stack});
  for(const [recipient] of roomPeers(peer.room))send(recipient,{type:'item:remove',id:item.id,player:peer.id});
}
async function handleItemDespawn(ws,msg){
  const peer=clients.get(ws),room=rooms.get(peer.room),item=room.items.get(msg.id);
  if(!item||item.ownerPlayerId!==peer.playerId||Date.now()-item.createdAt<240000)return;
  await deleteWorldItem(room,item.id);room.items.delete(item.id);
  for(const [recipient] of roomPeers(peer.room))send(recipient,{type:'item:remove',id:item.id});
}
async function handleMobSpawn(ws,msg){
  const peer=clients.get(ws),room=rooms.get(peer.room),pos=msg.pos;
  if(peer.playerId!==room.mobHostPlayerId||!Number.isInteger(msg.mobType)||msg.mobType<0||msg.mobType>=MOB_HEALTH.length||typeof msg.clientToken!=='string'||!/^[a-zA-Z0-9_-]{8,80}$/.test(msg.clientToken)||!pos||![pos.x,pos.y,pos.z].every(Number.isFinite)||Math.abs(pos.x)>100000||pos.y<0||pos.y>=128||Math.abs(pos.z)>100000||Math.hypot(pos.x-peer.x,pos.y-peer.y,pos.z-peer.z)>40||room.mobs.size>=32)return;
  if([...room.mobs.values()].some(mob=>mob.clientToken===msg.clientToken))return;
  const id=Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2),mob={id,clientToken:msg.clientToken,type:msg.mobType,pos:{x:pos.x,y:pos.y,z:pos.z},yaw:Number.isFinite(msg.yaw)?msg.yaw:0,health:MOB_HEALTH[msg.mobType],maxHealth:MOB_HEALTH[msg.mobType],spawnedAt:Date.now(),lastMovedAt:Date.now(),lastSeenHostAt:Date.now(),lastHits:{}};
  room.mobs.set(id,mob);for(const [recipient] of roomPeers(peer.room))send(recipient,{id:mob.id,clientToken:mob.clientToken,mobType:mob.type,pos:mob.pos,yaw:mob.yaw,health:mob.health,maxHealth:mob.maxHealth,type:'mob:spawn'});
}
async function handleMobStates(ws,msg){
  const peer=clients.get(ws),room=rooms.get(peer.room),now=Date.now();
  if(peer.playerId!==room.mobHostPlayerId||!Array.isArray(msg.mobs)||msg.mobs.length>32)return;
  const updates=[];
  for(const state of msg.mobs){
    const mob=room.mobs.get(state?.id),pos=state?.pos;
    if(!mob||!pos||![pos.x,pos.y,pos.z,state.yaw].every(Number.isFinite)||Math.abs(pos.x)>100000||pos.y<0||pos.y>=128||Math.abs(pos.z)>100000)continue;
    const dt=Math.min(1,Math.max(.05,(now-mob.lastMovedAt)/1000));
    if(Math.hypot(pos.x-mob.pos.x,pos.y-mob.pos.y,pos.z-mob.pos.z)>18*dt+3)continue;
    mob.pos={x:pos.x,y:pos.y,z:pos.z};mob.yaw=Math.max(-1000,Math.min(1000,state.yaw));mob.lastMovedAt=now;mob.lastSeenHostAt=now;
    updates.push({id:mob.id,type:mob.type,pos:mob.pos,yaw:mob.yaw,health:mob.health,maxHealth:mob.maxHealth});
  }
  if(updates.length)for(const [recipient] of roomPeers(peer.room))send(recipient,{type:'mob:states',mobs:updates});
  for(const [id,mob] of room.mobs)if(now-(mob.lastSeenHostAt||mob.spawnedAt)>5000){room.mobs.delete(id);for(const [recipient] of roomPeers(peer.room))send(recipient,{type:'mob:remove',id})}
}
async function handleMobDamage(ws,msg){
  const peer=clients.get(ws),room=rooms.get(peer.room),mob=room.mobs.get(msg.id);
  if(!mob||!Number.isFinite(msg.damage)||Math.hypot(mob.pos.x-peer.x,mob.pos.y-peer.y,mob.pos.z-peer.z)>4)return;
  const now=Date.now(),last=mob.lastHits[peer.playerId]||0;if(now-last<350)return;mob.lastHits[peer.playerId]=now;
  mob.health=Math.max(0,mob.health-Math.max(1,Math.min(8,msg.damage)));
  if(mob.health>0){for(const [recipient] of roomPeers(peer.room))send(recipient,{type:'mob:update',id:mob.id,health:mob.health,pos:mob.pos,yaw:mob.yaw,attacker:peer.id});return}
  room.mobs.delete(mob.id);
  for(const [itemId,count] of MOB_DROPS[mob.type]){
    const item={id:Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2),owner:peer.id,ownerPlayerId:peer.playerId,stack:{id:itemId,n:count},pos:{x:mob.pos.x,y:mob.pos.y+.5,z:mob.pos.z},createdAt:now};
    await saveWorldItem(room,item);room.items.set(item.id,item);for(const [recipient] of roomPeers(peer.room))send(recipient,{type:'item:spawn',...item});
  }
  for(const [recipient] of roomPeers(peer.room))send(recipient,{type:'mob:dead',id:mob.id,typeId:mob.type,killer:peer.id,killerPlayerId:peer.playerId,pos:mob.pos,xp:mob.type>=5?4:1});
}
async function onMessage(ws, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (msg.type === 'join' && !clients.has(ws)) {
    const roomId = String(msg.room || '').toUpperCase();
    const room = rooms.get(roomId);
    if (!room) return send(ws, { type:'error', message:'Такого мира нет в списке серверов' });
    const playerId=typeof msg.playerId==='string'&&/^[a-zA-Z0-9_-]{8,64}$/.test(msg.playerId)
      ?msg.playerId
      :Math.random().toString(36).slice(2,14);
    if(room.pendingPlayers.has(playerId)||[...clients.values()].some(peer=>peer.room===roomId&&peer.playerId===playerId))
      return send(ws,{type:'error',message:'Этот профиль уже подключён к миру'});
    if(!room.mobHostPlayerId||(!room.pendingPlayers.has(room.mobHostPlayerId)&&![...clients.values()].some(peer=>peer.room===roomId&&peer.playerId===room.mobHostPlayerId)))room.mobHostPlayerId=playerId;
    room.pendingPlayers.add(playerId);
    try { await loadRoomChanges(room); }
    catch (error) {
      room.pendingPlayers.delete(playerId);
      console.error('Could not load room changes:', error.message);
      return send(ws, { type:'error', message:'Не удалось загрузить сохранённый мир' });
    }
    let playerState;
    try { playerState=await loadPlayerState(room,playerId); }
    catch(error){
      room.pendingPlayers.delete(playerId);
      console.error('Could not load player save:',error.message);
      return send(ws,{type:'error',message:'Не удалось загрузить сохранение игрока'});
    }
    // Take the join snapshot at a room-edit boundary: otherwise a client could
    // miss an edit that is being persisted while its welcome snapshot is built.
    await room.editPromise;
    if(ws.readyState!==WebSocket.OPEN){room.pendingPlayers.delete(playerId);return;}
    room.pendingPlayers.delete(playerId);
    const savedPos=playerState?.player?.pos;
    const peer = { id:Math.random().toString(36).slice(2,10), playerId, room:roomId, name:String(msg.name || 'Игрок').slice(0,20), x:savedPos?.[0]||0, y:savedPos?.[1]||0, z:savedPos?.[2]||0, yaw:playerState?.player?.yaw||0, mobHost:playerId===room.mobHostPlayerId, actionResults:new Map() };
    clients.set(ws, peer);
    send(ws, { type:'welcome', id:peer.id, playerId:peer.playerId, playerState, room:room.name, world:{ ...room.world, changes:room.changes, containers:Object.fromEntries([...room.containers].map(([key,state])=>[key,{revision:state.revision,slots:state.slots}])), items:[...room.items.values()], mobs:[...room.mobs.values()], mobHostPlayerId:room.mobHostPlayerId }, players:roomPeers(roomId,ws).map(([,p]) => p) });
    for (const [other] of roomPeers(roomId,ws)) send(other, { type:'joined', player:peer });
    for (const [recipient] of roomPeers(roomId))send(recipient,{type:'mob:host',playerId:room.mobHostPlayerId});
    return;
  }
  if(['mob:spawn','mob:states','mob:damage'].includes(msg.type)&&clients.has(ws)){
    const room=rooms.get(clients.get(ws).room);
    return queueRoomState(room,()=>clients.has(ws)?({
      'mob:spawn':()=>handleMobSpawn(ws,msg),
      'mob:states':()=>handleMobStates(ws,msg),
      'mob:damage':()=>handleMobDamage(ws,msg)
    })[msg.type]():undefined);
  }
  if(['item:drop','item:move','item:pickup','item:despawn'].includes(msg.type)&&clients.has(ws)){
    const room=rooms.get(clients.get(ws).room);
    return queueRoomState(room,()=>clients.has(ws)?({
      'item:drop':()=>handleItemDrop(ws,msg),
      'item:move':()=>handleItemMove(ws,msg),
      'item:pickup':()=>handleItemPickup(ws,msg),
      'item:despawn':()=>handleItemDespawn(ws,msg)
    })[msg.type]():undefined);
  }
  if((msg.type==='container:open'||msg.type==='container:update')&&clients.has(ws)){
    const room=rooms.get(clients.get(ws).room);
    return queueRoomState(room,()=>clients.has(ws)?(msg.type==='container:open'?openContainer(ws,msg):updateContainer(ws,msg)):undefined);
  }
  if(msg.type==='net:ping'&&clients.has(ws)){
    if(typeof msg.nonce!=='string'||msg.nonce.length>64)return;
    return send(ws,{type:'net:pong',nonce:msg.nonce});
  }
  if(msg.type==='chat'&&clients.has(ws)){
    const peer=clients.get(ws),now=Date.now();
    if(now-(peer.lastChatAt||0)<700)return;
    const text=typeof msg.text==='string'?msg.text.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,180):'';
    if(!text)return;
    peer.lastChatAt=now;
    const packet={type:'chat',player:peer.id,name:peer.name,text};
    for(const [recipient] of roomPeers(peer.room))send(recipient,packet);
    return;
  }
  if (msg.type === 'position' && clients.has(ws)) {
    const peer = clients.get(ws);
    if (![msg.x,msg.y,msg.z,msg.yaw].every(Number.isFinite)) return;
    const next={x:Math.max(-100000,Math.min(100000,msg.x)),y:Math.max(1,Math.min(127,msg.y)),z:Math.max(-100000,Math.min(100000,msg.z)),yaw:Math.max(-1000,Math.min(1000,msg.yaw))};
    const now=Date.now();
    if(peer.positionAt){
      const dt=Math.min(1,Math.max(.05,(now-peer.positionAt)/1000));
      const distance=Math.hypot(next.x-peer.x,next.y-peer.y,next.z-peer.z);
      if(distance>10*dt+1)return send(ws,{type:'position:error',position:{x:peer.x,y:peer.y,z:peer.z,yaw:peer.yaw},message:'Слишком быстрое перемещение'});
    }else if(Math.hypot(next.x,next.z)>170){
      return send(ws,{type:'position:error',position:{x:peer.x,y:peer.y,z:peer.z,yaw:peer.yaw},message:'Стартовая позиция вне области мира'});
    }
    if(now-(peer.lastPositionBroadcastAt||0)<50)return;
    peer.lastPositionBroadcastAt=now;
    Object.assign(peer,next);
    peer.positionAt=now;
    for (const [other] of roomPeers(peer.room,ws)) send(other, { type:'position', player:peer });
    return;
  }
  if(msg.type==='player:save'&&clients.has(ws)){
    const peer=clients.get(ws),room=rooms.get(peer.room);
    if(msg.playerId!==peer.playerId||!validPlayerState(msg.state)||Math.hypot(msg.state.player.pos[0]-peer.x,msg.state.player.pos[1]-peer.y,msg.state.player.pos[2]-peer.z)>4)
      return send(ws,{type:'player:error',message:'Некорректные данные сохранения'});
    const now=Date.now();
    if(now-(peer.lastSaveAt||0)<1000)return;
    peer.lastSaveAt=now;
    try{
      await persistPlayerState(room,peer.playerId,msg.state,msg.state.time,msg.state.elapsed);
      send(ws,{type:'player:saved'});
    }catch(error){
      console.error('Could not persist player save:',error.message);
      send(ws,{type:'player:error',message:'Не удалось сохранить игрока'});
    }
    return;
  }
  if(msg.type==='block:update')return queueBlockUpdate(ws,msg);
}

wss.on('connection', ws => {
  ws.on('message', raw => {
    networkMetrics.inMessages++;
    networkMetrics.inJsonBytes+=Buffer.byteLength(raw);
    onMessage(ws,raw).catch(error => {
      console.error('WebSocket message failed:', error.message);
      send(ws,{type:'error',message:'Ошибка обработки сообщения'});
    });
  });
  ws.on('close', () => {
    const peer = clients.get(ws);
    if (peer) for (const [other] of roomPeers(peer.room,ws)) send(other,{type:'left',id:peer.id});
    clients.delete(ws);
    if(peer){const room=rooms.get(peer.room);if(room?.mobHostPlayerId===peer.playerId){const successor=roomPeers(peer.room)[0]?.[1]||null;room.mobHostPlayerId=successor?.playerId||null;if(successor)successor.mobHost=true;for(const [recipient] of roomPeers(peer.room))send(recipient,{type:'mob:host',playerId:room.mobHostPlayerId})}}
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
