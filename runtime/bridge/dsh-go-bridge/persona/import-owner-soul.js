// Offline, authorized E deployment step. Never logs private SOUL content.
import {readFileSync} from 'node:fs';
import {createPersonaProfile} from './profile.js';
const args=process.argv.slice(2);
const val=k=>args[args.indexOf(k)+1];
if(!args.includes('--confirm-owner-source')||!args.includes('--dsh-home')||!args.includes('--input')||!args.includes('--expected-revision'))throw Error('Explicit import authorization, DSH_HOME, source and expected revision required');
const profile=createPersonaProfile({home:val('--dsh-home')});
const result=profile.importOwnerSource(JSON.parse(readFileSync(val('--input'),'utf8')),Number(val('--expected-revision')));
console.log(JSON.stringify({ok:true,revision:result.revision,source:result.source}));
