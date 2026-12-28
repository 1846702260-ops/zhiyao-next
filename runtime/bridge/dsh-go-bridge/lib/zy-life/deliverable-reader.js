// Read-only deliverable evidence reader for goal step verification.
//
// Resolves files relative to the ORIGINAL Chat session's workspace cwd (the same cwd native
// standard Work runs in). Never writes, never leaves that workspace, rejects traversal and
// symlink escapes, and returns bytes so empty/missing files cannot pass as delivered.
import fs from 'node:fs/promises';
import path from 'node:path';

export function createWorkspaceDeliverableReader({ webCtx, maxBytes = 262144 } = {}) {
  return {
    kind: 'host-workspace-readonly',
    async readFile({ chatSessionId, path: relPath } = {}) {
      if (typeof relPath !== 'string' || relPath.length === 0) return { exists: false, reason: 'invalid-path' };
      const ctl = webCtx?.get?.('sessionController');
      if (!ctl || typeof ctl.resolveAgent !== 'function') return { exists: false, reason: 'session-controller-unavailable' };
      if (typeof chatSessionId !== 'string' || chatSessionId.length === 0) return { exists: false, reason: 'chat-session-required' };
      let cwd = null;
      try {
        const { agent } = await ctl.resolveAgent(chatSessionId);
        cwd = agent?.session?.header?.cwd ?? null;
      } catch {
        return { exists: false, reason: 'chat-session-not-found' };
      }
      if (!cwd || typeof cwd !== 'string' || !path.isAbsolute(cwd)) return { exists: false, reason: 'workspace-unknown' };
      const root = path.resolve(cwd);
      const target = path.resolve(root, relPath);
      const rel = path.relative(root, target);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { exists: false, reason: 'path-outside-workspace' };
      try {
        const [realRoot, realTarget] = await Promise.all([fs.realpath(root), fs.realpath(target)]);
        const relReal = path.relative(realRoot, realTarget);
        if (!relReal || relReal.startsWith('..') || path.isAbsolute(relReal)) return { exists: false, reason: 'path-outside-workspace' };
        const stat = await fs.stat(realTarget);
        if (!stat.isFile()) return { exists: false, reason: 'not-a-file' };
        if (stat.size > maxBytes) return { exists: true, bytes: stat.size, content: '', truncated: true, reason: 'file-too-large' };
        const content = await fs.readFile(realTarget, 'utf8');
        return { exists: true, bytes: Buffer.byteLength(content, 'utf8'), content, truncated: false };
      } catch (error) {
        if (error?.code === 'ENOENT') return { exists: false, reason: 'file-missing' };
        return { exists: false, reason: String(error?.code ?? error?.message ?? 'read-error').slice(0, 80) };
      }
    },
  };
}
