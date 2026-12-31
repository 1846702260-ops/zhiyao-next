// Test-only synthetic LLM adapter for isolated rc.4 hosts. Never loaded by the production
// plugin bundle; no network, no credentials, no paid calls. It streams a delayed synthetic
// reply so native Work sessions stay running long enough to exercise the real cancel path.
export const name = 'zy-lab-mock-llm';

function wait(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

export function apply(ctx, config = {}) {
  const provider = typeof config.provider === 'string' ? config.provider : 'lab';
  const model = process.env.ZY_MOCK_LLM_MODEL || 'synthetic-default';
  const delayMs = Number.isFinite(Number(process.env.ZY_MOCK_LLM_DELAY_MS)) ? Math.max(500, Number(process.env.ZY_MOCK_LLM_DELAY_MS)) : 30000;
  const adapter = {
    providerInfo: (id) => ({ id, name: 'Synthetic Lab (test-only)' }),
    providerRetryPolicy: () => undefined,
    listModels: async () => [{ id: model, name: 'Synthetic Slow (test-only)', contextWindow: 100000 }],
    resolveModel: async (id, modelId) => ({
      provider: id, id: modelId, name: 'Synthetic Slow (test-only)',
      context: { contextWindow: 100000 }, inputModalities: ['text'],
      reasoning: { efforts: [{ id: 'off', name: 'off' }, { id: 'low', name: 'low' }, { id: 'medium', name: 'medium' }, { id: 'high', name: 'high' }], defaultEffort: 'off' },
    }),
    prepareCall: async function prepareCall(id, modelId, signal) {
      return { model: await adapter.resolveModel(id, modelId, signal), stream: (options) => adapter.stream(options) };
    },
    stream: async function* stream(options) {
      const signal = options?.signal;
      const text = '合成慢响应（test-only mock），等待原生取消或完成。';
      yield { type: 'block-start', index: 0, blockType: 'text' };
      const step = Math.max(150, Math.min(800, Math.floor(delayMs / 8)));
      let sent = 0;
      for (let elapsed = 0; elapsed < delayMs; elapsed += step) {
        if (signal?.aborted) break;
        await wait(Math.min(step, delayMs - elapsed), signal);
        if (signal?.aborted) break;
        const next = Math.min(text.length, sent + 6);
        if (next > sent) {
          yield { type: 'text-delta', index: 0, text: text.slice(sent, next) };
          sent = next;
        }
      }
      if (signal?.aborted) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'synthetic mock aborted' } } };
        return;
      }
      if (sent < text.length) yield { type: 'text-delta', index: 0, text: text.slice(sent) };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'usage', usage: { inputTokens: 12, outputTokens: text.length, totalTokens: text.length + 12 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  ctx.inject(['llm'], (scope) => {
    scope.llm.registerAdapter([provider], adapter);
  });
}
