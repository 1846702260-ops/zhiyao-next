import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
const out=await build({entryPoints:['viewer-client.js'],format:'esm',bundle:true,write:false,minify:true,legalComments:'inline',target:'safari16'});
const html=`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob: data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=4"><style>body{margin:0;background:#111}#screen{position:fixed;inset:0}</style></head><body><div id="screen"></div><script type="module">${out.outputFiles[0].text}</script></body></html>`;
await writeFile('screen.html',html);
console.log(createHash('sha256').update(html).digest('hex'));
