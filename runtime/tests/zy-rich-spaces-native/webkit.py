#!/usr/bin/env python3
"""Real WebKitGTK WebView harness. Exact generated Dart document; private native
HTTP credentials stay in Python, never the document. QA DOM driver differs from
the iOS platform bridge, tests browser semantics not a claim of iPhone execution.
"""
import sys,json,urllib.request,urllib.error,uuid,tempfile,time,os
from pathlib import Path
import gi
gi.require_version('Gtk','3.0');gi.require_version('WebKit2','4.1')
from gi.repository import Gtk,WebKit2,GLib
cfg=json.loads(Path(sys.argv[1]).read_text());tag='__zy_private_space_v1__';nonce=cfg['nonce'];result={'engine':'WebKitGTK '+'.'.join(str(x) for x in (WebKit2.get_major_version(),WebKit2.get_minor_version(),WebKit2.get_micro_version())),'bridgeRequests':[],'blockedNavigations':0};done=False
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs):return None
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
def api(body=None):
 req=urllib.request.Request(cfg['base']+'/dsh-go/v1/zy/spaces/'+cfg['spaceId']+'/app',data=None if body is None else json.dumps(body).encode(),headers={'Cookie':cfg['cookie'],'Origin':cfg['base'],'Content-Type':'application/json','Accept':'application/json'},method='GET' if body is None else 'POST')
 try:
  with opener.open(req,timeout=10) as res: return res.status,json.load(res)
 except urllib.error.HTTPError as e:
  try:return e.code,json.load(e)
  except Exception:return e.code,{}
def snapshot(data):
 a=data['app'];return {'appRevision':a['appRevision'],'dataRevision':a['dataRevision'],'schemaRevision':a['schemaRevision'],'schema':a['schema'],'records':a['records'],'deletedIds':a.get('deletedIds',{}),'links':data['space'].get('links',[]),'canWrite':a['permissions']['runScripts'] and a['permissions']['interactiveWrite']}
def get():
 status,data=api();assert status==200 and data.get('ok') and data['app']['spaceId']==cfg['spaceId'];return data
initial=get();current=initial
manager=WebKit2.UserContentManager.new()
manager.register_script_message_handler('qaBridge');manager.register_script_message_handler('qaObserve')
context=WebKit2.WebContext.new_ephemeral()
view=WebKit2.WebView(web_context=context,user_content_manager=manager)
view.get_settings().set_javascript_can_open_windows_automatically(False)
view.get_settings().set_javascript_can_access_clipboard(False)
# Real native resource content filter in WebKitGTK, equivalent independent
# engine check to WK rules; no global browser settings or cookie store.
store=tempfile.TemporaryDirectory();filters=WebKit2.UserContentFilterStore.new(store.name)
rule=[{'trigger':{'url-filter':'^'+proto+':'},'action':{'type':'block'}} for proto in ['http','https','ws','wss','ftp','file','content']]
compiled=[False]
def compiled_cb(source,async_result,*_):
 try:manager.add_filter(source.save_finish(async_result));compiled[0]=True
 except Exception as e:result['error']='content-filter:'+str(e)
filters.save('qa-private-space',GLib.Bytes.new(json.dumps(rule).encode()),None,compiled_cb,None)
deadline=time.monotonic()+10
while not compiled[0] and not result.get('error') and time.monotonic()<deadline: GLib.MainContext.default().iteration(True)
assert compiled[0],result.get('error','filter compilation timeout')
result['nativeResourceFilter']=True
top_script="Object.defineProperty(window,'SpaceBridge',{value:Object.freeze({postMessage:(text)=>window.webkit.messageHandlers.qaBridge.postMessage(text)}),writable:false,configurable:false});"
manager.add_script(WebKit2.UserScript.new(top_script,WebKit2.UserContentInjectedFrames.TOP_FRAME,WebKit2.UserScriptInjectionTime.START,None,None))
# All frame driver in QA world only. It observes rendered DOM and clicks actual
# controls; it does not read native credentials or modify the app source.
driver=cfg['driver']
observe="""(()=>{if(window===window.top)return;let started=false;const later=ms=>new Promise(r=>setTimeout(r,ms));const wait=async fn=>{for(let i=0;i<150;i++){if(fn())return;await later(80)}throw Error('DOM timeout')};const send=x=>window.webkit.messageHandlers.qaObserve.postMessage(JSON.stringify(x));document.addEventListener('DOMContentLoaded',async()=>{if(started)return;started=true;try{const result=await (async()=>{"""+driver+"""})();send({ok:true,result})}catch(e){send({ok:false,error:String(e),body:document.body?.innerText?.slice(0,300),data:document.body?.dataset?.error})}})})();"""
manager.add_script(WebKit2.UserScript.new(observe,WebKit2.UserContentInjectedFrames.ALL_FRAMES,WebKit2.UserScriptInjectionTime.START,None,None))
loop=GLib.MainLoop()
def receive(manager,message):
 global current
 try:
  m=json.loads(message.get_js_value().to_string())
  assert m.get('tag')==tag and m.get('nonce')==nonce and isinstance(m.get('id'),str)
  action=m.get('action');result['bridgeRequests'].append(action)
  if action in ('ready','renderer-error'):
   if action=='renderer-error':result['rendererError']=True
   # Actual owner-side renderer observation only; no business state mutation.
   current=get()
   status,report=api({'action':'runtime-state','requestId':str(uuid.uuid4()),'expectedRevision':current['space']['revision'],
     'expectedAppRevision':current['app']['appRevision'],'sourceHash':current['app']['sourceHash'],
     'runtimeStatus':'failed' if result.get('rendererError') else 'ready'})
   result.setdefault('runtimeReportStatuses',[]).append(status)
   if status==200 and report.get('ok'):current=report
   return
  assert action in ('snapshot','mutate')
  if action=='snapshot': current=get();status=200;payload=current
  else:
   # Browser supplies operations only. Owner scope, revision, source flag and
   # idempotency ID never derive from untrusted child message.
   assert set(m)<=set(('tag','nonce','id','action','operations','expectedAppRevision','expectedDataRevision'))
   if (m.get('expectedAppRevision') is not None and m['expectedAppRevision']!=current['app']['appRevision']) or (m.get('expectedDataRevision') is not None and m['expectedDataRevision']!=current['app']['dataRevision']):status,payload=409,{}
   elif not current['app']['permissions']['interactiveWrite'] or not current['app']['permissions']['runScripts']:status,payload=403,{}
   else:status,payload=api({'action':'mutate','requestId':str(uuid.uuid4()),'expectedRevision':current['space']['revision'],'expectedAppRevision':current['app']['appRevision'],'interactive':True,'operations':m.get('operations')})
   result.setdefault('mutationStatuses',[]).append(status)
   if status in (200,201) and payload.get('ok'):current=payload
  response={'tag':tag,'nonce':nonce,'kind':'response','id':m['id'],'ok':status in (200,201) and payload.get('ok',False)}
  if response['ok']:response['snapshot']=snapshot(current)
  else:response['error']='Host denied space action: '+str(status)
  view.evaluate_javascript('window.__zyReceive('+json.dumps(response)+')',-1,None,None,None,None,None)
 except Exception as e: result['bridgeError']=str(e).replace(cfg['cookie'],'[redacted]')
def finish(*_):
 global done
 if done:return False
 done=True
 try:
  if cfg.get('screenshot'):
   pix=window.get_pixbuf()
   if pix: pix.savev(cfg['screenshot'],'png',[],[])
 except Exception as e:result['screenshotError']=str(e)
 loop.quit();return False
def observe_result(manager,message):
 result['dom']=json.loads(message.get_js_value().to_string());GLib.timeout_add(350,finish)
def navigation(view,decision,kind):
 if kind==WebKit2.PolicyDecisionType.NAVIGATION_ACTION:
  req=decision.get_navigation_action().get_request();url=req.get_uri()
  if not (url.startswith('about:') or url.startswith('https://qa-private-space.invalid/')):
   result['blockedNavigations']+=1;decision.ignore();return True
 elif kind==WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION:result['blockedNavigations']+=1;decision.ignore();return True
 return False
manager.connect('script-message-received::qaBridge',receive)
manager.connect('script-message-received::qaObserve',observe_result)
view.connect('decide-policy',navigation)
window=Gtk.OffscreenWindow();window.set_default_size(cfg.get('width',390),cfg.get('height',844));window.add(view);window.show_all()
view.load_html(Path(cfg['outer']).read_text(),'https://qa-private-space.invalid/')
def timeout():result['timeout']=True;return finish()
GLib.timeout_add_seconds(22,timeout)
loop.run()
print(json.dumps(result,ensure_ascii=False),flush=True)
window.destroy();store.cleanup()
sys.exit(0 if result.get('dom',{}).get('ok') and not result.get('bridgeError') else 1)
