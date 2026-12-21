const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const regStart=html.indexOf('const TEXTURE_PACK_BLOCKS=[];');
const regEnd=html.indexOf('class TextureGenerator{',regStart);
const craftStart=html.indexOf('class Crafting{',regEnd);
const craftEnd=html.indexOf('/* ==========================================================\n   ФИЗИКА',craftStart);
assert.ok(regStart>=0&&regEnd>regStart&&craftStart>regEnd&&craftEnd>craftStart);
const registry=new Function('F',`${html.slice(regStart,regEnd)};return new BlockRegistry();`)(Math.floor);
const game={reg:registry};
const crafting=new Function('game',`${html.slice(craftStart,craftEnd)};return new Crafting();`)(game);

function slotsFor(recipe,size=3){
 const slots=Array(size*size).fill(null);
 if(recipe.pattern){
  recipe.pattern.forEach((row,y)=>row.forEach((id,x)=>{
   if(id!==null&&id!==undefined)slots[y*size+x]={id,n:1};
  }));
 }else{
  let index=0;
  for(const [rawId,count] of Object.entries(recipe.need))slots[index++]={id:Number(rawId),n:count};
 }
 return slots;
}

test('all registered crafting recipes match their declared ingredient counts and outputs',()=>{
 assert.equal(crafting.recipes.length,57);
 for(const recipe of crafting.recipes){
  for(const id of Object.keys(recipe.need))assert.ok(registry.blocks[Number(id)],`recipe input ${id} must be registered`);
  assert.ok(registry.blocks[recipe.out],`recipe output ${recipe.out} must be registered`);
  const result=crafting.matchGrid(slotsFor(recipe,recipe.bench?3:2),recipe.bench);
  assert.equal(result?.out,recipe.out,`recipe output ${recipe.out} should match`);
  assert.equal(result?.n,recipe.n);
 }
});

test('shaped tool recipes distinguish pickaxes and axes and allow mirrored placement',()=>{
 const pick=crafting.recipes.find(recipe=>recipe.out===70);
 const axe=crafting.recipes.find(recipe=>recipe.out===71);
 const pickSlots=slotsFor(pick);
 assert.equal(crafting.matchGrid(pickSlots,true)?.out,70);
 assert.notEqual(crafting.matchGrid(pickSlots,true)?.out,71);
 const mirrored=Array(9).fill(null);
 axe.pattern.forEach((row,y)=>row.forEach((id,x)=>{
  if(id!==null&&id!==undefined)mirrored[y*3+(2-x)]={id,n:1};
 }));
 assert.equal(crafting.matchGrid(mirrored,true)?.out,71);
});

test('all registered smelting inputs and outputs reference existing registry entries',()=>{
 assert.equal(Object.keys(crafting.smelt).length,7);
 for(const [input,output] of Object.entries(crafting.smelt)){
  assert.ok(registry.blocks[Number(input)],`smelting input ${input} must be registered`);
  assert.ok(registry.blocks[output],`smelting output ${output} must be registered`);
 }
});
