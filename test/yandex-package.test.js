const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.join(__dirname,'..');

test('Yandex build is standalone single-player, keeps texture URLs package-relative, and includes SDK/cloud bridge',()=>{
 execFileSync(process.execPath,['scripts/build-yandex.js'],{cwd:root,stdio:'pipe'});
 const temp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'voxelcraft-yandex-'));
 execFileSync('unzip',['-q',path.join(root,'yandex-games.zip'),'-d',temp]);
 const html=fs.readFileSync(path.join(temp,'index.html'),'utf8');
 assert.match(html,/https:\/\/yandex\.ru\/games\/sdk\/v2/);
 assert.match(html,/yandex-bridge\.js/);
 assert.doesNotMatch(html,/id="vcMulti"|vcConnect|\/api\/rooms|let socket=null/);
 assert.doesNotMatch(html,/"\/textures\/|`\/textures\//);
 assert.ok(fs.existsSync(path.join(temp,'textures/incoming/wheat_stage_0.png')));
 const scripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(match=>match[1]).filter(code=>code.trim());
 for(const source of scripts)new Function(source);
 const bridge=fs.readFileSync(path.join(temp,'yandex-bridge.js'),'utf8');
 assert.match(bridge,/player\.getData/);
 assert.match(bridge,/player\.setData/);
 assert.match(bridge,/LoadingAPI\?\.ready/);
 assert.match(bridge,/CompressionStream/);
 fs.rmSync(temp,{recursive:true,force:true});
});
