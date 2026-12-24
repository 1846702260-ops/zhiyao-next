// Opt-in Chat preset plugin. No URL, shell, arbitrary RPC or model parameter.
import { createHash } from 'node:crypto';

const cities = new Map(Object.entries({
  广州: [23.13, 113.26], 深圳: [22.54, 114.06], 北京: [39.90, 116.40], 上海: [31.23, 121.47],
}));

export async function weather(city, signal, request = fetch) {
  const point = cities.get(city);
  if (!point) return '暂不支持该城市。';
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({latitude: point[0], longitude: point[1], current: 'temperature_2m,weather_code'});
  const response = await request(url, {redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(6000), signal])});
  if (!response.ok) throw Error('weather unavailable');
  const {current: c} = await response.json();
  const time = Date.parse(c?.time + 'Z');
  if (!Number.isFinite(time) || Math.abs(Date.now() - time) > 3600000 ||
      !Number.isFinite(c.temperature_2m) || !Number.isInteger(c.weather_code)) throw Error('invalid forecast');
  return JSON.stringify({city, source: 'Open-Meteo', utc: new Date(time).toISOString(),
    celsius: c.temperature_2m, wmo: c.weather_code});
}

export function brief(args) {
  const fields = [['目标', args.objective], ['必要背景', args.context ?? ''], ['交付要求', args.criteria]];
  for (const [label, value] of fields) {
    if (typeof value !== 'string' || (label !== '必要背景' && !value.trim()) || value.length > 500 ||
        /(?:bearer\s|password|api[_-]?key|token\s*[:=]|sk-|私钥|密码|令牌|https?:|[A-Za-z0-9_-]{24})/i.test(value)) return null;
  }
  return ['仅分析所给资料，禁止外部操作。区分事实、假设与缺失证据，给出可核对的结论。',
    ...fields.filter(([,v]) => v.trim()).map(([k,v]) => k + '：' + v.trim())].join('\n');
}

export function createControl(getRoutes) {
  const turns = new WeakMap();
  return {
    claim(agent, message, turn) {
      const s = message.source;
      if (s?.kind !== 'user') return;
      const text = message.content?.filter(x => x.type === 'text').map(x => x.text).join('\n');
      const valid = typeof s.rpcId === 'string' && s.rpcId && (!s.principal || s.principal.kind === 'owner');
      const duplicate = turns.get(agent.session)?.turn === turn;
      turns.set(agent.session, {turn, text, id: valid && !duplicate && text ?
        createHash('sha256').update(s.rpcId).digest('hex') : null, calls: 0});
    },
    end(session) { turns.delete(session); },
    async run(args, exec, reserve) {
      const origin = turns.get(exec.agent?.session);
      if (!origin?.id || exec.signal.aborted || ++origin.calls > 2) return '本轮未获授权或次数已用完。';
      const chat = {sessionId: exec.agent.id};
      if (args.action === 'weather') {
        if (!origin.text.includes(args.city) || !cities.has(args.city)) return '请确认查询城市。';
        return weather(args.city, exec.signal);
      }
      if (args.action === 'calculate') {
        const {a,b,op} = args;
        if (Number.isFinite(a) && Number.isFinite(b)) {
          const value = new Map([['+',a+b],['-',a-b],['*',a*b],['/',a/b]]).get(op);
          if (Number.isFinite(value)) return String(value);
        }
        return '无法计算该表达式。';
      }
      const routes = getRoutes();
      if (args.action === 'status') return routes.progress(chat.sessionId);
      if (args.action !== 'research' || /不委派|不要.{0,4}(交办|委派|后台)|自己回答|快答/.test(origin.text))
        return '请直接回答，未启动后台任务。';
      const goal = brief(args);
      if (!goal || !reserve) return '未取得安全执行额度或指令不合规，未委派。';
      return routes.research({chat, requestId: origin.id, goal}, reserve);
    },
  };
}

export const inject = ['tools', 'zyControl'];
export function apply(ctx) {
  ctx.tools.register({
    name: 'zy_read', host: 'independent',
    description: '闲聊直接答，不用调用。依据需求独立选择快答或深入、是否使用工具和是否委派，尊重不委派。实时天气 weather 传城市，calculate 传 a op b。复杂离线分析才用 research，结合对话提炼 objective、必要的非敏感 context 和 criteria，不转发历史。status 只查进度。只自然汇报有证据的结果，未完成不预报结论。',
    parameters: {type:'object', additionalProperties:false, required:['action'], properties:{
      action:{type:'string', enum:['calculate','weather','research','status']},
      city:{type:'string', enum:[...cities.keys()]}, a:{type:'number'}, b:{type:'number'},
      op:{type:'string',enum:['+','-','*','/']}, objective:{type:'string'}, context:{type:'string'}, criteria:{type:'string'},
    }},
    output: {schema:{type:'string'}, render: (_,text) => [{type:'text',text}]},
    async execute(args, exec) {
      try { return await ctx.get('zyControl').run(args, exec, ctx.get('zyResearchBudget')?.reserve); }
      catch { return '暂时无法确认结果，请勿推测或重复提交。'; }
    },
  });
}
