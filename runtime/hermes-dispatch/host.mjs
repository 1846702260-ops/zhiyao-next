// Opt-in fixture only: authenticated DSH web transport plus a separately
// enrolled phone's public key. No command, file path, or credential from RPC.
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { createHermesSyntheticApprovalBridge } from './ledger.mjs';

export const name = 'zhiyao-hermes-readonly-lab';
export const inject = ['webServer', 'jobs'];
const protocol = 'zhiyao.hermes-dispatch/v1';
const kind = 'synthetic-readonly-list';
const actions = ['capabilities', 'approveSyntheticReadonly'];
const id = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const base64 = (value, size) => typeof value === 'string' && value.length === Math.ceil(size * 4 / 3) &&
  /^[A-Za-z0-9_-]+$/.test(value) && Buffer.from(value, 'base64url').toString('base64url') === value;
const fields = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const proofPayload = (scope, challenge) => Buffer.from(JSON.stringify([
  protocol, 'approveSyntheticReadonly', scope.hostId, scope.sessionId,
  scope.connectionId, scope.generation, kind, challenge.taskId, challenge.nonce,
]));
const sameScope = (a, b) => a.hostId === b.hostId && a.sessionId === b.sessionId &&
  a.connectionId === b.connectionId && a.generation === b.generation;
async function read(req) {
  const chunks = [];
  let size = 0;
  let timer;
  try {
    return await Promise.race([
      (async () => {
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 8192) throw Error('invalid');
          chunks.push(chunk);
        }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('timeout')), 3000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function apply(ctx, config) {
  if (config?.enabled !== true) return;
  const { hostId, sessionId, taskId, publicKey, ledgerPath, fixturePath } = config;
  if (![hostId, sessionId, taskId].every(id) || !base64(publicKey, 32) ||
      typeof ledgerPath !== 'string' || typeof fixturePath !== 'string') throw Error('Invalid lab enrollment');
  const publicSpki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKey, 'base64url')]);
  const key = createPublicKey({ key: publicSpki, format: 'der', type: 'spki' });
  const bridge = createHermesSyntheticApprovalBridge({ jobs: ctx.jobs, ledgerPath, fixturePath });
  ctx.jobs.attachController(name);
  const challenges = new Map();
  const scopeFields = ['protocol', 'hostId', 'sessionId', 'connectionId', 'generation'];
  for (const action of actions) {
    const method = 'zhiyaoHermes/' + action;
    const path = '/api/' + method;
    const handler = async (req, res) => {
      function send(status, result) {
        res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(result));
      }
      const deny = (status = 403) => send(status, { error: 'request_not_authorized' });
      if (req.method !== 'POST') return deny(405);
      if (req.url !== path) return deny();
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return deny(415);
      let wire;
      try { wire = await read(req); } catch { return deny(400); }
      if (!fields(wire, ['type', 'rpcId', 'method', 'payload']) || wire.type !== 'client-request' ||
          wire.method !== method || !id(wire.rpcId) || !fields(wire.payload, ['args'])) return deny(400);
      const args = wire.payload.args;
      const discover = action === 'capabilities';
      if (!fields(args, discover ? scopeFields : [...scopeFields, 'taskKind', 'taskId', 'nonce', 'signature']) ||
          args.protocol !== protocol || args.hostId !== hostId || args.sessionId !== sessionId ||
          !id(args.connectionId) || !Number.isSafeInteger(args.generation) || args.generation < 1) return deny();
      const scope = {
        protocol, hostId, sessionId, connectionId: args.connectionId, generation: args.generation,
      };
      const ok = value => send(200, { type: 'server-response', rpcId: wire.rpcId, result: { ok: true, value } });
      const now = Date.now();
      for (const [nonce, c] of challenges) if (now >= c.expiresAt) challenges.delete(nonce);
      if (discover) {
        if (challenges.size >= 64) return deny(429);
        const nonce = randomBytes(24).toString('base64url');
        const expiresAt = now + 45_000;
        challenges.set(nonce, { ...scope, taskId, nonce, expiresAt });
        return ok({
          ...scope, taskId, nonce, expiresAt, taskKinds: [kind],
          capabilities: { approveSyntheticReadonly: true, humanConfirmationRequired: true },
        });
      }
      if (args.taskKind !== kind || args.taskId !== taskId || !base64(args.nonce, 24) ||
          !base64(args.signature, 64)) return deny();
      const pending = challenges.get(args.nonce);
      if (!pending || !sameScope(scope, pending) ||
          !verify(null, proofPayload(scope, pending), key, Buffer.from(args.signature, 'base64url'))) return deny();
      if (req.aborted || res.destroyed) return;
      challenges.delete(args.nonce);
      const authenticatedContext = { hostId, sessionId, taskId, transportId: args.connectionId + ':' + args.generation };
      try {
        const ticket = bridge.issueApprovedTicket({ authenticatedContext });
        const receipt = await bridge.executeApprovedReadonlyList({ authenticatedContext, ticket });
        if (!receipt.ok) return deny(409);
        return ok({ ...scope, taskKind: kind, taskId, owner: sessionId, accepted: true, jobId: receipt.jobId });
      } catch { return deny(409); }
    };
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, auth: 'required', handler }), method);
  }
  ctx.on('dispose', () => { challenges.clear(); bridge.close(); });
}
