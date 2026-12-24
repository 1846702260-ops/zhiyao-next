import {checkedStream,receiptStream,transformFor} from './control-check.js';

export function apply(ctx) {
  ctx.on('llm/stream',(options,next)=>{
    const transform=options.sessionId && transformFor(options.messages);
    if (typeof transform==='string') return receiptStream(transform);
    return transform ? checkedStream(next(),transform) : next();
  });
  ctx.provide('zyControlPolicy', Object.freeze({enabled: true}));
}
