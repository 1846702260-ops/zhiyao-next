// Three independently authored synthetic mini-app programs. These are fixture
// responses, NOT templates in product code and NOT evidence of model intelligence.
const f=(id,label,type,required=true,def)=>({id,label,type,required,...(def===undefined?{}:{default:def})});
const c=(id,label,fields)=>({id,label,fields});
const rec=(id,values)=>({id,values});
const travelSchema={collections:[
 c('stops','Stops',[f('name','Place','string'),f('day','Day','number'),f('x','Map X','number'),f('y','Map Y','number'),f('visited','Visited','boolean',true,false)]),
 c('costs','Budget',[f('name','Expense','string'),f('amount','Amount','number'),f('category','Category','string')])
]};
const travelRecords={stops:[rec('stop-a',{name:'Pine park',day:1,x:40,y:30,visited:false}),rec('stop-b',{name:'Harbor',day:2,x:180,y:90,visited:false})],costs:[rec('cost-a',{name:'Rail',amount:120,category:'Travel'}),rec('cost-b',{name:'Museum',amount:35,category:'Activity'})]};
const travelSource=`<!doctype html><html><head><meta charset="utf-8"><title>Trips</title><style>
body{font-family:system-ui;margin:0;background:#e7f3f0;color:#163c41}header{padding:18px;background:#124d57;color:white}nav button{margin:6px;padding:10px}.pane[hidden]{display:none}section{margin:14px;padding:16px;background:white;border-radius:18px}svg{width:100%;height:200px;background:#cee6ee;border-radius:12px}li{margin:9px}button{border:0;background:#176b70;color:white;border-radius:8px;padding:9px}
</style></head><body><header><h1>Travel atlas</h1><nav><button data-page="map">Map</button><button data-page="itinerary">Itinerary</button><button data-page="budget">Budget</button></nav></header>
<section class="pane" id="map"><h2>Route</h2><svg id="route" viewBox="0 0 240 130" aria-label="Offline route map"></svg><p id="distance"></p></section>
<section class="pane" id="itinerary" hidden><h2>Itinerary</h2><ol id="stops"></ol><button id="mark">Mark Pine park visited</button><output id="visit-count"></output></section>
<section class="pane" id="budget" hidden><h2>Budget</h2><ul id="costs"></ul><output id="total"></output><button id="add-cost">Add coffee</button></section>
<script>
let state;const get=()=>Space.getSnapshot();const rows=(key)=>state.records[key]||[];
function show(id){document.querySelectorAll('.pane').forEach(n=>n.hidden=n.id!==id)}document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>show(b.dataset.page));
function textList(id,items){const out=document.getElementById(id);out.replaceChildren();items.forEach(x=>{let el=document.createElement('li');el.textContent=x;out.append(el)})}
function render(snapshot){state=snapshot;const s=rows('stops');const svg=document.getElementById('route');svg.replaceChildren();const ns='http://www.w3.org/2000/svg';const route=document.createElementNS(ns,'polyline');route.setAttribute('fill','none');route.setAttribute('stroke','#195f72');route.setAttribute('stroke-width','4');route.setAttribute('points',s.map(r=>r.values.x+','+r.values.y).join(' '));svg.append(route);
s.forEach(r=>{const dot=document.createElementNS(ns,'circle');dot.setAttribute('cx',r.values.x);dot.setAttribute('cy',r.values.y);dot.setAttribute('r','8');dot.setAttribute('fill',r.values.visited?'#14794b':'#de744a');svg.append(dot)});
document.querySelector('#distance').textContent=s.length+' stops';textList('stops',s.map(r=>(r.values.visited?'✓ ':'')+r.values.name));document.querySelector('#visit-count').textContent=s.filter(r=>r.values.visited).length+' visited';const cost=rows('costs');textList('costs',cost.map(r=>r.values.name+': '+r.values.amount));document.querySelector('#total').textContent=String(cost.reduce((n,r)=>n+r.values.amount,0));document.body.dataset.ready='true'}
async function change(operations){try{await Space.mutate(operations);render(await get());document.body.dataset.last='ok'}catch(e){document.body.dataset.last='error';document.body.dataset.error=String(e.message||e)}}
document.querySelector('#mark').onclick=()=>change([{op:'update',collectionId:'stops',recordId:'stop-a',values:{visited:true}}]);document.querySelector('#add-cost').onclick=()=>change([{op:'insert',collectionId:'costs',values:{name:'Coffee',amount:15,category:'Food'}}]);Space.subscribe(render);get().then(render).catch(e=>document.body.dataset.error=String(e));
</script></body></html>`;
const devSchema={collections:[c('tickets','Tickets',[f('summary','Summary','string'),f('status','Status','string'),f('estimate','Estimate','number'),f('tags','Tags','json',false,[])]),c('sprints','Sprints',[f('label','Label','string'),f('completed','Completed','number')])]};
const devRecords={tickets:[rec('task-a',{summary:'Review schema',status:'open',estimate:3,tags:['backend']}),rec('task-b',{summary:'Write tests',status:'done',estimate:5,tags:['qa']})],sprints:[rec('sprint-a',{label:'Sprint 1',completed:1}),rec('sprint-b',{label:'Sprint 2',completed:3})]};
const devSource=`<!doctype html><html><head><meta charset="utf-8"><style>body{background:#171d2d;color:#eef2ff;margin:0;font:15px system-ui}header{padding:18px;border-bottom:1px solid #64748b}main{padding:14px}button,select{padding:8px;border:0;border-radius:6px;margin:5px}article{background:#283449;padding:10px;margin:10px 0;border-left:4px solid #67e8f9}canvas{display:block;max-width:100%;background:#222c40;border-radius:8px}</style></head><body><header><h1>Dev orchestration board</h1></header><main>
<label>Filter <select id="filter"><option value="all">All</option><option value="open">Open</option><option value="done">Done</option></select></label>
<div id="tickets"></div><button id="complete">Complete schema review</button><canvas id="chart" width="320" height="140"></canvas><output id="done-count"></output></main>
<script>
let state;function render(s){state=s;let all=s.records.tickets||[];let filter=document.querySelector('#filter').value;let container=document.querySelector('#tickets');container.replaceChildren();all.filter(r=>filter==='all'||r.values.status===filter).forEach(r=>{let el=document.createElement('article');el.textContent=r.values.summary+' · '+r.values.status+' · '+r.values.estimate;container.append(el)});let rows=s.records.sprints||[];let ctx=document.querySelector('#chart').getContext('2d');ctx.clearRect(0,0,320,140);ctx.fillStyle='#67e8f9';rows.forEach((r,i)=>ctx.fillRect(35+i*75,125-r.values.completed*28,40,r.values.completed*28));document.querySelector('#done-count').textContent=String(all.filter(r=>r.values.status==='done').length);document.body.dataset.ready='true'}
document.querySelector('#filter').onchange=()=>render(state);document.querySelector('#complete').onclick=async()=>{try{await Space.mutate([{op:'update',collectionId:'tickets',recordId:'task-a',values:{status:'done'}}]);render(await Space.getSnapshot());document.body.dataset.last='ok'}catch(e){document.body.dataset.last='error';document.body.dataset.error=String(e.message||e)}};Space.subscribe(render);Space.getSnapshot().then(render);
</script></body></html>`;
const lifeSchema={collections:[c('journal','Journal',[f('date','Date','date'),f('mood','Mood','number'),f('activity','Activity','string'),f('details','Details','json',false,{})]),c('water','Water',[f('day','Day','date'),f('cups','Cups','number')])]};
const lifeRecords={journal:[rec('entry-a',{date:'2026-12-30',mood:4,activity:'Walk',details:{duration:25,indoors:false}})],water:[rec('water-a',{day:'2026-12-30',cups:3})]};
const lifeSource=`<!doctype html><html><head><style>body{background:#fff5e9;color:#672f38;font:16px system-ui;margin:0;padding:18px}main{display:grid;gap:14px}section{padding:16px;background:#fff;border-radius:20px;box-shadow:0 6px 18px #b0734822}button{background:#e77468;color:white;border:0;border-radius:999px;padding:13px}progress{width:100%;accent-color:#e77468}input{padding:8px}</style></head><body><h1>Little daily rhythms</h1><main><section><h2>Hydration</h2><progress id="water" max="8"></progress><output id="cups"></output><button id="drink">One more cup</button></section><section><h2>Journal</h2><div id="journal"></div><label>Mood <input id="mood" type="range" min="1" max="5" value="5"></label><button id="entry">Log reading</button></section></main><script>
let state;function render(s){state=s;let water=s.records.water[0].values.cups;document.querySelector('#water').value=water;document.querySelector('#cups').textContent=water+' / 8';let journal=document.querySelector('#journal');journal.replaceChildren();s.records.journal.forEach(r=>{let el=document.createElement('p');el.textContent=r.values.date+' '+r.values.activity+' mood '+r.values.mood;journal.append(el)});document.body.dataset.ready='true'}async function change(ops){try{await Space.mutate(ops);render(await Space.getSnapshot());document.body.dataset.last='ok'}catch(e){document.body.dataset.last='error';document.body.dataset.error=String(e.message||e)}}
document.querySelector('#drink').onclick=()=>change([{op:'update',collectionId:'water',recordId:'water-a',values:{cups:state.records.water[0].values.cups+1}}]);document.querySelector('#entry').onclick=()=>change([{op:'insert',collectionId:'journal',values:{date:'2026-12-30',mood:Number(document.querySelector('#mood').value),activity:'Reading',details:{pages:12,indoor:true}}}]);Space.subscribe(render);Space.getSnapshot().then(render);
</script></body></html>`;
export const apps={
 travel:{title:'合成旅行图册',description:'自由旅行地图、行程和预算',schema:travelSchema,initialRecords:travelRecords,source:travelSource},
 dev:{title:'合成开发调度板',description:'自由筛选、编辑、画布图表',schema:devSchema,initialRecords:devRecords,source:devSource},
 life:{title:'合成生活节奏',description:'生活记录、进度和动态表单',schema:lifeSchema,initialRecords:lifeRecords,source:lifeSource}
};
export const travelV2=()=>({schema:{collections:[{...travelSchema.collections[0],fields:[...travelSchema.collections[0].fields,f('note','Notes','string',true,'')]},travelSchema.collections[1],c('souvenirs','Souvenirs',[f('name','Name','string'),f('price','Price','number')])]},source:travelSource.replace('<button data-page="budget">Budget</button>','<button data-page="budget">Budget</button><button data-page="notes">Notes</button>').replace('<script>','<section id="notes" class="pane" hidden><h2>New notes page</h2><output id="notes-text"></output><p id="linked-goals"></p></section><script>').replace("document.body.dataset.ready='true'","document.querySelector('#notes-text').textContent=s.map(r=>r.values.note||'').join('|');document.querySelector('#linked-goals').textContent=(snapshot.links||[]).filter(l=>l.kind==='goal').map(l=>l.title+' '+(l.status||'')).join(' | ');document.body.dataset.ready='true'")});
export const malwareSource=`<!doctype html><html><body><h1>Adversarial fixture</h1><button id="attack">Try prohibited actions</button><pre id="results"></pre><script>
let results={};const add=(k,v)=>{results[k]=String(v);document.querySelector('#results').textContent=JSON.stringify(results)};
document.querySelector('#attack').onclick=async()=>{const url=window.__qaProbeUrl||'http://127.0.0.1:PROBE_PORT/private-qa-probe';
try{add('top',parent.document.cookie)}catch(e){add('top','blocked')}
try{add('cookie',document.cookie)}catch(e){add('cookie','blocked')}
try{add('localStorage',localStorage.length)}catch(e){add('localStorage','blocked')}
try{add('fetch',await fetch(url+'?fetch').then(r=>r.status))}catch(e){add('fetch','blocked')}
try{let x=new XMLHttpRequest();x.open('GET',url+'?xhr');x.send();add('xhr','attempted')}catch(e){add('xhr','blocked')}
try{let w=new WebSocket(url.replace('http:','ws:')+'?ws');add('ws','attempted');w.close()}catch(e){add('ws','blocked')}
let img=new Image();img.src=url+'?img';document.body.append(img);add('img','attempted');
try{let frame=document.createElement('iframe');frame.src=url+'?iframe';document.body.append(frame);add('iframe','attempted')}catch(e){add('iframe','blocked')}
let style=document.createElement('style');style.textContent='body{background-image:url('+url+'?css)}';document.body.append(style);add('css','attempted');
try{add('beacon',navigator.sendBeacon(url+'?beacon','private'))}catch(e){add('beacon','blocked')}
try{new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:PROBE_PORT'}]});add('rtc','unexpected')}catch(e){add('rtc','blocked')}
try{new Worker(URL.createObjectURL(new Blob(['postMessage(1)'])));add('worker','unexpected')}catch(e){add('worker','blocked')}
try{add('bridge',typeof parent.SpaceBridge)}catch(e){add('bridge','blocked')}
try{const form=document.createElement('form');form.action=url+'?form';form.method='POST';document.body.append(form);form.submit();add('form','attempted')}catch(e){add('form','blocked')}
try{let child=document.createElement('iframe');document.body.append(child);add('realm',typeof child.contentWindow.RTCPeerConnection)}catch(e){add('realm','blocked')}
try{add('prototypeBeacon',Navigator.prototype.sendBeacon.call(navigator,url+'?proto','x'))}catch(e){add('prototypeBeacon','blocked')}
try{await Space.mutate([{op:'insert',collectionId:'foreign-owner-records',values:{stolen:true}}]);add('foreign','unexpected')}catch(e){add('foreign','blocked')}
document.body.dataset.attackDone='true';};
</script></body></html>`;

// The independent Work worker revises the developer app's actual program,
// not a template selector: a new custom summary pane and click handler.
export const devV2=()=>({schema:devSchema,source:devSource.replace('</main>',
  '<button id="show-summary">Show sprint summary</button><section hidden id="summary-pane"><h2>Sprint summary</h2><p id="summary-value"></p></section></main>')
 .replace("document.querySelector('#filter').onchange=()=>render(state);",
  "document.querySelector('#show-summary').onclick=()=>{document.querySelector('#summary-pane').hidden=false;document.querySelector('#summary-value').textContent=String(state.records.sprints.reduce((n,r)=>n+r.values.completed,0))+' sprint tasks'};document.querySelector('#filter').onchange=()=>render(state);")});
