// Test-only synthetic LLM adapter for the isolated MemOS audit lab (never loaded in production).
// It records the actual native request shape (tool schemas + recall/user messages) and can issue
// one scripted native tool call per prompt marker, so the real DSH agent loop executes MemOS tools.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const name = 'memos-audit-mock-llm';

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

function textOf(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((block) => (block && typeof block.text === 'string' ? block.text : '')).join('');
}

function allText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(allText).join('\n');
  if (value && typeof value === 'object') return Object.values(value).map(allText).join('\n');
  return '';
}

function toolEntries(tools) {
  const list = Array.isArray(tools) ? tools : [];
  return list.map((tool) => {
    const fn = tool?.function ?? tool;
    return { name: fn?.name, description: fn?.description, parameters: fn?.parameters ?? fn?.inputSchema ?? null };
  }).filter((tool) => typeof tool.name === 'string');
}

function markerFromMessages(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role !== 'user') continue;
    const sourceKind = message?.source?.kind;
    // Recalled historical notes are appended as user-role messages; never treat their
    // embedded synthetic markers as the current direct prompt.
    if (sourceKind !== undefined && sourceKind !== 'user') continue;
    const text = textOf(message);
    const match = /\[\[AUDIT_TOOL:(\{.*?\})\]\]/s.exec(text);
    if (match) {
      try { return { index: i, ...JSON.parse(match[1]) }; } catch { /* malformed marker */ }
    }
  }
  return null;
}

export function apply(ctx, config = {}) {
  const provider = typeof config.provider === 'string' ? config.provider : 'lab';
  const model = process.env.ZY_MOCK_LLM_MODEL || 'synthetic-default';
  const auxDelayMs = Number(process.env.ZY_AUX_DELAY_MS || 0);
  const logPath = process.env.ZY_MEMOS_AUDIT_LLM_LOG || '';
  let sequence = 0;
  const record = (entry) => {
    if (!logPath) return;
    try {
      mkdirSync(dirname(logPath), { recursive: true });
      appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
    } catch { /* evidence logging must not break the model call */ }
  };
  const adapter = {
    providerInfo: (id) => ({ id, name: 'Synthetic Audit Lab (test-only)' }),
    providerRetryPolicy: () => undefined,
    listModels: async () => [{ id: model, name: 'Synthetic Audit (test-only)', contextWindow: 100000 }],
    resolveModel: async (id, modelId) => ({
      provider: id, id: modelId, name: 'Synthetic Audit (test-only)',
      context: { contextWindow: 100000 }, inputModalities: ['text'],
      reasoning: { efforts: [{ id: 'off', name: 'off' }, { id: 'low', name: 'low' }, { id: 'medium', name: 'medium' }, { id: 'high', name: 'high' }], defaultEffort: 'off' },
    }),
    prepareCall: async function prepareCall(id, modelId, signal) {
      return { model: await adapter.resolveModel(id, modelId, signal), stream: (options) => adapter.stream(options) };
    },
    stream: async function* stream(options) {
      const signal = options?.signal;
      const messages = Array.isArray(options?.messages) ? options.messages : [];
      const tools = toolEntries(options?.tools);
      const toolNames = tools.map((tool) => tool.name);
      const systemText = messages.filter((message) => message?.role === 'system').map(textOf).join('\n');
      const marker = markerFromMessages(messages);
      const isMain = marker !== null || tools.length > 0 || /You are an AI agent powered by DeepSeek Harness/i.test(systemText);
      const seq = ++sequence;
      const recallMessages = messages.filter((message) => String(message?.source?.kind ?? '').includes('memos-local-memory')).map((message) => ({ source: message.source.kind, text: textOf(message).slice(0, 4000) }));
      const userMessages = messages.filter((message) => message?.role === 'user').map((message) => ({ source: String(message?.source?.kind ?? 'user'), text: textOf(message).slice(0, 1200) }));
      const toolResults = messages.filter((message) => message?.role === 'tool').map((message) => ({ isError: Boolean(message.isError), text: allText(message.content ?? message).slice(0, 1500) }));
      record({
        seq, kind: isMain ? 'main' : 'aux', messageCount: messages.length, toolCount: tools.length, toolNames,
        memosTools: tools.filter((tool) => tool.name.startsWith('memos_')),
        recallMessages, userMessages, toolResults,
        marker: isMain && marker ? { name: marker.name, arguments: marker.arguments ?? {} } : null,
        hasToolResult: toolResults.length > 0,
      });

      if (!isMain) {
        if (auxDelayMs > 0) await wait(auxDelayMs, process.env.ZY_AUX_IGNORE_ABORT === '1' ? undefined : signal);
        const text = 'OK';
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text };
        yield { type: 'block-end', index: 0, block: { type: 'text', text } };
        yield { type: 'usage', usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 } };
        yield { type: 'finish', reason: signal?.aborted ? { kind: 'aborted', failure: { code: 'ABORTED', message: 'audit aux aborted' } } : { kind: 'stop' } };
        return;
      }

      const markerIndex = marker ? marker.index : -1;
      const resultAfterMarker = marker ? messages.slice(markerIndex + 1).filter((message) => message?.role === 'tool') : [];
      if (marker && resultAfterMarker.length === 0) {
        const id = `call_audit_${randomUUID().slice(0, 8)}`;
        const args = JSON.stringify(marker.arguments ?? {});
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index: 0, id, name: marker.name, argumentsDelta: args };
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: marker.name, arguments: args } };
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }

      let text;
      if (marker && resultAfterMarker.length > 0) {
        const outputs = resultAfterMarker.map((message) => allText(message.content ?? message)).join('\n---\n');
        text = `AUDIT_TOOL_RESULT: ${outputs.replace(/\s+/g, ' ').slice(0, 900)}`;
      } else {
        const lastUser = [...messages].reverse().find((message) => message?.role === 'user' && (!message?.source?.kind || message.source.kind === 'user'));
        text = `AUDIT_OK: received ${String(textOf(lastUser) || '').replace(/\s+/g, ' ').slice(0, 80)}; recall_count=${recallMessages.length}`;
      }
      if (process.env.ZY_MOCK_LLM_DELAY_MS && marker === null && /合成慢任务/.test(textOf(messages.at(-1)))) {
        const delayMs = Number(process.env.ZY_MOCK_LLM_DELAY_MS);
        for (let elapsed = 0; elapsed < delayMs && !signal?.aborted; elapsed += 400) await wait(400, signal);
      }
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length, totalTokens: text.length + 10 } };
      yield { type: 'finish', reason: signal?.aborted ? { kind: 'aborted', failure: { code: 'ABORTED', message: 'audit aborted' } } : { kind: 'stop' } };
    },
  };
  ctx.inject(['llm'], (scope) => {
    scope.llm.registerAdapter([provider], adapter);
  });
}
