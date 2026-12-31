// Native viewer is the fixture's actual MemOS service. Output only evidence booleans/counts.
import {pathToFileURL} from 'node:url';
const [name,memosUrl,mode,query]=process.argv.slice(2);
const {probeOwnerMemory,recallOwnerMemory}=await import(pathToFileURL(name));
const v=mode==='probe'?await probeOwnerMemory({memosUrl}):await recallOwnerMemory({memosUrl,query,limit:5});
console.log(JSON.stringify(mode==='probe'?{available:v.available,memoryFingerprint:v.memoryFingerprint,reason:v.reason}: {available:v.available,count:v.hits.length,idCount:v.hits.filter(h=>h.id.startsWith('mem-')).length,hasOld:v.hits.some(h=>h.snippet.includes('青蓝色')),hasNew:v.hits.some(h=>h.snippet.includes('赤红色')),hasForeign:v.hits.some(h=>h.snippet.includes('FOREIGN_OBS_WITNESS')),reason:v.reason}));
