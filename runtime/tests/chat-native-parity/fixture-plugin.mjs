// Isolated parity fixture: synthetic MemOS registrations, a live-dynamic tool
// and one native pre-execute deny. Not product code and never reads real memory.
import { existsSync } from 'node:fs';

export const name = 'zy-native-parity-fixture';
export const inject = ['tools'];

function stringTool(name, description, parameters, text) {
  return {
    name, description, parameters,
    output: { schema: { type: 'string' }, render: (_value, output) => [{ type: 'text', text: output }] },
    async execute(args) { return text(args); },
  };
}

export function apply(ctx, config) {
  const tools = [
    stringTool('memos_search', 'Synthetic MemOS search (parity fixture, mock).',
      { type: 'object', additionalProperties: false, required: ['query'], properties: {
        query: { type: 'string' }, maxResults: { type: 'integer' } } },
      args => JSON.stringify({ mock: true, source: 'synthetic-memos', hits: [
        { refId: 'mock-memory-1', snippet: 'PARITY_MEMORY_BLUE ' + String(args.query ?? '') } ] })),
    stringTool('memos_get', 'Synthetic MemOS get (parity fixture, mock).',
      { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
      args => JSON.stringify({ mock: true, id: args.id, text: 'PARITY_MEMORY_BLUE detail' })),
    stringTool('memos_timeline', 'Synthetic MemOS timeline (parity fixture, mock).',
      { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer' } } },
      () => JSON.stringify({ mock: true, items: [{ id: 'mock-memory-1' }] })),
    stringTool('memos_environment', 'Synthetic MemOS environment (parity fixture, mock).',
      { type: 'object', additionalProperties: false, properties: {} },
      () => JSON.stringify({ mock: true, environment: 'synthetic-parity' })),
    stringTool('memos_skill_list', 'Synthetic MemOS skill list (parity fixture, mock).',
      { type: 'object', additionalProperties: false, properties: {} },
      () => JSON.stringify({ mock: true, skills: [] })),
    stringTool('memos_skill_get', 'Synthetic MemOS skill get (parity fixture, mock).',
      { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
      args => JSON.stringify({ mock: true, skill: args.name })),
  ];
  for (const tool of tools) ctx.tools.register(tool);

  const dynamic = stringTool('parity_dynamic', 'Live dynamic fixture tool.', { type: 'object', properties: {} },
    () => 'PARITY_DYNAMIC_OK');
  ctx.tools.include({
    get: (name) => name === dynamic.name && existsSync(config.marker) ? dynamic : undefined,
    getAll: () => existsSync(config.marker) ? [dynamic] : [],
  });

  ctx.on('tools/pre-execute', (exec, next) => {
    let text = '';
    try { text = JSON.stringify(exec?.arguments ?? ''); } catch { /* args are lossless JSON by contract */ }
    if (exec?.name === 'bash' && text.includes('PARITY_DENY')) return { kind: 'deny', reason: 'parity native policy deny' };
    return next();
  }, { prepend: true });
}
