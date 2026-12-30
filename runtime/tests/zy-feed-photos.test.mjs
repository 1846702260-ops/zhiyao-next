import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {articlePhotos, photoPlans, readPhoto, trimPhotos, attachPhotos, cachePhotos} from '../bridge/dsh-go-bridge/lib/zy-life/feed-photos.js';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createZyLife,ROOT} from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import {createZyLifeRoutes} from '../bridge/dsh-go-bridge/lib/zy-life/routes.js';
const base='https://example.org/news/coast';
const jpg=await readFile(new URL('../../app/test/wallpaper/fixtures/bright.jpg',import.meta.url));
const photo=()=>new Response(jpg,{headers:{'Content-Type':'image/jpeg'}});
async function home(t){
  const path=await mkdtemp(join(tmpdir(),'zy-photo-'));
  t.after(()=>rm(path,{recursive:true,force:true}));
  return path;
}
test('article cover, lazy srcset and exclusions',()=>{
  const body=`<img src="/logo.png"><img data-src="/coast.jpeg"><img alt="广告" src="/other.png">
    <img srcset="/tiny.jpg 150w, /large.jpg 960w"><img src="/x?key=a"><img src="data:image/jpeg,xxx">
    <img width="1" src="pixel"><img src="http://plain.test/path"><img src="/coast.jpeg">`;
  const page='<meta content="/o.jpg" property="og:image"><article>'+body+'</article>';
  assert.deepEqual(articlePhotos(page,base,body),['https://example.org/o.jpg','https://example.org/coast.jpeg','https://example.org/large.jpg']);
  const news='<img src="zxcode_01.jpg"><div id="detail"><div><img src="/sea.jpg"></div></div><img src="/footer.jpg">';
  assert.deepEqual(articlePhotos(news,base,news),['https://example.org/sea.jpg']);
  assert.deepEqual(articlePhotos(page+'<article>',base,body),[]);
});
test('accepted item → cache → HTTP thumbnail and original; versions and owners cannot cross',async t=>{
  const store=createZyStore({home:await home(t)});
  const item={title:'海边风景与周末路线',summary:'沿海步道重新开放，适合周末散步。',whyCreated:'你关注本地周末活动。',
    source:{url:base,title:'海滨公园'},verification:'verified',evidence:[{ref:base}],valueScore:0.9};
  const urls=['https://example.org/a.jpg','https://example.org/b.jpg'];
  photoPlans.set(item,{urls,request:photo});
  const service=createZyLife({store,generator:async()=>({items:[item],budgetUsed:0})});
  await service.updateSchedule({budget:{maxModelUnitsPerDay:60}});
  const result=await service.explore({requestId:'photo-explore-1'});
  assert.equal(result.run.result,'ok');
  const routes=createZyLifeRoutes({get:()=>undefined},{service,tickIntervalMs:0,send:(res,status,body)=>Object.assign(res,{status,body})});
  async function get(path){
    const res={setHeader(){}};
    const url=new URL(ROOT+'/feed/items'+path,'http://local.invalid');
    await routes.handle({method:'GET',headers:{}},res,url.pathname,url);
    return res;
  }
  const [entry]=(await get('')).body.items;
  assert.equal(entry.photos.length,1);
  const id=entry.photos[0];
  const path='/'+entry.id+'/photos/'+id;
  assert.deepEqual((await get('/'+entry.id)).body.item.photos,entry.photos);
  const original=await get(path+'/full');
  assert.equal(original.status,200);
  assert.deepEqual(Buffer.from(original.body.data,'base64'),jpg);
  const thumb=Buffer.from((await get(path+'/thumb')).body.data,'base64');
  assert.equal(thumb.readUInt16BE(),0xffd8);
  assert.notDeepEqual(thumb,jpg);
  assert.equal(await readPhoto(store.path+'other',entry,id,true),null);
  assert.equal(await readPhoto(store.path,{...entry,eventVersion:2},id,true),null);
  assert.equal((await get('/'+entry.id+'/photos/0-'+'a'.repeat(64)+'/full')).status,404);
  await trimPhotos(store.path+'.photos',1);
  assert.deepEqual(await readdir(store.path+'.photos'),[]);
  assert.equal((await get('')).body.items[0].photos,undefined);
});
test('broken image falls back to related article, retaining separate attribution',async t=>{
  const path=join(await home(t),'state.json');
  const item={id:'feed-1',source:{url:base}};
  const plan={urls:[base],related:[{url:'https://example.org/park',urls:['https://example.org/b.jpg']}],
    request:async url=>url.href===base?new Response('not an image',{headers:{'Content-Type':'image/jpeg'}}):photo()};
  await cachePhotos(path,[{item,plan}],new AbortController().signal);
  await attachPhotos(path,[item]);
  assert.equal(item.photoSource,plan.related[0].url);
  assert.deepEqual(Buffer.from(await readPhoto(path,item,item.photos[0],true),'base64'),jpg);
});
test('topic lookup sends only a fixed subject and never downloads arbitrary returned origins',async t=>{
  const path=join(await home(t),'state.json');
  const item={id:'feed-2',source:{url:base}};
  const calls=[];
  const plan={urls:[],topic:'骑行 这是私有内容',request:async url=>{
    calls.push(url.href);
    return calls.length===1?Response.json({originalimage:{source:'https://example.org/redirect'},thumbnail:{source:'https://upload.wikimedia.org/wikipedia/commons/b/b5/bike.jpg'}}):photo();
  }};
  await cachePhotos(path,[{item,plan}],new AbortController().signal);
  await attachPhotos(path,[item]);
  assert.deepEqual(calls,['https://en.wikipedia.org/api/rest_v1/page/summary/Cycling','https://upload.wikimedia.org/wikipedia/commons/b/b5/bike.jpg']);
  assert.equal(item.photoSource,'https://en.wikipedia.org/wiki/Cycling');
});
