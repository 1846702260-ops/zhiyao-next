// Source media is carried out of band: neither model output nor HTTP clients
// can supply a download URL. Only committed feed items trigger the fetch.
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { constants as flags } from 'node:fs';
import { canonicalPublicDestination, containsPrivateReference } from '../companion/public-web-policy.js';

export const photoPlans = new WeakMap();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const key = item => digest(JSON.stringify([item.id, item.createdAt, item.eventVersion, item.source?.url]));
const maxBytes = 4 * 1024 * 1024;
const ttl = 14 * 86400000;
const namePattern = /^([a-f0-9]{64})-([0-5])-([a-f0-9]{64})(-r)?$/;
const unwanted = /(?:^|[\W_])(?:ads?|banner|advert|logo|icon|qr(?:code)?|zxcode|ewm|avatar|promo|tracking|pixel|share|sprite|recommend|sponsor|placeholder|default|related)(?:[\W_]|$)|广告|二维码|推荐阅读|头像|推广/i;

// The article itself may name a public content-addressed raster. Normalize
// only that opaque path component for privacy checks, never the wire URL.
// The caller must separately compare the original component to owner data.
const contentId = /(^|[/_-])([a-f0-9]{32,128})(?=[/_.-]|$)/gi;
export function photoContentIds(href) {
  try { return [...decodeURIComponent(new URL(href).pathname).matchAll(contentId)].map(m=>m[2].toLowerCase()); }
  catch { return []; }
}
export function photoPrivacyUrl(href) {
  try {
    const u=new URL(href);
    u.pathname=decodeURIComponent(u.pathname).replace(contentId,'$1content-id');
    return u.href;
  } catch { return ''; }
}
export function safePhotoUrl(href) {
  try {
    const u=new URL(href), path=decodeURIComponent(u.pathname);
    return href.length<=500&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
      !u.search&&!u.hash&&!/[?#\\]/.test(href)&&!/[\x00-\x1f\x7f]/.test(path)&&
      !/%[0-9a-f]{2}/i.test(path)&&!u.hostname.endsWith('.onion')&&
      !containsPrivateReference(path)&&!/(?:password|secret|access[_-]?token|api[_-]?key|credential)(?:[/_.-]|$)/i.test(path)&&
      canonicalPublicDestination(photoPrivacyUrl(href));
  } catch { return false; }
}

function attrs(tag) {
  const values = Object.create(null);
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
    values[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4]).trim().replaceAll('&amp;', '&');
  return values;
}

export function articlePhotos(html, base, article) {
  const urls = new Set();
  function add(raw) {
    if (!raw || raw.length > 500 || urls.size >= 10) return;
    try {
      const u = new URL(raw, base);
      if (!safePhotoUrl(u.href) ||
          unwanted.test(decodeURIComponent(u.pathname)) || /\.(svg|gif|ico)$/i.test(u.pathname)) return;
      urls.add(u.href);
    } catch { /* malformed link */ }
  }
  const head = html.split(/<\/head\s*>/i, 1)[0].slice(0, 65536)
    .replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  for (const [tag] of head.matchAll(/<meta\s[^>]{1,2048}>/gi)) {
    const a = attrs(tag);
    if (/^(og:image(:secure_url|:url)?|twitter:image(:src)?)$/i.test(a.property || a.name)) add(a.content);
  }
  // Do not treat a site's general navigation or a multi-story index as an article.
  if ((html.match(/<article\b/gi) || []).length > 1) return [];
  const content = /<div\b[^>]{0,512}\b(?:id|class)=["'](?:detail|article[-_]?content|article[-_]?body|post-content|TRS_Editor|rich_media_content)["'][^>]*>/i.exec(article);
  let body = '';
  if (content) {
    const start = content.index + content[0].length;
    let depth = 1;
    for (const end of article.slice(start).matchAll(/<\/?div\b[^>]*>/gi)) {
      depth += end[0][1] === '/' ? -1 : 1;
      if (!depth) { body = article.slice(start,start+end.index); break; }
    }
  }
  if (!body) body = /<(article|main)\b/i.test(html) ? article : article.match(/<figure\b[^>]*>[\s\S]*?<\/figure>/gi)?.join('') || '';
  for (const [tag] of body.matchAll(/<img\s[^>]{1,4096}>/gi)) {
    const a = attrs(tag);
    if (unwanted.test([a.alt,a.class,a.id].join(' ')) || parseInt(a.width) < 320 || parseInt(a.height) < 180) continue;
    const best = (a['data-srcset'] || a.srcset || '').split(',').map(s => s.trim().split(/\s+/))
      .sort((a,b) => (parseFloat(b[1]) || 0) - (parseFloat(a[1]) || 0))[0][0];
    add(best || a['data-src'] || a['data-original'] || a.src);
  }
  return [...urls];
}

// Pillow runs out of process with no file names or article data in argv.
// Decode only raster formats, reject tracking pixels, animation and oversized canvases.
const makeThumb = `
import io,sys
from PIL import Image,ImageOps
im=Image.open(io.BytesIO(sys.stdin.buffer.read()), formats=['JPEG','PNG','WEBP'])
w,h=im.size
if w*h>16000000 or min(w,h)<180 or max(w,h)<320 or max(w,h)/min(w,h)>3.4 or getattr(im,'is_animated',False): sys.exit(1)
im.thumbnail((640,640))
im=ImageOps.exif_transpose(im).convert('RGB')
im.info.clear()
im.save(sys.stdout.buffer,'JPEG',quality=82)
`;
function thumbnail(raw, signal) {
  return new Promise((resolve,reject) => {
    const child = execFile('/usr/bin/python3', ['-I','-c',makeThumb],
      {signal, timeout:3000, killSignal:'SIGKILL', encoding:'buffer', maxBuffer:512*1024, env:{LANG:'C.UTF-8'}},
      (err,out) => err ? reject(err) : resolve(out));
    child.stdin.on('error', reject);
    child.stdin.end(raw);
  });
}

async function requireLive(plan, signal, related=false) {
  signal.throwIfAborted();
  if (plan.live?.()===false || (related && plan.relatedLive?.()===false) ||
      (plan.valid && !await plan.valid())) throw new DOMException('photo authority changed','AbortError');
  signal.throwIfAborted();
}
async function download(plan, href, signal, related=false) {
  if(!safePhotoUrl(href))return null;
  await requireLive(plan,signal,related);
  const response = await plan.request(new URL(href), signal);
  try {
    await requireLive(plan,signal,related);
    if (response.status !== 200 || !response.body ||
        !/^image\/(jpeg|png|webp)(?:;|$)/i.test(response.headers.get('content-type') || '') ||
        Number(response.headers.get('content-length')) > maxBytes) return null;
    const chunks = [];
    let size = 0;
    for await (const bytes of response.body) {
      signal.throwIfAborted();
      if(plan.live?.()===false||(related&&plan.relatedLive?.()===false))return null;
      size += bytes.length;
      if (size > maxBytes) return null;
      chunks.push(bytes);
    }
    await requireLive(plan,signal,related);
    const original = Buffer.concat(chunks);
    const thumb = await thumbnail(original, signal);
    await requireLive(plan,signal,related);
    const header = Buffer.alloc(4);
    header.writeUInt32BE(thumb.length);
    return {thumbId:digest(thumb), data:Buffer.concat([header,thumb,original])};
  } finally {
    if(response.body&&!response.body.locked) await response.body.cancel().catch(()=>{});
  }
}

// The cache belongs to the existing private owner store. Do not follow
// symbolic links, or read/write through another directory's alias.
async function cacheDir(dir,create=false) {
  try {
    if(create)await fs.mkdir(dir,{recursive:true,mode:0o700});
    const st=await fs.lstat(dir);
    if(!st.isDirectory()||st.isSymbolicLink()||(st.mode&0o077)||
      (typeof process.getuid==='function'&&st.uid!==process.getuid()))return null;
    const real=await fs.realpath(dir);
    if(real!==join(await fs.realpath(dirname(dir)),basename(dir)))return null;
    return real;
  } catch { return null; }
}
function currentFile(st) {
  return st?.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&!(st.mode&0o077)&&
    (typeof process.getuid!=='function'||st.uid===process.getuid())&&
    Date.now()-st.mtimeMs<=ttl;
}
const maxContainer=maxBytes+512*1024+516;
async function readContainer(dir,name) {
  if(!namePattern.test(name)||!await cacheDir(dir))return null;
  try {
    const path=join(dir,name);
    if(!currentFile(await fs.lstat(path)))return null;
    const file=await fs.open(path,flags.O_RDONLY|(flags.O_NOFOLLOW??0));
    try {
      const st=await file.stat();
      if(!currentFile(st)||st.size>maxContainer||st.size<6)return null;
      const data=Buffer.alloc(st.size);
      let read=0;
      while(read<data.length){
        const {bytesRead}=await file.read(data,read,data.length-read,read);
        if(!bytesRead)return null;
        read+=bytesRead;
      }
      const after=await file.stat();
      if(after.size!==st.size||after.mtimeMs!==st.mtimeMs||digest(data)!==namePattern.exec(name)[3]||!await cacheDir(dir))return null;
      let offset=0,source;
      if(name.endsWith('-r')) {
        offset=data.subarray(0,512).indexOf(10)+1;
        if(!offset)return null;
        source=data.toString('utf8',0,offset-1);
        if(!safePhotoUrl(source))return null;
      }
      if(offset+4>data.length)return null;
      const length=data.readUInt32BE(offset);offset+=4;
      if(!length||length>512*1024||data.length-offset-length<1||data.length-offset-length>maxBytes)return null;
      return {source,thumb:data.subarray(offset,offset+length),original:data.subarray(offset+length)};
    } finally { await file.close(); }
  } catch { return null; }
}
export async function trimPhotos(dir, limit = 96 * 1024 * 1024) {
  dir=await cacheDir(dir);
  if(!dir)return;
  const files = [];
  for (const name of await fs.readdir(dir)) {
    if (!namePattern.test(name) && !/^[a-f0-9-]{36}\.part$/.test(name)) continue;
    const path = join(dir,name);
    const stat = await fs.lstat(path).catch(() => null);
    if(stat?.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1)files.push({path,size:stat.size,at:stat.mtimeMs});
  }
  let bytes = 0;
  for (const file of files.sort((a,b) => b.at - a.at)) {
    if ((Date.now() - file.at > ttl || (bytes += file.size) > limit)&&await cacheDir(dir))
      await fs.unlink(file.path).catch(() => {});
  }
}
async function putPhoto(dir,prefix,slot,photo,plan,signal,related=false) {
  await requireLive(plan,signal,related);
  if(!await cacheDir(dir))return false;
  if(related&&!safePhotoUrl(photo.source))return false;
  const data=related?Buffer.concat([Buffer.from(photo.source+'\n'),photo.data]):photo.data;
  const tmp=join(dir,randomUUID()+'.part');
  try {
    await fs.writeFile(tmp,data,{flag:'wx',mode:0o600});
    await requireLive(plan,signal,related);
    if(!await cacheDir(dir))return false;
    await fs.rename(tmp,join(dir,prefix+'-'+slot+'-'+digest(data)+(related?'-r':'')));
    return true;
  } finally { if(await cacheDir(dir))await fs.unlink(tmp).catch(()=>{}); }
}

export async function cachePhotos(path, jobs, parent) {
  if (!path || !jobs.length) return;
  const dir = await cacheDir(path+'.photos',true);
  if(!dir)return;
  const signal = AbortSignal.any([parent, AbortSignal.timeout(7500)]);
  let attempts = 0;
  const sourceWindow = AbortSignal.any([signal,AbortSignal.timeout(4500)]);
  // Interleave articles so each gets a chance at a cover before a second photo.
  const queue = jobs.map(({item,plan}) => ({prefix:key(item),plan,ids:new Set()}));
  for (let n=0; n<10 && !sourceWindow.aborted; n++) {
    for (const {prefix,plan,ids} of queue) {
      const href = plan.urls[n];
      if (!href || ids.size >= 6 || sourceWindow.aborted || attempts >= 12) continue;
      attempts++;
      try {
        const itemSignal=AbortSignal.any([sourceWindow,AbortSignal.timeout(1800)]);
        const photo = await download(plan,href,itemSignal);
        if (!photo || ids.has(photo.thumbId)) continue;
        if(await putPhoto(dir,prefix,ids.size,photo,plan,itemSignal))ids.add(photo.thumbId);
      } catch { /* optional image unavailable */ }
    }
  }
  let remaining = 8;
  // A related image has its own attribution; it never becomes article evidence.
  for (const {prefix,plan,ids} of queue) {
    if (ids.size || signal.aborted || remaining <= 0 || plan.relatedLive?.()===false) continue;
    try {
      const itemSignal=AbortSignal.any([signal,AbortSignal.timeout(3200)]);
      const photo = await findRelated({...plan,request:async(url,abort)=>{
        await requireLive(plan,abort,true);
        if (remaining-- <= 0) throw Error('photo request limit');
        return plan.request(url,abort);
      }},itemSignal);
      if(photo)await putPhoto(dir,prefix,0,photo,plan,itemSignal,true);
    } catch { /* optional image unavailable */ }
  }
  await trimPhotos(dir);
}

export async function attachPhotos(path, items) {
  if (!path || !items.length) return;
  for(const item of items){delete item.photos;delete item.photoSource;}
  const dir=await cacheDir(path+'.photos');
  if(!dir)return;
  const names=await fs.readdir(dir).catch(()=>[]);
  const byKey = new Map();
  const wanted = new Set(items.map(key));
  for (const name of names.sort()) {
    const m = namePattern.exec(name);
    if (!m || !wanted.has(m[1])) continue;
    const stat = await fs.lstat(join(dir,name)).catch(() => null);
    if (!currentFile(stat)||stat.size>maxContainer) continue;
    if (!byKey.has(m[1])) byKey.set(m[1],[]);
    byKey.get(m[1]).push(name);
  }
  for (const item of items) {
    const list=byKey.get(key(item))??[];
    const originals=list.filter(n=>!n.endsWith('-r'));
    const slots=new Set();
    const photos=[];
    for(const n of originals){
      const slot=namePattern.exec(n)[2];
      if(slots.has(slot)||photos.length>=6)continue;
      slots.add(slot);photos.push(n.slice(65));
    }
    if(photos.length){item.photos=photos;continue;}
    for(const n of list.filter(n=>n.endsWith('-r'))){
      const related=await readContainer(dir,n);
      if(!related?.source)continue;
      item.photoSource=related.source;item.photos=[n.slice(65)];break;
    }
  }
}

export async function readPhoto(path, item, id, full) {
  const name = key(item)+'-'+id;
  if (!path || !namePattern.test(name)) return null;
  const container=await readContainer(path+'.photos',name);
  return container?(full?container.original:container.thumb).toString('base64'):null;
}

// Only send fixed public encyclopedia subjects. Never relay the owner's
// instruction, generated summary, or an arbitrary model-selected search URL.
const subjects = [
  [/航天|宇航|spacecraft/i,'Spacecraft'],[/人工智能|大模型|\bAI\b|DeepSeek/i,'Artificial_intelligence'],
  [/机器人|robot/i,'Robot'],[/芯片|半导体|semiconductor/i,'Integrated_circuit'],
  [/开源|编程|软件|开发者|Linux|GitHub/i,'Computer_programming'],[/手机|智能机|smartphone/i,'Smartphone'],
  [/骑行|自行车|cycling/i,'Cycling'],[/高铁|铁路/i,'High-speed_rail'],[/旅游|旅行|度假/i,'Tourism'],
  [/海滩|海岸|海滨/i,'Beach'],[/地震|earthquake/i,'Earthquake'],[/台风|飓风|typhoon/i,'Tropical_cyclone'],
  [/天气|气象|降雨/i,'Weather'],[/婚姻|结婚|婚礼/i,'Wedding'],[/汽车|新能源车/i,'Car'],
  [/金融|股市|证券/i,'Stock_exchange'],[/医疗|健康|医院/i,'Medicine'],[/摄影|相册/i,'Photography'],
  [/足球/i,'Association_football'],[/篮球/i,'Basketball'],[/烹饪|美食/i,'Cooking'],
  [/电影|影院/i,'Cinema'],[/音乐|演唱会/i,'Music'],[/教育|学校|教学/i,'Education'],
];

export async function findRelated(plan, signal) {
  await requireLive(plan,signal,true);
  for (const source of plan.related || []) {
    for (const url of source.urls.slice(0,2)) {
      try {
        const photo = await download(plan,url,signal,true);
        if (photo) return {...photo,source:source.url};
      } catch { signal.throwIfAborted(); }
    }
  }
  const subject = subjects.find(([pattern]) => pattern.test(plan.topic))?.[1];
  if (!subject) return;
  await requireLive(plan,signal,true);
  const response = await plan.request(new URL('https://en.wikipedia.org/api/rest_v1/page/summary/'+subject),signal);
  if (response.status !== 200 || !response.headers.get('content-type')?.includes('json')) {
    await response.body?.cancel();
    return;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    if(plan.relatedLive?.()===false||(size += chunk.length) > 65536)return;
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString());
  for (const raw of [data.originalimage?.source,data.thumbnail?.source]) {
    if (!raw || !/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\//.test(raw) || /\.svg|logo|icon/i.test(raw)) continue;
    try {
      const photo = await download(plan,raw,signal,true);
      if (photo) return {...photo,source:'https://en.wikipedia.org/wiki/'+subject};
    } catch { signal.throwIfAborted(); }
  }
}
