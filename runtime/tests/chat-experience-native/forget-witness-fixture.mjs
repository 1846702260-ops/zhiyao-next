// Synthetic service for compaction wire testing only. It supplies the exact
// durable native message ID; actual SQLite deletion+restart is tested in
// memos-audit/foreground-retrieval/native-growth.test.mjs.
import {readFileSync} from 'node:fs';
export const name='test-compaction-forget-witness';
export function apply(ctx){
 ctx.provide('zyCuratedMemory',Object.freeze({forgetTombstones(){
   try{return [{source_id:readFileSync(process.env.ZY_TEST_FORGET_WITNESS,'utf8').trim()}];}
   catch(e){if(e.code==='ENOENT')return [];throw e;}
 }}));
}
