import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createWorkspaceDeliverableReader} from '../bridge/dsh-go-bridge/lib/zy-life/deliverable-reader.js';

async function fixture(t,maxBytes=262144){
  const root=await mkdtemp(join(tmpdir(),'native-work-metadata-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const cwd=join(root,'work');await mkdir(cwd);
  const agent={session:{header:{cwd}}};
  const webCtx={get:n=>n==='sessionController'?{resolveAgent:async id=>{if(id!=='original-chat')throw Error('not found');return {agent};}}:null};
  return {root,cwd,agent,reader:createWorkspaceDeliverableReader({webCtx,maxBytes}),
    input:path=>({chatSessionId:'original-chat',path,expectedCwd:cwd})};
}
test('existing text reader and independently verified current raw-byte metadata remain separate',async t=>{
  const f=await fixture(t);
  await writeFile(join(f.cwd,'result.txt'),'合成结果\n');
  const old=await f.reader.readFile(f.input('result.txt'));
  assert.deepEqual(old,{exists:true,bytes:Buffer.byteLength('合成结果\n'),content:'合成结果\n',truncated:false});
  const bytes=Buffer.from([0,255,7,128]);await writeFile(join(f.cwd,'binary.dat'),bytes);
  assert.deepEqual(await f.reader.readMetadata(f.input('binary.dat')),
    {exists:true,bytes:4,sha256:createHash('sha256').update(bytes).digest('hex')});
  const proof=await f.reader.readMetadata(f.input('result.txt'));
  assert.equal(proof.bytes,old.bytes);assert.equal(Object.hasOwn(proof,'content'),false);
  assert.equal(Object.hasOwn(proof,'realTarget'),false);
});
test('metadata only refuses escaped paths/original cwd changes and never reads entire oversized files',async t=>{
  const f=await fixture(t,4);
  await writeFile(join(f.root,'outside.txt'),'private-example');
  await symlink(join(f.root,'outside.txt'),join(f.cwd,'redirect.txt'));
  await writeFile(join(f.cwd,'big.txt'),'123456');
  assert.equal((await f.reader.readMetadata(f.input('../outside.txt'))).reason,'path-outside-workspace');
  assert.equal((await f.reader.readMetadata(f.input('redirect.txt'))).reason,'path-outside-workspace');
  assert.deepEqual(await f.reader.readMetadata(f.input('big.txt')),{exists:true,bytes:6,reason:'file-too-large'});
  assert.equal((await f.reader.readMetadata(f.input('missing.txt'))).reason,'file-missing');
  f.agent.session.header.cwd=f.root;
  assert.deepEqual(await f.reader.readMetadata(f.input('big.txt')),{exists:false,reason:'workspace-changed'});
  assert.equal((await f.reader.readMetadata({...f.input('big.txt'),chatSessionId:'another-chat'})).reason,'chat-session-not-found');
});
