// Test-only mirror of B23 dsh-go-bridge's pi-ai header rule for the local
// mock OpenCode-compatible route. Production bridge sets x-opencode-session
// only for custom-go/custom-opencode-go and only when the LLM request carries
// a trusted sessionId; this fixture keeps that gate to reproduce the bug.
export const name = 'memos-hostllm-test-hook';

export function apply(ctx) {
  const localEndpoint = `${process.env.ZY_HOSTLLM_LOCAL_ENDPOINT ?? ''}`.replace(/\/+$/, '');
  ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    const result = next();
    if (
      ['custom-opencode-go', 'custom-go'].includes(request.provider) &&
      request.sessionId &&
      localEndpoint &&
      request.baseURL?.replace(/\/+$/, '') === localEndpoint
    ) {
      result.set('x-opencode-session', String(request.sessionId));
    }
    return result;
  });
}
