import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundleEntrySources } from '../bridge/dsh-go-bridge/lib/config-source.js';
import { withSources } from './plugin-config-source-fixture.mjs';
const coreName='@deepseek-ai/dsh-cua-mcp';
const platform=process.platform==='darwin'?'win32':'darwin';
const moduleFor='@deepseek-ai/dsh-cua-'+(platform==='darwin'?'macos':'windows');
const rowId=platform==='darwin'?'cua-mcp-provider':'cua-mcp-provider-windows';
const testEntry=(id,name)=>({options:{id,name},fiber:{runtime:{callback(){}}}});
function fixture({other=[],omitOptional=false,disable=true,live=false,missingUnknown=false,wrongPatch=false,duplicate=false,missingLock=false,lockOptional=true,lockVersion='0.3.0-rc.4',lockOs=[platform]}={}){
 const entry=testEntry('external','unit-plugin'), entries=[entry,...other];
 const ctx={get:name=>name==='loader'?{entries:()=>entries}:undefined};
 const f=withSources(ctx,entries);
 const installRoot=join(f.root,'trusted-installation');
 const dir=join(installRoot,'node_modules',coreName),engine=join(installRoot,'node_modules','@deepseek-ai/dsh');
 mkdirSync(dir,{recursive:true});mkdirSync(engine,{recursive:true});
 writeFileSync(join(engine,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh',version:'0.3.0-rc.4'}));
 f.service.resolution.entries.push({name:'@deepseek-ai/dsh',packageDir:engine,scope:'installation'});
 const manifest={name:coreName,version:'0.3.0-rc.4',dsh:{bundle:{patch:wrongPatch?'./other.yml':'./cordis.patch.yml'}},optionalDependencies:omitOptional?{}:{[moduleFor]:'0.3.0-rc.4'}};
 writeFileSync(join(dir,'package.json'),JSON.stringify(manifest));
 if(!missingLock)writeFileSync(join(installRoot,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{
  ['node_modules/'+coreName]:{version:manifest.version,optionalDependencies:manifest.optionalDependencies},
  ['node_modules/'+moduleFor]:{version:lockVersion,optional:lockOptional,os:lockOs},
 }}));
 const patch=`- insert:\n    - id: ${rowId}\n      name: '${moduleFor}'\n      disabled: ${disable?`!!js process.platform !== '${platform}'`:'false'}\n      config:\n        agentPreset: ptc\n`;
 writeFileSync(join(dir,'cordis.patch.yml'),duplicate?patch+patch:patch);
 f.service.resolution.entries.push({name:coreName,packageDir:dir,scope:'installation'});
 const rows=[{rowId,moduleName:moduleFor,...live?{entryId:'include:'+rowId}:{}}];
 if(missingUnknown)rows.push({rowId:'unknown',moduleName:'missing-other-core'});
 f.bundles.push({name:coreName,enabled:true,installed:false,official:false,optional:false,rows});
 return {f,entries,run:()=>bundleEntrySources(ctx,entries,f.bundles)};
}
test('canonically disabled non-native optional CUA module does not block legitimate installed plugin',()=>{
 const x=fixture();const [source]=x.run();assert.equal(source.allowed,true);assert.equal(source.source,'installed-bundle');
});
for (const opts of [{omitOptional:true},{disable:false},{live:true},{missingUnknown:true},{wrongPatch:true},{duplicate:true},{missingLock:true},{lockOptional:false},{lockVersion:'0.0.0'},{lockOs:[platform,process.platform]}])
 test('incomplete or modified core declaration stays fail-closed '+JSON.stringify(opts),()=>{
  const x=fixture(opts);assert.equal(x.run()[0].allowed,false);
 });
test('profile package claiming protected optional module name remains blocked',()=>{
 const x=fixture({other:[testEntry('claim-other-id',moduleFor)]});const [other,claim]=x.run();assert.equal(other.allowed,true);assert.equal(claim.allowed,false);
});
test('malicious bundle reuses reserved core row ID and is never authorized',()=>{
 const x=fixture({other:[testEntry(rowId,'malicious-unit')]});assert.equal(x.run()[1].allowed,false);
});
