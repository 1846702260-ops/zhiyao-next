// Source media is carried out of band: neither model output nor HTTP clients
// can supply a download URL. Only committed feed items trigger the fetch.
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';

export const photoPlans = new WeakMap();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const key = item => digest(JSON.stringify([item.id, item.createdAt, item.eventVersion, item.source?.url]));
const maxBytes = 4 * 1024 * 1024;
const ttl = 14 * 86400000;
const namePattern = /^([a-f0-9]{64})-([0-5])-([a-f0-9]{64})(-r)?$/;
const unwanted = /(?:^|[\W_])(?:ads?|banner|advert|logo|icon|qr(?:code)?|zxcode|ewm|avatar|promo|tracking|pixel|share|sprite|recommend|sponsor|placeholder|default|related)(?:[\W_]|$)|广告|二维码|推荐阅读|头像|推广/i;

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
      if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.port ||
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

async function download(plan, href, signal) {
  const response = await plan.request(new URL(href), signal);
  if (response.status !== 200 || !/^image\/(jpeg|png|webp)(?:;|$)/i.test(response.headers.get('content-type') || '') ||
      Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    if (size > maxBytes) return null;
    chunks.push(bytes);
  }
  const original = Buffer.concat(chunks);
  const thumb = await thumbnail(original, signal);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(thumb.length);
  return {id:digest(thumb), data:Buffer.concat([header,thumb,original])};
}

export async function trimPhotos(dir, limit = 96 * 1024 * 1024) {
  const files = [];
  for (const name of await fs.readdir(dir)) {
    if (!namePattern.test(name) && !/^[a-f0-9-]{36}\.part$/.test(name)) continue;
    const path = join(dir,name);
    const stat = await fs.stat(path).catch(() => null);
    if (stat) files.push({path, size:stat.size, at:stat.mtimeMs});
  }
  let bytes = 0;
  for (const file of files.sort((a,b) => b.at - a.at)) {
    if (Date.now() - file.at > ttl || (bytes += file.size) > limit) await fs.unlink(file.path).catch(() => {});
  }
}

export async function cachePhotos(path, jobs, parent) {
  if (!path || !jobs.length) return;
  const dir = path + '.photos';
  const signal = AbortSignal.any([parent, AbortSignal.timeout(7500)]);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  let attempts = 0;
  const sourceWindow = AbortSignal.any([signal,AbortSignal.timeout(4500)]);
  // Interleave articles so each gets a chance at a cover before a second photo.
  const queue = jobs.map(({item,plan}) => ({prefix:key(item),plan,ids:new Set()}));
  for (let n=0; n<10 && !sourceWindow.aborted; n++) {
    for (const {prefix,plan,ids} of queue) {
      const href = plan.urls[n];
      if (!href || ids.size >= 6 || sourceWindow.aborted || attempts >= 12) continue;
      attempts++;
      const tmp = join(dir, randomUUID()+'.part');
      try {
        const photo = await download(plan,href,AbortSignal.any([sourceWindow,AbortSignal.timeout(1800)]));
        if (!photo || ids.has(photo.id)) continue;
        await fs.writeFile(tmp,photo.data,{flag:'wx',mode:0o600});
        await fs.rename(tmp,join(dir,prefix+'-'+ids.size+'-'+photo.id));
        ids.add(photo.id);
      } catch { await fs.unlink(tmp).catch(() => {}); }
    }
  }
  let remaining = 8;
  // A related image has its own attribution; it never becomes article evidence.
  for (const {prefix,plan,ids} of queue) {
    if (ids.size || signal.aborted || remaining <= 0) continue;
    const tmp = join(dir,randomUUID()+'.part');
    try {
      const photo = await findRelated({...plan,request:(url,abort)=>{
        if (remaining-- <= 0) throw Error('photo request limit');
        return plan.request(url,abort);
      }},AbortSignal.any([signal,AbortSignal.timeout(3200)]));
      if (!photo) continue;
      const source = Buffer.from(photo.source+'\n');
      await fs.writeFile(tmp,Buffer.concat([source,photo.data]),{flag:'wx',mode:0o600});
      await fs.rename(tmp,join(dir,prefix+'-0-'+photo.id+'-r'));
    } catch { await fs.unlink(tmp).catch(() => {}); }
  }
  await trimPhotos(dir);
}

export async function attachPhotos(path, items) {
  if (!path || !items.length) return;
  const names = await fs.readdir(path+'.photos').catch(() => []);
  const byKey = new Map();
  const wanted = new Set(items.map(key));
  for (const name of names.sort()) {
    const m = namePattern.exec(name);
    if (!m || !wanted.has(m[1])) continue;
    const stat = await fs.stat(join(path+'.photos',name)).catch(() => null);
    if (!stat || Date.now()-stat.mtimeMs > ttl) continue;
    if (!byKey.has(m[1])) byKey.set(m[1],[]);
    byKey.get(m[1]).push(name.slice(65));
  }
  for (const item of items) {
    const photos = byKey.get(key(item));
    if (!photos) continue;
    if (photos[0].endsWith('-r')) {
      const file = await fs.open(join(path+'.photos',key(item)+'-'+photos[0]),'r').catch(() => null);
      if (!file) continue;
      try {
        const buf = Buffer.alloc(512);
        await file.read(buf,0,512,0);
        const end = buf.indexOf(10);
        if (end < 0) continue;
        item.photoSource = buf.toString('utf8',0,end);
      } catch { continue; } finally { await file.close(); }
    }
    item.photos = photos;
  }
}

export async function readPhoto(path, item, id, full) {
  const name = key(item)+'-'+id;
  if (!path || !namePattern.test(name)) return null;
  try {
    const file = await fs.open(join(path+'.photos',name),'r');
    try {
      const stat = await file.stat();
      if (Date.now()-stat.mtimeMs > ttl) return null;
      let offset = 0;
      if (id.endsWith('-r')) {
        const buf = Buffer.alloc(512);
        await file.read(buf,0,512,0);
        offset = buf.indexOf(10)+1;
        if (!offset) return null;
      }
      const header = Buffer.alloc(4);
      await file.read(header,0,4,offset);
      offset += 4;
      const length = header.readUInt32BE();
      const size = full ? stat.size-offset-length : length;
      if (!length || length>512*1024 || size<1 || size>maxBytes) return null;
      const data = Buffer.alloc(size);
      const {bytesRead} = await file.read(data,0,size,full ? offset+length : offset);
      return bytesRead === size ? data.toString('base64') : null;
    } finally { await file.close(); }
  } catch { return null; }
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
  for (const source of plan.related || []) {
    for (const url of source.urls.slice(0,2)) {
      try {
        const photo = await download(plan,url,signal);
        if (photo) return {...photo,source:source.url};
      } catch { signal.throwIfAborted(); }
    }
  }
  const subject = subjects.find(([pattern]) => pattern.test(plan.topic))?.[1];
  if (!subject) return;
  const response = await plan.request(new URL('https://en.wikipedia.org/api/rest_v1/page/summary/'+subject),signal);
  if (response.status !== 200 || !response.headers.get('content-type')?.includes('json')) {
    await response.body?.cancel();
    return;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 65536) return;
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString());
  for (const raw of [data.originalimage?.source,data.thumbnail?.source]) {
    if (!raw || !/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\//.test(raw) || /\.svg|logo|icon/i.test(raw)) continue;
    try {
      const photo = await download(plan,raw,signal);
      if (photo) return {...photo,source:'https://en.wikipedia.org/wiki/'+subject};
    } catch { signal.throwIfAborted(); }
  }
}
