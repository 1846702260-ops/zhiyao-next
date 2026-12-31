// The existing native tool producer/commit registry strips this reserved
// metadata from other tools. It is not a model report or a new permission.
// Bind the result to its exact committed write/call/step/turn and intended
// UTF-8 bytes. Consumers still check final file/version and their own scope.
import {createHash} from 'node:crypto';
export const NATIVE_WRITE_META='dsh-go/native-write-readback';
export const NATIVE_WRITE_GUIDANCE='完整 write 的真实原生字节匹配回执已核对写入内容；无需仅为证明同一字节再调用 read/hash。没有匹配回执、另有修改、需要核查源资料/业务语义、复制、图像或实际运行/测试时，仍做相应独立验证。';
export function verifiedNativeWrite(call,result,{trusted=false}={}){
  if(!trusted||call?.type!=='tool/call'||result?.type!=='tool/result'||
      !Number.isSafeInteger(call.seq)||!Number.isSafeInteger(result.seq)||call.seq>=result.seq||
      result.sourceEventSeqs?.length!==1||result.sourceEventSeqs[0]!==call.seq)return null;
  const d=call.data,r=result.data,m=r?.message,p=r?.meta?.[NATIVE_WRITE_META];
  if(d?.name!=='write'||!d.callId||!Number.isSafeInteger(d.turn)||!Number.isSafeInteger(d.step)||
      r.turn!==d.turn||r.step!==d.step||r.error||m?.isError!==false||m.role!=='tool'||m.source?.kind!=='tool'||
      m.toolCallId!==d.callId||m.source.callId!==d.callId||
      !p||Object.keys(p).sort().join(',')!=='bytes,callId,sha256,status,v'||
      p.v!==1||p.callId!==d.callId||p.status!=='matches-write'||
      !Number.isSafeInteger(p.bytes)||p.bytes<0||p.bytes>262144||!(/^[a-f0-9]{64}$/.test(p.sha256??'')))return null;
  let args;
  try{args=JSON.parse(d.arguments);}catch{return null;}
  if(!args||typeof args.content!=='string'||typeof args.file_path!=='string'||!args.file_path||
      ['host','sandbox_permissions','offset','limit'].some(k=>Object.hasOwn(args,k)))return null;
  if(Buffer.byteLength(args.content,'utf8')!==p.bytes||createHash('sha256').update(args.content,'utf8').digest('hex')!==p.sha256)return null;
  return {bytes:p.bytes,sha256:p.sha256,callSeq:call.seq,resultSeq:result.seq,kind:'native-write-readback'};
}
