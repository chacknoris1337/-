const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');
const WebSocket = require('ws');

async function unusedPort() {
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function waitForHealth(port, child) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('server exited before startup');
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error('server did not become ready');
}

function openSocket(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });
}

function waitMessages(socket,type,count,timeout=2000){
  return new Promise((resolve,reject)=>{
    const found=[];
    const timer=setTimeout(()=>finish(new Error(`timed out waiting for ${count} ${type} messages`)),timeout);
    const onMessage=raw=>{
      let data;try{data=JSON.parse(raw)}catch{return}
      if(data.type===type){found.push(data);if(found.length===count)finish(null,found)}
    };
    function finish(error,data){clearTimeout(timer);socket.off('message',onMessage);if(error)reject(error);else resolve(data)}
    socket.on('message',onMessage);
  });
}

function waitMessage(socket, type, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`timed out waiting for ${type}`)), timeout);
    const onMessage = raw => {
      let data;
      try { data = JSON.parse(raw); } catch { return; }
      if (data.type === type) finish(null, data);
    };
    function finish(error, data) {
      clearTimeout(timer);
      socket.off('message', onMessage);
      if (error) reject(error); else resolve(data);
    }
    socket.on('message', onMessage);
  });
}

test('server replicates block changes and includes them in the next join snapshot', async t => {
  const port = await unusedPort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '' },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) if (socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      await new Promise(resolve => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
      });
    }
  });
  await waitForHealth(port, child);
  const textureResponse=await fetch(`http://127.0.0.1:${port}/textures/incoming/wool_colored_cyan.png`);
  assert.equal(textureResponse.status,200);
  assert.equal(textureResponse.headers.get('content-type'),'image/png');
  const response = await fetch(`http://127.0.0.1:${port}/api/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Shared edits test' })
  });
  const { room } = await response.json();
  assert.equal(response.status, 201);

  const a = await openSocket(port);
  sockets.push(a);
  const welcomeA = waitMessage(a, 'welcome');
  a.send(JSON.stringify({ type: 'join', name: 'A', playerId: 'stable-profile-0001', room: room.id }));
  const initialWorld=await welcomeA;
  assert.equal(initialWorld.world.generatorVersion,3);
  const duplicate=await openSocket(port);sockets.push(duplicate);
  const duplicateError=waitMessage(duplicate,'error');
  duplicate.send(JSON.stringify({type:'join',name:'A tab',playerId:'stable-profile-0001',room:room.id}));
  assert.match((await duplicateError).message,/уже подключён/);
  const b = await openSocket(port);
  sockets.push(b);
  const welcomeB = waitMessage(b, 'welcome');
  b.send(JSON.stringify({ type: 'join', name: 'B', playerId: 'stable-profile-0002', room: room.id }));
  await welcomeB;
  const group=await Promise.all(Array.from({length:6},(_,index)=>openSocket(port)));
  sockets.push(...group);
  const joinedGroup=waitMessages(a,'joined',group.length);
  const groupWelcomes=group.map((socket,index)=>waitMessage(socket,'welcome').then(welcome=>({welcome,index})));
  group.forEach((socket,index)=>socket.send(JSON.stringify({type:'join',name:`Guest ${index+1}`,playerId:`guest-profile-${String(index+1).padStart(4,'0')}`,room:room.id})));
  const [joinedPlayers,...welcomes]=await Promise.all([joinedGroup,...groupWelcomes]);
  assert.equal(joinedPlayers.length,6);
  assert.equal(welcomes.length,6);
  assert.ok(welcomes.every(({welcome})=>welcome.world.seed===initialWorld.world.seed));
  const pongA=waitMessage(a,'net:pong');
  a.send(JSON.stringify({type:'net:ping',nonce:'test-ping-0001'}));
  assert.equal((await pongA).nonce,'test-ping-0001');
  const chatB=waitMessage(b,'chat');
  a.send(JSON.stringify({type:'chat',text:' Привет <друзья> '}));
  const chatMessage=await chatB;
  assert.equal(chatMessage.text,'Привет <друзья>');
  assert.equal(chatMessage.name,'A');

  const positionB = waitMessage(b, 'position');
  a.send(JSON.stringify({ type: 'position', x: 10, y: 20, z: 10, yaw: 0 }));
  await positionB;
  const speedError=waitMessage(a,'position:error');
  a.send(JSON.stringify({type:'position',x:1000,y:20,z:10,yaw:0}));
  const rejectedMovement=await speedError;
  assert.match(rejectedMovement.message,/быстрое перемещение/);
  assert.deepEqual(rejectedMovement.position,{x:10,y:20,z:10,yaw:0});
  const blockB = waitMessage(b, 'block:update');
  const blockAckA=waitMessage(a,'block:update');
  const blockAction={type:'block:update',actionId:'block-action-0001',x:10,y:20,z:10,id:336};
  a.send(JSON.stringify(blockAction));
  const [update,ackA]=await Promise.all([blockB,blockAckA]);
  assert.deepEqual([update.x, update.y, update.z, update.id], [10, 20, 10, 336]);
  assert.equal(ackA.revision,1);
  const replayed=waitMessage(a,'block:update');
  a.send(JSON.stringify(blockAction));
  const replayAck=await replayed;
  assert.equal(replayAck.replay,true);
  assert.equal(replayAck.revision,ackA.revision);

  const movedA=waitMessage(a,'position');
  b.send(JSON.stringify({type:'position',x:11,y:20,z:10,yaw:0}));
  await movedA;
  assert.equal(initialWorld.world.mobHostPlayerId,'stable-profile-0001');
  const mobSpawnA=waitMessage(a,'mob:spawn'),mobSpawnB=waitMessage(b,'mob:spawn');
  a.send(JSON.stringify({type:'mob:spawn',clientToken:'shared-mob-token-001',mobType:0,pos:{x:10,y:20,z:10},yaw:0}));
  const [sharedMobA,sharedMobB]=await Promise.all([mobSpawnA,mobSpawnB]);
  assert.equal(sharedMobA.id,sharedMobB.id);
  const mobStateB=waitMessage(b,'mob:states');
  a.send(JSON.stringify({type:'mob:states',mobs:[{id:sharedMobA.id,pos:{x:10.3,y:20,z:10},yaw:.2}]}));
  assert.equal((await mobStateB).mobs[0].pos.x,10.3);
  const hurtMobA=waitMessage(a,'mob:update'),hurtMobB=waitMessage(b,'mob:update');
  b.send(JSON.stringify({type:'mob:damage',id:sharedMobA.id,damage:5}));
  assert.equal((await hurtMobA).health,7);
  assert.equal((await hurtMobB).health,7);
  await new Promise(resolve=>setTimeout(resolve,360));
  const deathA=waitMessage(a,'mob:dead'),deathB=waitMessage(b,'mob:dead');
  const mobDropA=waitMessage(a,'item:spawn'),mobDropB=waitMessage(b,'item:spawn');
  b.send(JSON.stringify({type:'mob:damage',id:sharedMobA.id,damage:8}));
  assert.equal((await deathA).killerPlayerId,'stable-profile-0002');
  assert.equal((await deathB).id,sharedMobA.id);
  assert.equal((await mobDropA).stack.id,59);
  assert.equal((await mobDropB).stack.n,2);
  const mobSnapshotSpawnA=waitMessage(a,'mob:spawn'),mobSnapshotSpawnB=waitMessage(b,'mob:spawn');
  a.send(JSON.stringify({type:'mob:spawn',clientToken:'shared-mob-token-002',mobType:1,pos:{x:12,y:20,z:10},yaw:.1}));
  const [snapshotMobA,snapshotMobB]=await Promise.all([mobSnapshotSpawnA,mobSnapshotSpawnB]);
  assert.equal(snapshotMobA.id,snapshotMobB.id);
  const itemSpawnA=waitMessage(a,'item:spawn'),itemSpawnB=waitMessage(b,'item:spawn');
  a.send(JSON.stringify({type:'item:drop',clientToken:'drop-test-token-0001',stack:{id:2,n:1},pos:{x:10,y:20,z:10}}));
  const [spawnedItemA,spawnedItemB]=await Promise.all([itemSpawnA,itemSpawnB]);
  assert.equal(spawnedItemA.id,spawnedItemB.id);
  assert.equal(spawnedItemA.stack.id,2);
  const movedItemB=waitMessage(b,'item:move');
  a.send(JSON.stringify({type:'item:move',id:spawnedItemA.id,pos:{x:10.3,y:20,z:10}}));
  assert.equal((await movedItemB).pos.x,10.3);
  const pickupGrant=waitMessage(b,'item:pickup:grant'),removedItemA=waitMessage(a,'item:remove');
  b.send(JSON.stringify({type:'item:pickup',id:spawnedItemB.id}));
  assert.equal((await pickupGrant).stack.n,1);
  assert.equal((await removedItemA).id,spawnedItemA.id);
  const duplicatePickup=waitMessage(a,'item:pickup:error');
  a.send(JSON.stringify({type:'item:pickup',id:spawnedItemA.id}));
  assert.match((await duplicatePickup).message,/уже подобран/);
  const chestKey='11,20,10',chestSlots=Array(27).fill(null);chestSlots[0]={id:1,n:4};
  const openedA=waitMessage(a,'container:state');
  a.send(JSON.stringify({type:'container:open',key:chestKey,slots:chestSlots}));
  assert.deepEqual((await openedA).slots[0],{id:1,n:4});
  const openedB=waitMessage(b,'container:state');
  b.send(JSON.stringify({type:'container:open',key:chestKey,slots:Array(27).fill(null)}));
  assert.deepEqual((await openedB).slots[0],{id:1,n:4});
  const chestUpdateA=waitMessage(a,'container:update'),chestUpdateB=waitMessage(b,'container:update');
  const emptiedChest=Array(27).fill(null);
  b.send(JSON.stringify({type:'container:update',key:chestKey,revision:0,slots:emptiedChest,actionId:'container-take-0001'}));
  assert.equal((await chestUpdateA).revision,1);
  assert.equal((await chestUpdateB).slots[0],null);
  const staleChestError=waitMessage(a,'container:error');
  a.send(JSON.stringify({type:'container:update',key:chestKey,revision:0,slots:chestSlots,actionId:'container-stale-0001'}));
  const staleChest=await staleChestError;
  assert.equal(staleChest.revision,1);
  assert.equal(staleChest.slots[0],null);
  await new Promise(resolve=>setTimeout(resolve,25));
  const updateA=waitMessage(a,'block:update'),updateB=waitMessage(b,'block:update'),raceError=waitMessage(b,'block:error');
  a.send(JSON.stringify({type:'block:update',actionId:'block-race-a0001',x:11,y:20,z:10,id:4,previousId:3}));
  b.send(JSON.stringify({type:'block:update',actionId:'block-race-b0001',x:11,y:20,z:10,id:5,previousId:3}));
  const [raceAck,raceReplica,raceRejected]=await Promise.all([updateA,updateB,raceError]);
  assert.equal(raceAck.revision,2);
  assert.equal(raceReplica.revision,2);
  assert.equal(raceRejected.currentId,4);
  assert.equal(raceRejected.revision,2);
  const retainedDrop=waitMessage(a,'item:spawn');
  a.send(JSON.stringify({type:'item:drop',clientToken:'drop-test-token-0002',stack:{id:3,n:2},pos:{x:10,y:20,z:10}}));
  const retainedItem=await retainedDrop;
  const late=await openSocket(port);sockets.push(late);
  const lateWelcome=waitMessage(late,'welcome');
  late.send(JSON.stringify({type:'join',name:'late',playerId:'stable-profile-0004',room:room.id}));
  const lateSnapshot=await lateWelcome;
  const importedTextureBlockIndex=10+10*16+20*256;
  assert.equal(lateSnapshot.world.changes['0,0'][importedTextureBlockIndex],336);
  const racedIndex=11+10*16+20*256;
  assert.equal(lateSnapshot.world.changes['0,0'][racedIndex],4);
  assert.equal(lateSnapshot.world.revision,2);
  assert.equal(lateSnapshot.world.containers[chestKey].revision,1);
  assert.equal(lateSnapshot.world.containers[chestKey].slots[0],null);
  assert.ok(lateSnapshot.world.items.some(item=>item.id===retainedItem.id&&item.stack.n===2));
  assert.ok(lateSnapshot.world.mobs.some(mob=>mob.id===snapshotMobA.id&&mob.type===1));
  await new Promise(resolve=>setTimeout(resolve,25));
  const noopAck=waitMessage(a,'block:update');
  a.send(JSON.stringify({type:'block:update',actionId:'block-noop-00001',x:11,y:20,z:10,id:4,previousId:4}));
  assert.equal((await noopAck).revision,2);
  const reusedIdError=waitMessage(a,'block:error');
  a.send(JSON.stringify({type:'block:update',actionId:'block-race-a0001',x:11,y:20,z:10,id:6,previousId:4}));
  const rejectedReuse=await reusedIdError;
  assert.equal(rejectedReuse.currentId,4);
  assert.equal(rejectedReuse.revision,2);
  await new Promise(resolve => setTimeout(resolve, 25));
  const errorA = waitMessage(a, 'block:error');
  a.send(JSON.stringify({ type: 'block:update', x: 50, y: 20, z: 10, id: 4 }));
  assert.match((await errorA).message, /далеко/);

  const c = await openSocket(port);
  sockets.push(c);
  const welcomeC = waitMessage(c, 'welcome');
  c.send(JSON.stringify({ type: 'join', name: 'C', playerId: 'stable-profile-0003', room: room.id }));
  const snapshot = await welcomeC;
  const index = 10 + 10 * 16 + 20 * 256;
  assert.equal(snapshot.world.changes['0,0'][index], 336);
  const telemetryResponse=await fetch(`http://127.0.0.1:${port}/metrics`);
  assert.equal(telemetryResponse.status,200);
  const telemetry=await telemetryResponse.json();
  assert.ok(telemetry.players>=3);
  assert.ok(telemetry.websocket.inMessages>=3);
  assert.ok(telemetry.websocket.outJsonBytes>0);
  assert.ok(telemetry.memoryBytes.rss>0);

  const playerState = {
    player:{
      pos:[10,20,10],spawn:[0,50,0],yaw:.5,pitch:0,health:18,hunger:16,
      saturation:4,xp:12,
      inventory:{slots:Array(36).fill(null),armor:Array(4).fill(null),selected:0}
    },
    time:.72,elapsed:1800,achievements:{blocksMined_1:123456789}
  };
  const savedAck=waitMessage(a,'player:saved');
  a.send(JSON.stringify({type:'player:save',playerId:'stable-profile-0001',state:playerState}));
  await savedAck;
  const badAchievement=waitMessage(a,'player:error');
  a.send(JSON.stringify({type:'player:save',playerId:'stable-profile-0001',state:{...playerState,achievements:{blocksMined_1:'not-a-time'}}}));
  assert.match((await badAchievement).message,/Некорректные данные/);
  const rejectedSave=waitMessage(a,'player:error');
  a.send(JSON.stringify({type:'player:save',playerId:'stable-profile-0001',state:{...playerState,player:{...playerState.player,pos:[0,999,0]}}}));
  assert.match((await rejectedSave).message,/Некорректные данные/);
  const positionMismatch=waitMessage(a,'player:error');
  a.send(JSON.stringify({type:'player:save',playerId:'stable-profile-0001',state:{...playerState,player:{...playerState.player,pos:[1000,20,10]}}}));
  assert.match((await positionMismatch).message,/Некорректные данные/);
  const nextMobHost=waitMessage(b,'mob:host');
  const closed=new Promise(resolve=>a.once('close',resolve));
  a.close();
  await closed;
  assert.equal((await nextMobHost).playerId,'stable-profile-0002');
  const reconnect=await openSocket(port);sockets.push(reconnect);
  const restored=waitMessage(reconnect,'welcome');
  reconnect.send(JSON.stringify({type:'join',name:'A again',playerId:'stable-profile-0001',room:room.id}));
  const rejoined=await restored;
  assert.deepEqual(rejoined.playerState,playerState);
  assert.equal(rejoined.world.revision,2);
  b.close(); c.close(); reconnect.close();
});
