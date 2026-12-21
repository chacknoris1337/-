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
