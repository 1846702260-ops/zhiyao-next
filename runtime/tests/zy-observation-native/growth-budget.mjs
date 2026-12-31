import {appendFileSync} from 'node:fs';
export const name='a1-growth-synthetic-budget';
export function apply(ctx){
  const endpoint=process.env.A1_GROWTH_TEST_ENDPOINT;
  if(!/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(endpoint??'')||
     !process.env.DSH_HOME?.includes('/a1-observation-')||!process.env.A1_GROWTH_BUDGET_LOG)throw Error('isolated fixture only');
  const route={provider:'plain-test',model:'deepseek-v4.1-flash-plain',free:true,efforts:['default','off']};
  const reserved=new Set();
  ctx.provide('zyResearchBudget',{
    reserve:id=>{const first=!reserved.has(id);reserved.add(id);appendFileSync(process.env.A1_GROWTH_BUDGET_LOG,JSON.stringify({reserve:id,first})+'\n');return true;},
    review:()=>true, routes:()=>[route], chatRoutes:[route],allowChat:()=>true,
    costClass:()=> 'unknown', // explicit fixture tests owner cost approval despite an available loopback route
    searchProvider:'bing-rss',search:()=>false,
  });
}
