const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const registryStart=html.indexOf('const TEXTURE_PACK_BLOCKS=[];');
const registryEnd=html.indexOf('class TextureGenerator{',registryStart);
const craftStart=html.indexOf('class Crafting{',registryEnd);
const craftEnd=html.indexOf('/* ==========================================================\n   ФИЗИКА',craftStart);
const registry=new Function('F',`${html.slice(registryStart,registryEnd)};return new BlockRegistry();`)(Math.floor);
const crafting=new Function('game',`${html.slice(craftStart,craftEnd)};return new Crafting();`)({reg:registry});

function reachableProgression(){
 const items=new Set([12,13,14]); // logs are produced by generated trees
 const mineable=[
  [3,4],[21,51],[25,25],[22,22],[23,23],[24,55]
 ];
 let bestTier=0,changed=true,iterations=0;
 while(changed&&iterations++<100){
  changed=false;
  for(const recipe of crafting.recipes){
   if(recipe.bench&&!items.has(29))continue;
   if(Object.keys(recipe.need).every(id=>items.has(Number(id)))&&!items.has(recipe.out)){
    items.add(recipe.out);changed=true;
   }
  }
  for(const [blockId,dropId] of mineable){
   const block=registry.get(blockId);
   if(bestTier>=block.minToolTier&&!items.has(dropId)){
    items.add(dropId);changed=true;
   }
  }
  for(const [input,output] of Object.entries(crafting.smelt)){
   if(items.has(Number(input))&&!items.has(output)){
    items.add(output);changed=true;
   }
  }
  const tier=Math.max(bestTier,...[...items].map(id=>registry.get(id).tool?registry.get(id).tier:0));
  if(tier>bestTier){bestTier=tier;changed=true;}
 }
 return{items,tier:bestTier};
}

test('survival progression reaches each tool tier from generated wood and mined ores',()=>{
 const {items,tier}=reachableProgression();
 for(let id=70;id<100;id++)assert.ok(items.has(id),`tool ${id} should be reachable`);
 assert.equal(tier,4);
 for(const id of [17,29,50,52,53,54,55])assert.ok(items.has(id),`progression resource ${id} should be reachable`);
});

test('iron and gold ore drops feed their existing furnace recipes',()=>{
 assert.equal(registry.get(22).drop,22);
 assert.equal(registry.get(23).drop,23);
 assert.equal(crafting.smelt[22],52);
 assert.equal(crafting.smelt[23],53);
 const {items}=reachableProgression();
 for(const id of [22,23])assert.ok(items.has(id),`raw ore ${id} should be mineable`);
 assert.equal(registry.get(22).minToolTier,2);
 assert.equal(registry.get(23).minToolTier,3);
 assert.equal(registry.get(24).minToolTier,3);
 assert.ok(items.has(75),'stone-tier pick is reachable before iron ore');
 assert.ok(items.has(85),'iron-tier pick is reachable after iron smelting');
});

test('finite survival chain crafts pickaxes from wood through crystal with real quantities',()=>{
 const items=new Map();
 const durability=new Map();
 const add=(id,n=1)=>items.set(id,(items.get(id)||0)+n);
 const count=id=>items.get(id)||0;
 const consume=(id,n)=>{assert.ok(count(id)>=n,`need ${n} of item ${id}`);items.set(id,count(id)-n)};
 for(let i=0;i<16;i++)add(12); // naturally harvestable oak logs

 function craft(out){
  const recipe=crafting.recipes.find(candidate=>candidate.out===out&&(!candidate.bench||count(29)>0)&&Object.entries(candidate.need).every(([id,n])=>count(Number(id))>=n));
  assert.ok(recipe,`recipe for ${out} should be craftable from the current inventory`);
  for(const [id,n] of Object.entries(recipe.need))consume(Number(id),n);
  add(recipe.out,recipe.n);
  if(registry.get(out).durability)durability.set(out,registry.get(out).durability);
 }
 function mine(blockId){
  const block=registry.get(blockId),tier=block.minToolTier||0;
  const pickIds=[70,75,80,85,90,95].filter(id=>count(id)>0&&registry.get(id).tier>=tier);
  assert.ok(tier===0||pickIds.length,`need a pick with tier ${tier} for block ${blockId}`);
  if(pickIds.length){
   const toolId=pickIds.sort((a,b)=>registry.get(b).tier-registry.get(a).tier)[0];
   let remaining=durability.get(toolId)??registry.get(toolId).durability;
   remaining--;durability.set(toolId,remaining);
   if(remaining<=0){consume(toolId,1);durability.delete(toolId)}
  }
  assert.ok(block.drop,`block ${blockId} should yield a progression resource`);
  add(block.drop,1);
 }
 function smelt(ore,countToSmelt){
  const output=crafting.smelt[ore];
  assert.ok(output,`ore ${ore} must have a smelting result`);
  assert.ok(count(30)>0,'a crafted furnace is required');
  consume(ore,countToSmelt);
  consume(51,Math.ceil(countToSmelt/8));
  add(output,countToSmelt);
 }

 for(let i=0;i<16;i++)craft(17);
 craft(29);
 for(let i=0;i<3;i++)craft(50);
 craft(70);
 for(let i=0;i<11;i++)mine(3);
 craft(75);
 craft(30);
 for(let i=0;i<3;i++)mine(21);
 for(let i=0;i<3;i++)mine(25);
 smelt(25,3);craft(80);
 for(let i=0;i<3;i++)mine(22);
 smelt(22,3);craft(85);
 for(let i=0;i<3;i++)mine(23);
 smelt(23,3);craft(90);
 for(let i=0;i<3;i++)mine(24);
 craft(95);
 assert.deepEqual([70,75,80,85,90,95].map(count),[1,1,1,1,1,1]);
 assert.equal(count(51),0,'fuel is actually consumed');
 assert.equal(count(22),0,'raw iron ore is smelted rather than skipped');
 assert.equal(count(23),0,'raw gold ore is smelted rather than skipped');
});
