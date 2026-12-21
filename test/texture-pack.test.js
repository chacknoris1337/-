const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const start=html.indexOf('const TEXTURE_PACK_BLOCKS=[];');
const end=html.indexOf('/* ==========================================================\n   РЕЕСТР',start);
assert.ok(start>=0&&end>start,'texture block definitions must be present');
const definitions=new Function(`${html.slice(start,end)};return TEXTURE_PACK_BLOCKS;`)();

test('all added texture-pack blocks have valid, bundled face textures and unique block IDs',()=>{
  assert.equal(definitions.length,232);
  const names=new Set();
  const ids=definitions.map((_,index)=>105+index);
  assert.equal(new Set(ids).size,definitions.length);
  assert.equal(Math.max(...ids),336);
  definitions.forEach(block=>{
    assert.ok(block.name,'block name is required');
    names.add(block.name);
    assert.equal(block.faces.length,4);
    for(const file of block.faces){
      assert.ok(fs.existsSync(path.join(root,'textures','incoming',file)),`${block.name}: missing ${file}`);
    }
  });
  assert.ok(names.size>200);
  const overrideStart=html.indexOf('const overrides=[');
  const overrideEnd=html.indexOf('\n  ];',overrideStart);
  const directOverrides=[...html.slice(overrideStart,overrideEnd).matchAll(/'([^']+\.png)'/g)].map(match=>match[1]);
  const referenced=new Set([...definitions.flatMap(block=>block.faces),...directOverrides,...Array.from({length:10},(_,stage)=>`destroy_stage_${stage}.png`)]);
  const textureFiles=fs.readdirSync(path.join(root,'textures','incoming')).filter(file=>file.endsWith('.png'));
  for(const file of textureFiles)assert.ok(referenced.has(file),`texture is not assigned to any game block/state: ${file}`);
  assert.equal(textureFiles.length,349);

  const registryEnd=html.indexOf('class TextureGenerator{',start);
  const registry=new Function('F',`${html.slice(start,registryEnd)};return new BlockRegistry();`)(Math.floor);
  let atlasTiles=0;
  for(const block of registry.blocks)if(block)atlasTiles+=block.item?1:4;
  assert.equal(registry.blocks.length-1,336);
  assert.ok(atlasTiles<=4096,`atlas has capacity for ${atlasTiles} tiles`);
});
