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
  const response = await fetch(`http://127.0.0.1:${port}/api/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Shared edits test' })
  });
  const { room } = await response.json();
  assert.equal(response.status, 201);

  const a = await openSocket(port);
  sockets.push(a);
  const welcomeA = waitMessage(a, 'welcome');
  a.send(JSON.stringify({ type: 'join', name: 'A', room: room.id }));
  await welcomeA;
  const b = await openSocket(port);
  sockets.push(b);
  const welcomeB = waitMessage(b, 'welcome');
  b.send(JSON.stringify({ type: 'join', name: 'B', room: room.id }));
  await welcomeB;

  const positionB = waitMessage(b, 'position');
  a.send(JSON.stringify({ type: 'position', x: 10, y: 20, z: 10, yaw: 0 }));
  await positionB;
  const blockB = waitMessage(b, 'block:update');
  a.send(JSON.stringify({ type: 'block:update', x: 10, y: 20, z: 10, id: 3 }));
  const update = await blockB;
  assert.deepEqual([update.x, update.y, update.z, update.id], [10, 20, 10, 3]);

  await new Promise(resolve => setTimeout(resolve, 25));
  const errorA = waitMessage(a, 'block:error');
  a.send(JSON.stringify({ type: 'block:update', x: 50, y: 20, z: 10, id: 4 }));
  assert.match((await errorA).message, /далеко/);

  const c = await openSocket(port);
  sockets.push(c);
  const welcomeC = waitMessage(c, 'welcome');
  c.send(JSON.stringify({ type: 'join', name: 'C', room: room.id }));
  const snapshot = await welcomeC;
  const index = 10 + 10 * 16 + 20 * 256;
  assert.equal(snapshot.world.changes['0,0'][index], 3);
  a.close(); b.close(); c.close();
});
