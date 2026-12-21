/* Yandex Games SDK bridge: gameplay lifecycle, local-first cloud saves, and launch readiness. */
(async()=>{
 'use strict';
 const KEY='voxelcraftWorldV1';
 const MAX_CLOUD_CHARS=180000;
 let sdk=null,player=null,cloudBusy=false,lastCloudSave=0;
 const status=(text)=>{try{if(typeof game!=='undefined'&&game.ui)game.ui.toast(text)}catch(_){}};
 const b64=(bytes)=>{let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(binary)};
 const unb64=(text)=>{const binary=atob(text),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return bytes};
 async function compress(value){
  const bytes=new TextEncoder().encode(JSON.stringify(value));
  if(!('CompressionStream'in window))return {encoding:'json',payload:new TextDecoder().decode(bytes)};
  const stream=new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return {encoding:'gzip+base64',payload:b64(new Uint8Array(await new Response(stream).arrayBuffer()))};
 }
 async function decompress(record){
  if(record.encoding==='json')return JSON.parse(record.payload);
  if(record.encoding!=='gzip+base64'||!('DecompressionStream'in window))throw Error('Формат облачного сохранения не поддерживается');
  const stream=new Blob([unb64(record.payload)]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
 }
 async function cloudSave(force=false){
  if(!player||!sdk||cloudBusy||typeof game==='undefined'||!game.world||game.preview||game.data?.multiplayer)return false;
  if(!force&&Date.now()-lastCloudSave<15000)return false;
  cloudBusy=true;
  try{
   const data=game.snapshot();
   const packed=await compress(data);
   if(packed.payload.length>MAX_CLOUD_CHARS){status('Мир больше лимита облака; локальное сохранение сохранено');return false}
   await player.setData({[KEY]:{version:1,savedAt:Date.now(),...packed}},true);
   lastCloudSave=Date.now();
   return true;
  }catch(error){console.warn('Yandex cloud save failed',error);return false}
  finally{cloudBusy=false}
 }
 async function restoreCloud(){
  if(!player||!sdk||typeof game==='undefined')return;
  try{
   const data=await player.getData([KEY]);
   const record=data?.[KEY];
   if(!record||record.version!==1||!record.payload)return;
   const world=await decompress(record);
   if(!world||world.version!==1||typeof world.seed!=='string'||!world.changes||typeof world.changes!=='object')throw Error('Некорректное облачное сохранение');
   world.id=`yandex-cloud-${player.getUniqueID()}`;
   world.name=(world.name||'VoxelCraft')+' · облако';
   await game.saves.put(world);
   if(game.state!=='play')game.ui.worlds();
   console.info('Yandex cloud save restored');
  }catch(error){console.warn('Yandex cloud restore failed',error)}
 }
 try{
  if(typeof YaGames==='undefined')throw Error('Yandex Games SDK недоступен');
  sdk=await YaGames.init();
  try{player=await sdk.getPlayer({scopes:true})}catch(error){console.info('Cloud saves authorization was not granted',error)}
  await restoreCloud();
  if(player&&typeof game!=='undefined'&&game.saves){
   const localSave=game.saves.save.bind(game.saves);
   game.saves.save=async(show=true)=>{await localSave(show);await cloudSave(false)};
   setInterval(()=>cloudSave(false),60000);
   addEventListener('pagehide',()=>{cloudSave(true)});
  }
  document.addEventListener('visibilitychange',()=>{
   if(document.hidden){cloudSave(true);try{sdk.features?.GameplayAPI?.stop()}catch(_){}}
   else if(typeof game!=='undefined'&&game.state==='play')try{sdk.features?.GameplayAPI?.start()}catch(_){}
  });
  if(typeof game!=='undefined'&&game.state==='play')try{sdk.features?.GameplayAPI?.start()}catch(_){}
  try{sdk.features?.LoadingAPI?.ready()}catch(_){}
 }catch(error){
  console.warn('Yandex Games SDK initialization failed; local saves remain available',error);
  try{sdk?.features?.LoadingAPI?.ready()}catch(_){}
 }
})();
