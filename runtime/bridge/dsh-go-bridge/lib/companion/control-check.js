// Only applied to the bridge's own current-turn notices. Never interpret
// expressions in ordinary chat, tool output, or historical messages.
export const directPrefix = '本轮已核实的只读结果：';
export const receiptPrefix = '本轮补充的唯一有效回执：';
export const formulaPrefix = '本轮数值复核：';
export const failed = '这次计算没有通过核对，我暂时不能确认合计。';
const verifiedArtifactLine='本次原生成果已取得完整文件交付和计划验收证据。';
export const artifactReviewFailed='成果文件已有实际交付和计划验收记录，可以查看原成果；这次口头数值未通过独立复核，暂不确认合计。';

export function calculationHint(note, brief, {verifiedArtifact=false}={}) {
  const requested = text => /计算|算出|合计|总计|总时间|总费用|总价|总时长|列出.*算式/.test(text) && /\d/.test(text);
  if (!requested(note) && !requested(brief)) return '';
  const numbers = [...new Set((brief+' '+note).match(/\d+(?:\.\d+)?/g) ?? [])];
  return formulaPrefix+JSON.stringify(numbers)+'\n'+(verifiedArtifact?verifiedArtifactLine+'\n':'')+(/算式|列式/.test(brief+' '+note)?'展示算式。':'')+'所有派生数值必须用宿主计算标记，禁止直接写出估算的答案。' +
    '语法示例（只示范标记写法，禁止照抄数值或结果）：总价写 [[n:2*60]]元，总分钟写 [[min:2*60]]（宿主自动显示分钟和时分）。' +
    '仅用上述原始数值和常数0、1、2、60、100，支持括号和四则运算。'+
    '标记外只能写列出的原始数值及0、1、2、60、100；证据或回执里已经算好的时长、合计、金额、单价等派生数值不得写在标记外，也不能作为算式操作数，需要时用原始数值重新列式。'+
    '不要用数字编号列表，不要重复手算结果。\n';
}

// Exact rational arithmetic, no eval. Limit the grammar, operands, and
// nesting by bounding expression length before recursive descent.
function evaluate(text, allowed) {
  if (text.length > 160 || /[^0-9.()+*/×÷−\s-]/u.test(text)) throw Error('syntax');
  const input = text.replaceAll('×','*').replaceAll('÷','/').replaceAll('−','-');
  let i=0;
  const peek=()=>{while (/\s/.test(input[i]??'')) i++; return input[i];};
  function atom() {
    if (peek()==='(') {
      i++;
      const result=sum();
      if (peek()!==')') throw Error('parenthesis');
      i++;
      return result;
    }
    const token=/^\d+(?:\.\d+)?/.exec(input.slice(i))?.[0];
    if (!token || token.length>16 || !allowed.has(token)) throw Error('operand');
    i+=token.length;
    return [BigInt(token.replace('.','')),10n**BigInt(token.split('.')[1]?.length??0)];
  }
  function product() {
    let [a,b]=atom();
    while (peek()==='*' || peek()==='/') {
      const op=input[i++];
      const [c,d]=atom();
      if (op==='*') { a*=c; b*=d; }
      else { if (!c) throw Error('zero'); a*=d; b*=c; }
    }
    return [a,b];
  }
  function sum() {
    let [a,b]=product();
    while (peek()==='+' || peek()==='-') {
      const op=input[i++];
      const [c,d]=product();
      a=a*d+(op==='+'?1n:-1n)*b*c;
      b*=d;
    }
    return [a,b];
  }
  const [a,b]=sum();
  if (peek()!==undefined) throw Error('trailing input');
  return b<0n?[-a,-b]:[a,b];
}

export function renderReport(text, numbers, show=false) {
  try {
    const allowed=new Set([...numbers,'0','1','2','60','100']);
    const marker=/\[\[(n|min):([^\[\]]{1,160})\]\]/g;
    // Permit a zero baseline and a single unit in rate labels. Other
    // bare derived quantities must still go through the evaluator.
    const prose=text.replace(marker,' ').normalize('NFKC')
      .replace(/(?<![\d.])0(?=元|分钟|小时)/gu,'零')
       .replace(/(每(?:省|节省|少用)?)1(?=小时|分钟|天|次|公里)/gu,'$1一')
      // Ordinal labels are not derived quantities. Keep all actual amounts
      // behind the operand guard; a unit/decimal suffix is never an ordinal.
      .replace(/((?:第|示例|方案|项目|类别|情形|步骤)\s*)([12])(?![0-9.元分钟小时天次%％公斤])/gu,(_,label,n)=>label+(n==='1'?'一':'二'));
    if (prose.includes('[[') || prose.includes(']]') ||
        (prose.match(/\d+(?:\.\d+)?/g)??[]).some(x=>!numbers.includes(x))) return failed;
    let count=0;
    const rendered=text.replace(marker,(_,kind,expr)=>{
      if (++count>64 || !/[+*/×÷−-]/u.test(expr)) throw Error('missing calculation');
      const [a,b]=evaluate(expr,allowed);
      const prefix=show?expr.replace(/\s/g,'').replaceAll('*','×').replaceAll('/','÷')+' = ':'';
      if (kind==='min') {
        if (a<0n || a%b) throw Error('non-integral duration');
        const m=a/b;
        return prefix+m+'分钟（'+m/60n+'小时'+m%60n+'分）';
      }
      if (a%b===0n) return prefix+String(a/b);
      const value=a<0n?-a:a;
      const scaled=(value*200n+b)/(2n*b);
      return prefix+(value*100n%b?'约':'')+(a<0n?'-':'')+scaled/100n+'.'+String(scaled%100n).padStart(2,'0');
    });
    return count ? rendered : failed;
  } catch { return failed; }
}

export function transformFor(messages) {
  const last=messages?.findLast(m=>m.role!=='developer' && m.source?.kind!=='runtime-context' && m.source?.kind!=='plugin:memos-local-memory');
  if (last?.source?.kind!=='plugin:dsh-go-bridge' || last.source.form!=='notice') return;
  const text=last.content?.[0]?.text;
  if (text?.startsWith(directPrefix)) return text.slice(directPrefix.length);
  if (text?.startsWith(receiptPrefix)) {
    const accepted=text.slice(receiptPrefix.length).startsWith('补充已写入');
    return accepted?'已把这条补充写入任务，最终复核时会一起考虑。':'未确认这条补充已写入任务，请先查看当前任务状态。';
  }
  if (text?.startsWith(formulaPrefix)) {
    const numbers=JSON.parse(text.slice(formulaPrefix.length).split('\n',1)[0]);
    const lines=text.split('\n',4),verifiedArtifact=lines[1]===verifiedArtifactLine;
    const fallback=verifiedArtifact?artifactReviewFailed:failed;
    const show=lines[verifiedArtifact?2:1]?.startsWith('展示算式。')===true;
    const transform=answer=>{const result=renderReport(answer,numbers,show);return result===failed?fallback:result;};
    transform.failure=fallback;return transform;
  }
}

// Keep streaming ordinary turns. Buffer only the protected text so a wrong
// delta cannot briefly appear before the durable block replaces it.
export async function* checkedStream(stream, transform) {
  let text='', invalid=false;
  for await (const chunk of stream) {
    if (chunk.type==='usage') yield chunk;
    if (chunk.type==='block-end') {
      if (chunk.block.type==='text' && text.length+chunk.block.text.length<=32768)
        text+=chunk.block.text;
      else if (chunk.block.type!=='reasoning') invalid=true;
    }
    if (chunk.type!=='finish') continue;
    if (chunk.reason.kind==='error') {
      yield {type:'finish',reason:chunk.reason};
      return;
    }
    const answer=!invalid && chunk.reason.kind==='stop' ? transform(text) : (transform.failure??failed);
    yield* receiptStream(answer,chunk.reason.kind==='max-tokens'?chunk.reason:{kind:'stop'});
    return;
  }
  throw Error('Incomplete review stream');
}

// A receipt is local state. No upstream inference or tool execution is needed.
export async function* receiptStream(text,reason={kind:'stop'}) {
  yield {type:'block-start',index:0,blockType:'text'};
  yield {type:'text-delta',index:0,text};
  yield {type:'block-end',index:0,block:{type:'text',text}};
  yield {type:'finish',reason};
}
