const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const registryStart=html.indexOf('const TEXTURE_PACK_BLOCKS=[];');
const registryEnd=html.indexOf('class TextureGenerator{',registryStart);
assert.ok(registryStart>=0&&registryEnd>registryStart,'block registry source must be present');
const registry=new Function('F',`${html.slice(registryStart,registryEnd)};return new BlockRegistry();`)(Math.floor);

test('block registry preserves stable unique IDs and complete baseline metadata',()=>{
  const ids=registry.blocks.filter(Boolean).map(block=>block.id);
  assert.equal(new Set(ids).size,ids.length,'block IDs must be unique');
  assert.equal(ids.length,335,'defined legacy and texture-pack block slots keep unique stable IDs');
  for(const block of registry.blocks.filter(Boolean)){
    assert.equal(typeof block.internalName,'string');
    assert.ok(block.category);
    assert.ok(Number.isFinite(block.blastResistance)&&block.blastResistance>=0);
    assert.ok(Number.isInteger(block.minToolTier)&&block.minToolTier>=0);
    assert.ok(Array.isArray(block.drops));
    assert.ok(block.collisionShape);
    assert.ok(Number.isInteger(block.lightLevel)&&block.lightLevel>=0&&block.lightLevel<=15);
    assert.ok(Number.isInteger(block.lightOpacity)&&block.lightOpacity>=0&&block.lightOpacity<=15);
    assert.ok(block.sounds?.place&&block.sounds?.break&&block.sounds?.step);
    assert.equal(typeof block.gravity,'boolean');
    assert.equal(typeof block.pistonMovable,'boolean');
    assert.ok(Number.isInteger(block.maxStack)&&block.maxStack>0);
    if(block.textureFaces){
      for(const [file] of block.textureFaces){
        assert.ok(fs.existsSync(path.join(root,'textures','incoming',file)),`${block.name}: missing ${file}`);
      }
    }
    for(const drop of block.drops){
      assert.ok(registry.get(drop.id),`${block.name}: unknown drop ID ${drop.id}`);
      assert.ok(drop.count>0&&drop.chance>=0&&drop.chance<=1);
    }
  }
});

test('legacy base block IDs and key progression resources remain unchanged',()=>{
  assert.equal(registry.get(3).name,'Камень');
  assert.equal(registry.get(12).name,'Дубовое бревно');
  assert.equal(registry.get(15).name,'Дубовая листва');
  assert.equal(registry.get(39).name,'Коренная порода');
  assert.equal(registry.get(104).name,'Книжная полка');
  assert.equal(registry.get(39).pistonMovable,false);
  assert.equal(registry.get(10).collisionShape,'none');
  assert.equal(registry.get(3).minToolTier,1);
  assert.equal(registry.get(23).minToolTier,3);
  assert.deepEqual(registry.get(15).drops.map(drop=>[drop.id,drop.chance]),[[56,.1],[57,.13],[50,.27]]);
});

test('eight wheat art variants are registered for the crop growth states',()=>{
 const stages=registry.blocks.filter(block=>/^Пшеница · стадия \d+$/.test(block?.name||''));
 assert.equal(stages.length,8);
 stages.sort((a,b)=>Number(a.name.match(/\d+$/)[0])-Number(b.name.match(/\d+$/)[0]));
 stages.forEach((block,index)=>{
  assert.equal(block.name,`Пшеница · стадия ${index+1}`);
  assert.equal(block.plant,true);
  assert.equal(block.textureFaces[0][0],`wheat_stage_${index}.png`);
 });
});
