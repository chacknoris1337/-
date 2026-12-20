const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
const adventureScript = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .map(match => match[1])
  .find(script => script.includes('class StructureManager'));
assert.ok(adventureScript, 'Adventure addon script must be embedded after the base game');

function loadAdventure() {
  class Game {}
  Game.prototype.load = async function () {};
  Game.prototype.snapshot = function () {};
  Game.prototype.simulate = function () {};
  Game.prototype.cleanup = function () {};
  class ChunkManager {}
  ChunkManager.prototype.ensure = function () {};
  class World {}
  World.prototype.set = function () { return true; };
  World.prototype.get = function () { return 0; };
  class Player {}
  Player.prototype.interact = function () {};

  const inventoryState = { 64: 3 };
  const inventory = {
    slots: [{ id: 64, n: 3 }, null],
    count(id) { return inventoryState[id] || 0; },
    remove(id, count) {
      if (this.count(id) < count) return false;
      inventoryState[id] -= count;
      return true;
    },
    add(id, count) {
      inventoryState[id] = (inventoryState[id] || 0) + count;
      return 0;
    }
  };
  const game = {
    data: {},
    reg: {
      max(id) { return id >= 70 ? 1 : 64; },
      get(id) { return { id, name: `item-${id}` }; }
    },
    player: { inventory },
    ui: { toast(message) { this.message = message; } }
  };
  const document = {
    addEventListener() {},
    getElementById() {
      return {
        style: {},
        classList: { add() {}, remove() {} },
        querySelector() { return { textContent: '' }; }
      };
    }
  };
  const window = {};
  const context = {
    Game, ChunkManager, World, Player, game, document, window, console,
    performance: { now: () => 0 }, setTimeout, clearTimeout
  };
  vm.createContext(context);
  vm.runInContext(adventureScript, context);
  return { api: window.VoxelCraftAdventure, game, inventoryState, World, window };
}

test('Adventure patch registers and preserves old/new generator versions', () => {
  const { api } = loadAdventure();
  assert.ok(api);
  const old = api.classes.SaveMigrationManager.migrate({ seed: 'old', player: { pos: [0, 0, 0] } });
  const fresh = api.classes.SaveMigrationManager.migrate({ seed: 'fresh' });
  assert.equal(old.generatorVersion, 1);
  assert.equal(fresh.generatorVersion, 2, 'unversioned legacy saves keep their existing placement version');
  assert.equal(api.classes.SaveMigrationManager.migrate({ seed: 'v3', generatorVersion: 3 }).generatorVersion, 3);
  assert.equal(api.classes.SaveMigrationManager.migrate({ seed: 'v2', generatorVersion: 2 }).generatorVersion, 2);
  const created = api.classes.SaveMigrationManager.create();
  assert.equal(created.generatorVersion, 3);
  assert.equal(Object.keys(fresh.achievements).length, 0);
  assert.equal(api.achievements.length, 40);
  const tracker = new api.classes.AchievementManager({});
  tracker.check({ blocksMined: 25 });
  assert.ok(tracker.unlocked.blocksMined_1);
  assert.ok(tracker.unlocked.blocksMined_2);
  assert.equal(Object.keys(tracker.unlocked).length, 2);
  tracker.check({ blocksMined: 25 });
  assert.equal(Object.keys(tracker.unlocked).length, 2, 'unlocked achievements must not be duplicated');
});

test('all structure templates are deterministic and grouped by chunk', () => {
  const { api } = loadAdventure();
  const builder = new api.classes.StructureGenerator({});
  for (const type of Object.keys(api.structureNames)) {
    const record = {
      id: `test-${type}`, type, variant: 2, rotation: 3,
      x: 15, y: 55, z: 15, rx: 0, rz: 0,
      radius: type === 'village' ? 24 : 12,
      seed: 98231, generatorVersion: 2
    };
    const first = builder.build(record);
    const second = builder.build(record);
    const normalize = template => JSON.stringify(
      [...template.chunks.entries()]
        .map(([key, chunk]) => [key, chunk.blocks, chunk.foundations])
        .sort()
    );
    assert.equal(normalize(first), normalize(second), `${type} should be deterministic`);
    assert.ok(first.chests.size > 0, `${type} should contain loot`);
    for (const [key, chunk] of first.chunks) {
      for (const block of chunk.blocks) {
        assert.equal(`${Math.floor(block.x / 16)},${Math.floor(block.z / 16)}`, key);
        assert.ok(block.y > 0 && block.y < 128);
      }
    }
    if (type === 'village') {
      assert.equal(first.chests.size, 5);
      assert.ok(first.chunks.size > 1);
    }
    if (type === 'mineshaft') {
      assert.equal(first.chests.size, 4);
      assert.ok(first.chunks.size > 1);
    }
    if (type === 'crypt') assert.equal(first.chests.size, 3);
  }
});

test('new-world villages have distinct deterministic plaza plans', () => {
  const { api } = loadAdventure();
  const builder = new api.classes.StructureGenerator({});
  const plans = [0, 1, 2].map(variant => builder.build({
    id: `village-plan-${variant}`, type: 'village', variant, rotation: 0,
    x: 40, y: 60, z: 40, rx: 0, rz: 0, radius: 24,
    seed: 4422, generatorVersion: 3, biome: 'plains'
  }));
  const serialize = plan => JSON.stringify([...plan.chunks.entries()].map(([key, chunk]) => [key, chunk.blocks, chunk.foundations]).sort());
  assert.notEqual(serialize(plans[0]), serialize(plans[1]));
  assert.notEqual(serialize(plans[0]), serialize(plans[2]));
  assert.notEqual(serialize(plans[1]), serialize(plans[2]));
  assert.equal(plans[2].chests.size, 5);
});

test('flat-plains region placement deterministically finds villages in generator v2', () => {
  const { api } = loadAdventure();
  let found = 0;
  let mineshafts = 0;
  for (let seed = 0; seed < 300; seed++) {
    const data = { seed: String(seed) };
    const make = () => {
      const state = api.classes.SaveMigrationManager.create();
      state.generatorVersion = 2;
      const manager = new api.classes.StructureManager({}, state, data);
      manager.connect({ generator: { terrain: () => ({ h: 60, top: 1, biome: 'Равнины' }) } });
      return manager.createRecord(0, 0);
    };
    const a = make();
    const b = make();
    assert.deepEqual(a, b);
    if (a?.type === 'village') {
      found++;
      assert.equal(a.generatorVersion, 2);
      assert.equal(a.width, 49);
      assert.ok(a.bounds.minX < a.x && a.bounds.maxZ > a.z);
    }
    if (a?.type === 'mineshaft') {
      mineshafts++;
      assert.equal(a.surfaceY - a.y, 28);
      assert.equal(a.generatorVersion, 2);
    }
  }
  assert.ok(found > 0);
  assert.ok(mineshafts > 0);
});

test('NPC identity is deterministic and barter requires payment and stock', () => {
  const { api, inventoryState } = loadAdventure();
  const state = api.classes.SaveMigrationManager.create();
  const manager = new api.classes.VillageNPCManager({ data: {} }, { state, nearest: () => [] });
  const site = { id: 'village-test', x: 0, y: 61, z: 0, rotation: 0 };
  const villager = manager.makeData(site, 0);
  assert.deepEqual(manager.makeData(site, 0), villager);
  assert.ok(manager.offersFor(villager).length > 0);
  assert.equal(manager.jobs.length, 12);
  for (let i = 0; i < manager.jobs.length; i++) {
    const resident = manager.makeData(site, i);
    assert.ok(manager.offersFor(resident).length > 0, `${resident.profession} must have working barter offers`);
  }

  const npc = { record: { ...villager, profession: 'Фермер', stock: [8, 8] } };
  manager.openTrade = () => {};
  manager.trade(npc, 0);
  assert.equal(inventoryState[64], 0);
  assert.equal(inventoryState[58], 2);
  assert.equal(npc.record.stock[0], 7);
  state.reputation = 50;
  assert.equal(manager.tradeCost({ costN: 4 }), 3, 'higher village reputation lowers barter costs');

  const unpaid = { record: { ...villager, profession: 'Фермер', stock: [8, 8] } };
  manager.trade(unpaid, 0);
  assert.equal(inventoryState[58], 2, 'trade must not mint rewards without input');
});

test('villager errands consume inputs once and grant rewards only on completion', () => {
  const { api, inventoryState } = loadAdventure();
  const state = api.classes.SaveMigrationManager.create();
  const manager = new api.classes.VillageNPCManager({ data: {} }, { state, nearest: () => [] });
  const record = manager.makeData({ id: 'quest-village', x: 0, y: 60, z: 0, rotation: 0 }, 0);
  inventoryState[64] = 4;
  assert.equal(manager.completeQuest(record), true);
  assert.equal(inventoryState[64], 0);
  assert.equal(inventoryState[58], 3);
  assert.equal(state.reputation, 2);
  assert.equal(manager.completeQuest(record), false, 'a completed task cannot grant rewards twice');
  assert.equal(inventoryState[58], 3);
});

test('villager pathfinding routes around a blocked cell without loading more chunks', () => {
  const { api } = loadAdventure();
  const world = {
    loaded: () => true,
    surface: () => 0,
    solid: (x, y, z) => (x === 1 && z === 0),
    get: () => 1
  };
  const manager = new api.classes.VillageNPCManager(
    { world, player: { pos: { x: 0, z: 0 } } },
    { state: api.classes.SaveMigrationManager.create() }
  );
  const path = manager.findPath({ x: 0, y: 1, z: 0 }, [4, 1, 0]);
  assert.ok(path.length > 4);
  assert.ok(path.some(point => point[2] !== 0), 'route must detour around the obstacle');
  assert.ok(!path.some(point => point[0] === 1.5 && point[2] === 0.5), 'route must not cross the blocked tile');
});

test('multiplayer villagers block unsynchronized client-side trading', () => {
  const { api } = loadAdventure();
  const manager = new api.classes.VillageNPCManager({ data: { multiplayer: true } }, {
    state: api.classes.SaveMigrationManager.create(), nearest: () => []
  });
  assert.equal(manager.online(), true);
});

test('generatorVersion 3 adds deterministic travel camps without changing version 2 placement', () => {
  const { api } = loadAdventure();
  let camps = 0, crypts = 0;
  for (let seed = 0; seed < 300; seed++) {
    const data = { seed: `camp-${seed}` };
    const make = version => {
      const state = api.classes.SaveMigrationManager.create();
      state.generatorVersion = version;
      const manager = new api.classes.StructureManager({}, state, data);
      manager.connect({ generator: { terrain: () => ({ h: 60, top: 1, biome: 'Равнины' }) } });
      return manager.createRecord(0, 0);
    };
    const record = make(3);
    assert.deepEqual(record, make(3));
    if (record?.type === 'camp') camps++;
    if (record?.type === 'crypt') crypts++;
    assert.notEqual(make(2)?.type, 'camp');
    assert.notEqual(make(2)?.type, 'crypt');
  }
  assert.ok(camps > 0, 'new worlds should place travel camps');
  assert.ok(crypts > 0, 'new worlds should place crypts');
});

test('legacy generatorVersion 1 does not acquire new structure types', () => {
  const { api } = loadAdventure();
  for (let seed = 0; seed < 100; seed++) {
    const state = api.classes.SaveMigrationManager.create();
    state.generatorVersion = 1;
    const manager = new api.classes.StructureManager({}, state, { seed: `legacy-${seed}` });
    manager.connect({ generator: { terrain: () => ({ h: 60, top: 1, biome: 'Равнины' }) } });
    const record = manager.createRecord(0, 0);
    assert.ok(!record || !['village', 'mineshaft'].includes(record.type));
  }
});

test('local block writes emit network deltas but remote/simulation writes do not echo', () => {
  const { game, World, window } = loadAdventure();
  const sent = [];
  window.VoxelCraftNetwork = {
    connected: true,
    applyingRemote: false,
    sendBlock: block => sent.push(block)
  };
  game.world = new World();
  game.world.set(4, 20, 7, 3);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].x, sent[0].y, sent[0].z, sent[0].id], [4, 20, 7, 3]);
  game.world.set(5, 20, 7, 0, false);
  window.VoxelCraftNetwork.applyingRemote = true;
  game.world.set(6, 20, 7, 2);
  assert.equal(sent.length, 1);
});
