const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const start=html.indexOf('function planSlotAdd(');
const end=html.indexOf('\nclass Inventory{',start);
assert.ok(start>=0&&end>start,'craft inventory transaction helpers must be present');
const helpers=new Function(`${html.slice(start,end)};return{planSlotAdd,craftGridTransaction,craftInventoryTransaction};`)();
const maxFor=id=>[70,71,72,73,74].includes(id)?1:64;

test('craft grid returns declared container remainder in the consumed cell',()=>{
 const grid=Array(9).fill(null);grid[0]={id:66,n:1};
 const inventory=Array(36).fill(null);
 const recipe={out:52,n:1,need:{66:1},remainders:{66:{id:65,count:1}}};
 const result=helpers.craftGridTransaction(grid,inventory,recipe,maxFor);
 assert.ok(result);
 assert.deepEqual(result.grid[0],{id:65,n:1});
 assert.deepEqual(result.inventory[0],{id:52,n:1});
 assert.deepEqual(grid[0],{id:66,n:1},'planning must not mutate source slots');
});

test('inventory quick-craft consumes ingredients and returns container atomically',()=>{
 const inventory=Array(36).fill(null);inventory[0]={id:66,n:1};
 const recipe={out:52,n:1,need:{66:1},remainders:{66:{id:65,count:1}}};
 const result=helpers.craftInventoryTransaction(inventory,recipe,maxFor);
 assert.ok(result);
 assert.deepEqual(result[0],{id:52,n:1});
 assert.deepEqual(result[1],{id:65,n:1});
 assert.deepEqual(inventory[0],{id:66,n:1},'planning must leave the live inventory untouched');
});

test('craft transaction preflights output and all overflow without consuming ingredients on failure',()=>{
 const grid=Array(9).fill(null);grid[0]={id:66,n:1};
 const inventory=Array(36).fill(null).map(()=>({id:17,n:64}));
 const recipe={out:52,n:1,need:{66:1},remainders:{66:{id:65,count:1}}};
 const result=helpers.craftGridTransaction(grid,inventory,recipe,maxFor);
 assert.equal(result,null);
 assert.deepEqual(grid[0],{id:66,n:1});
 assert.ok(inventory.every(slot=>slot.id===17&&slot.n===64));
});

test('quick-craft rolls back if both output and container cannot fit after ingredients are consumed',()=>{
 const inventory=Array(36).fill(null).map(()=>({id:17,n:64}));
 inventory[0]={id:66,n:1};
 const recipe={out:52,n:1,need:{66:1},remainders:{66:{id:65,count:1}}};
 assert.equal(helpers.craftInventoryTransaction(inventory,recipe,maxFor),null);
 assert.deepEqual(inventory[0],{id:66,n:1});
});

test('slot planner accounts for combined outputs rather than checking each stack independently',()=>{
 const slots=Array(36).fill(null).map(()=>({id:17,n:64}));
 slots[0]={id:52,n:63};
 assert.equal(helpers.planSlotAdd(slots,[{id:52,n:1},{id:65,n:1}],maxFor),null);
 const planned=helpers.planSlotAdd(slots,[{id:52,n:1}],maxFor);
 assert.equal(planned[0].n,64);
 assert.equal(slots[0].n,63,'planning must not mutate the live inventory');
});
