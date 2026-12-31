// Test-only authentication provider: requests carrying `x-zy-lab-guest: 1` are admitted as a
// share-viewer Peer so the isolated host can exercise the non-owner HTTP counterexample without
// deploying the production Liveshare relay. Never loaded by the production plugin bundle.
export const name = 'zy-lab-guest-auth';
export const inject = ['connection', 'connection.authentication', 'webServer'];

export function apply(ctx) {
  const peer = ctx.connection.createPeer({
    principal: {
      kind: 'share-viewer',
      shareId: 'lab-share-0001',
      actor: { providerId: 'lab', tenantId: 'lab', subjectId: 'lab-guest' },
    },
  });
  ctx.connection.authentication.register({
    authenticate(request) {
      const headers = request?.headers;
      if (!headers) return undefined;
      const value = typeof headers.get === 'function' ? headers.get('x-zy-lab-guest') : headers['x-zy-lab-guest'];
      return value === '1' ? peer : undefined;
    },
  });
}
