import {randomUUID} from 'node:crypto';
import {isAbsolute} from 'node:path';

export const name = 'muse-progress';
export const inject = ['webServer', 'agents', 'jobs'];
const path = '/dsh-go/v1/muse/progress';
const kind = 'muse-progress';
const key = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(s);

// Trusted host composition only. A grant covers one snapshot and one job
// during this plugin lifetime. No filesystem/model/tool access from requests.
export function apply(ctx, config) {
  if (!config) return;
  const {session, cwd, project, snapshot} = config;
  if (!key(session) || typeof cwd !== 'string' || !isAbsolute(cwd) || !key(project) ||
      snapshot?.project !== project || !key(snapshot.revision) ||
      !['planned', 'active', 'blocked', 'done'].includes(snapshot.status)) return;
  const origin = new URL(ctx.webServer.getOrigin());
  if (!['127.0.0.1', '[::1]'].includes(origin.hostname)) return;
  const source = Object.freeze({project, revision: snapshot.revision, status: snapshot.status});
  const grant = randomUUID();
  let spent = false;
  const active = () => ctx.agents.get(session)?.session.header.cwd === cwd;
  ctx.effect(() => ctx.webServer.register({kind:'exact', path, auth:'required',
    async handler(req, res, peer) {
      const send = (code, body = {}) => {
        res.writeHead(code, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
        res.end(JSON.stringify(body));
      };
      try {
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
            peer?.principal?.kind !== 'owner' || peer.signal.aborted || req.url !== path ||
            req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json')
          return send(403);
        let bytes = 0;
        const chunks = [];
        for await (const chunk of req) {
          if ((bytes += chunk.length) > 512) return send(413);
          chunks.push(chunk);
        }
        const args = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (peer.signal.aborted || res.destroyed || !active() || !Array.isArray(args) ||
            args[0] !== session) return send(403);
        if (args.length === 1)
          return spent ? send(409) : send(200, {session, project, grant});
        const op = args[3];
        if (args.length !== 4 || args[1] !== project || args[2] !== grant ||
            (op !== 'start' && op !== 'read')) return send(403);
        if (op === 'start' && !spent) {
          // Claim synchronously before starting. Failure or eviction never re-arms.
          spent = true;
          ctx.jobs.start({owner:session, kind, label:grant, run(handle) {
            handle.append(JSON.stringify(source));
            return {done:Promise.resolve({status:'completed'}), cancel() {}};
          }});
        }
        const job = ctx.jobs.list(session).find(j => j.owner === session && j.kind === kind && j.label === grant);
        if (!job) return send(404);
        const result = await ctx.jobs.wait(job.id, 1500, session);
        if (peer.signal.aborted || !active() || result.status !== 'completed') return send(409);
        const output = ctx.jobs.readAt(job.id, 0, session).chunks.map(c => c.text).join('');
        if (output !== JSON.stringify(source)) return send(409);
        send(200, {session, project, grant, jobId:job.id, source:JSON.parse(output)});
      } catch { send(400); }
    }
  }), 'Muse fixed project progress');
}
