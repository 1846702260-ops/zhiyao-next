import {existsSync} from 'node:fs';
// Loaded only in a temporary DSH_HOME with the local synthetic provider or opt-in bounded Go relay.
export function apply(ctx) {
  if (!/^http:\/\/127\.0\.0\.1:\d+/.test(process.env.DEEPSEEK_BASE_URL)) throw Error('fixture only');
  if(process.env.MUSE_PUBLIC_TEST==='1') {
    ctx.inject(['web'],scope=>{
      const web=scope.get('web');
      scope.on('agent/inbox/claimed',()=>{
        const expected=process.env.DSH_WEB_FETCH_PROVIDER;
        let selected;
        try { selected=web.selectFetchProvider().id; } catch { selected='not-configured'; }
        process.stderr.write('fixture catalog '+[...web.fetchProviders.keys()].join(',')+' selected '+selected+'\n');
        if(expected===selected && web.fetchProviders.get('http')?.id==='http')
          process.stderr.write('isolated default checked: '+selected+'\n');
      });
    });
  }
  // The unified restart scenario specifically exercises native receipt recovery without review credit.
  const reviewHold=process.env.MUSE_DISPATCH_TEST==='1' ? process.env.PARITY_REVIEW_HOLD_FILE : null;
  let remaining = process.env.ZY_SURFACES==='1'?3:(process.env.MUSE_DISPATCH_TEST==='1' || process.env.MUSE_UNIFIED_TEST ? 2 : 1)+(reviewHold?1:0), reviews = process.env.MUSE_UNIFIED_TEST ? 0 : remaining;
  const route=process.env.ZY_ISOLATED_ACCESS && process.env.ZY_PUBLIC_VIEW==='1'
    ? {provider:'custom-go',model:'deepseek-v4.1-flash'}
    : {provider:'deepseek-official',model:'deepseek-flash'};
  ctx.provide('zyResearchBudget', {reserve: () => remaining-- > 0, review: () => reviewHold&&existsSync(reviewHold)?new Promise(()=>{}):reviews-- > 0,
    searchProvider:'bing-rss',search:(_,id)=>process.env.MUSE_PUBLIC_TEST==='1' && id==='bing-rss',
    chatRoutes:[{...route,free:true,efforts:['off','high']}],
    allowChat:()=>true,
    routes: () => [{...route,free:true, efforts:['default']}]});
}
