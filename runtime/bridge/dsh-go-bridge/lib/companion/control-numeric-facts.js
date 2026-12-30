// Server-produced arithmetic evidence for an explicit comparison table. No
// model-supplied total is trusted. Unsupported schemas stay on the ordinary
// review path; no new tool authority, model call, or artifact storage.
const MAX_BYTES=65536, MAX_ROWS=100;
const UNIT_ALIASES=new Map([
 ['页','页'],['页数','页'],['page','pages'],['pages','pages'],
 ['元','元'],['人民币','元'],['yuan','yuan'],['cny','CNY'],
 ['件','件'],['个','个'],['本','本'],['册','册'],['次','次'],
 ['分钟','分钟'],['小时','小时'],['天','天'],['min','min'],['minutes','minutes'],
 ['hours','hours'],['days','days'],['公斤','公斤'],['kg','kg'],['克','克'],
 ['公里','公里'],['km','km'],['米','米'],['m','m'],['units','units'],['items','items']
]);
const roles=[
 ['target',/^(?:目标|计划|预算|target|planned|budget)/iu],
 ['actual',/^(?:实际|actual)/iu],
 ['difference',/^(?:差额|差值|差异|difference|delta)/iu],
];
const unitName=s=>UNIT_ALIASES.get(s.trim().toLowerCase())??null;
// Single physical line CSV fields with RFC4180 escaping. Reject multiline and
// unbalanced or unexpected delimiters rather than reinterpret a different cell.
function csvLine(line){
 const out=[];let i=0;
 while(i<=line.length){
   let v='';
   if(line[i]==='"'){
     i++;let closed=false;
     while(i<line.length){
       if(line[i]!=='"'){v+=line[i++];continue;}
       if(line[i+1]==='"'){v+='"';i+=2;continue;}
       i++;closed=true;break;
     }
     if(!closed||i<line.length&&line[i]!==',')return null;
   }else{
     while(i<line.length&&line[i]!==','){if(line[i]==='"')return null;v+=line[i++];}
   }
   out.push(v.trim());
   if(i===line.length)break;
   i++;
 }
 return out;
}
const DEC=/^[+-]?\d{1,12}(?:\.\d{1,8})?$/u;
const SCALE=100000000n;
function decimal(s){
 if(typeof s!=='string'||!DEC.test(s))return null;
 const negative=s[0]==='-';const [whole,fraction='']=s.replace(/^[+-]/u,'').split('.');
 const n=BigInt(whole)*SCALE+BigInt(fraction.padEnd(8,'0'));
 return negative?-n:n;
}
function show(n){
 const a=n<0n?-n:n;
 const fraction=String(a%SCALE).padStart(8,'0').replace(/0+$/u,'');
 return (n<0n?'-':'')+String(a/SCALE)+(fraction?'.'+fraction:'');
}
function column(s){
 const v=s.normalize('NFKC').trim();
 for(const [role,pattern] of roles){
   const prefix=pattern.exec(v);if(!prefix)continue;
   const u=v.slice(prefix[0].length).trim().replace(/^\(([^()]+)\)$/u,'$1').trim();
   return {role,unit:unitName(u)};
 }
 return null;
}
// Require all original quantity tokens in owner order and in the very same
// declared unit. This is a deliberately bounded structured-data verifier,
// not an inference that arbitrary prose/units or the task objective are true.
function ownerQuantities(text,unit){
 if(typeof text!=='string'||text.length>16000)return null;
 const alternatives=[...UNIT_ALIASES].filter(([,u])=>u===unit).map(([u])=>u).sort((a,b)=>b.length-a.length);
 const pattern=new RegExp('(?<![0-9.])([+-]?\\d{1,12}(?:\\.\\d{1,8})?)\\s*(?:'+alternatives.join('|')+')(?![a-z])','giu');
 const found=[...text.normalize('NFKC').matchAll(pattern)].map(m=>decimal(m[1]));
 return found.every(n=>n!==null)?found:null;
}
/** Pure host calculation. The caller must additionally prove actual native
 * origin, native verified write/read/present and current file digest. */
export function inspectComparisonCsv(content, ownerText){
 if(typeof content!=='string'||Buffer.byteLength(content)>MAX_BYTES||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(content))return null;
 const lines=content.replace(/^\uFEFF/u,'').replace(/\r\n/gu,'\n').trimEnd().split('\n');
 if(lines.length<3||lines.length>MAX_ROWS+2||lines.some(v=>!v||v.includes('\r')))return null;
 const table=lines.map(csvLine);
 if(table.some(v=>!v||v.length!==4))return null;
 const headers=table[0], cols=headers.slice(1).map(column);
 if(!/^(?:项目|名称|条目|类别|item|name|category)$/iu.test(headers[0])||cols.some(c=>!c)||new Set(cols.map(c=>c.role)).size!==3)return null;
 const reject=reason=>({v:1,method:'explicit-comparison-csv',state:'unverified',reason});
 if(cols.some(c=>!c.unit)||new Set(cols.map(c=>c.unit)).size!==1)return reject('unit-mismatch');
 const unit=cols[0].unit, at=role=>1+cols.findIndex(c=>c.role===role);
 if(!/^(?:合计|总计|total)$/iu.test(table.at(-1)[0]))return reject('table-shape-mismatch');
 const data=table.slice(1,-1);
 if(data.some(r=>!r[0]||r[0].length>120||/^(?:合计|总计|total)$/iu.test(r[0])))return reject('table-shape-mismatch');
 const numbers=r=>[r[at('target')],r[at('actual')],r[at('difference')]].map(decimal);
 const rows=data.map(numbers), total=numbers(table.at(-1));
 if([...rows,total].some(row=>row.some(n=>n===null)))return reject('table-shape-mismatch');
 const input=ownerQuantities(ownerText,unit), expected=rows.flatMap(([t,a])=>[t,a]);
 if(!input||input.length!==expected.length||input.some((n,i)=>n!==expected[i]))return reject('source-mismatch');
 if(rows.some(([t,a,d])=>a-t!==d))return reject('arithmetic-mismatch');
 const sum=rows.reduce(([t,a,d],[x,y,z])=>[t+x,a+y,d+z],[0n,0n,0n]);
 if(total.some((n,i)=>n!==sum[i])||sum[1]-sum[0]!==sum[2])return reject('arithmetic-mismatch');
 return {v:1,method:'explicit-comparison-csv',state:'verified',unit,rowCount:rows.length,
   formula:'actual-minus-target',target:show(sum[0]),actual:show(sum[1]),difference:show(sum[2])};
}
export function verifyComparisonCsv(content,ownerText){
 const result=inspectComparisonCsv(content,ownerText);
 return result?.state==='verified'?result:null;
}
export function numericFailureText(f){
 if(f?.v!==1||f.method!=='explicit-comparison-csv'||f.state!=='unverified')return null;
 const descriptions={
  'unit-mismatch':'表格数值的单位不一致或未能确认',
  'table-shape-mismatch':'表格汇总结构未能核实',
  'source-mismatch':'表格中的原始数值与本次主人原话未能逐项对应',
  'arithmetic-mismatch':'表格中的差额或合计未通过独立复算',
  'artifact-version-unavailable':'成果文件的当前版本或权限未能再次核对'
 };
 return descriptions[f.reason]?'本次'+descriptions[f.reason]+'，暂不确认合计。':null;
}
export function numericFactText(f){
 if(f?.v!==1||f.method!=='explicit-comparison-csv'||f.state!=='verified'||f.formula!=='actual-minus-target'||
    ![...UNIT_ALIASES.values()].includes(f.unit)||!Number.isSafeInteger(f.rowCount)||f.rowCount<1||f.rowCount>MAX_ROWS)return null;
 const t=decimal(f.target),a=decimal(f.actual),d=decimal(f.difference);
 if(t===null||a===null||d===null||a-t!==d)return null;
 const unit=/^[a-z]/iu.test(f.unit)?' '+f.unit:f.unit;
 const diff=d===0n?'与目标一致':(d>0n?'比目标多':'比目标少')+show(d>0n?d:-d)+unit;
 return '已按表格中原始行逐项复算：目标合计 '+show(t)+unit+'，实际合计 '+show(a)+unit+'，'+diff+'。成果文件可以查看。';
}
