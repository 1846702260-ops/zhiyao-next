// Pure timing/stage recorder for Chat vs manual Work pairing (host side).
// No I/O, no network, no model call: callers mark real events they already observed.
export const STAGES = ['receivedAt', 'modelStartAt', 'firstTokenAt', 'toolAt', 'acceptedAt', 'terminalAt', 'deliveredAt'];

export function createStageRecorder(now = Date.now) {
  const samples = [];
  const open = new Map();
  return {
    start(id, meta = {}) {
      const sample = { id: String(id ?? `s-${samples.length + 1}`), meta, receivedAt: now() };
      open.set(sample.id, sample);
      return sample;
    },
    mark(id, stage, at = now()) {
      const sample = open.get(String(id));
      if (!sample || !STAGES.includes(stage)) return null;
      if (sample[stage] === undefined) sample[stage] = at;
      return sample[stage];
    },
    finish(id, extra = {}) {
      const key = String(id);
      const sample = open.get(key);
      if (!sample) return null;
      open.delete(key);
      const done = { ...sample, ...extra };
      samples.push(done);
      return done;
    },
    samples() { return samples.slice(); },
  };
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1];
  return next !== undefined ? sorted[base] + (next - sorted[base]) * rest : sorted[base];
}

export function percentile(values, q) {
  const sorted = (Array.isArray(values) ? values : []).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return quantile(sorted, Math.min(1, Math.max(0, q)));
}

function delta(list, from, to) {
  const out = [];
  for (const s of list) {
    if (Number.isFinite(s?.[from]) && Number.isFinite(s?.[to]) && s[to] >= s[from]) out.push(s[to] - s[from]);
  }
  return out;
}

/** Summarize stage deltas: count, P50/P95 (ms), min/max, plus request/token/unknown-cost totals. */
export function summarizeSamples(samples = []) {
  const list = (Array.isArray(samples) ? samples : []).filter((s) => s && typeof s === 'object');
  const stage = (from, to, label) => {
    const v = delta(list, from, to);
    return {
      label, n: v.length,
      p50: percentile(v, 0.5), p95: percentile(v, 0.95),
      min: v.length ? Math.min(...v) : null, max: v.length ? Math.max(...v) : null,
    };
  };
  return {
    count: list.length,
    stages: [
      stage('receivedAt', 'modelStartAt', 'received→modelStart'),
      stage('receivedAt', 'firstTokenAt', 'received→firstToken'),
      stage('modelStartAt', 'firstTokenAt', 'modelStart→firstToken'),
      stage('receivedAt', 'toolAt', 'received→firstTool'),
      stage('receivedAt', 'acceptedAt', 'received→accepted'),
      stage('receivedAt', 'terminalAt', 'received→terminal'),
      stage('receivedAt', 'deliveredAt', 'received→delivered'),
    ],
    totals: {
      requests: list.reduce((n, s) => n + (Number.isFinite(s.requests) ? s.requests : 1), 0),
      tokens: list.reduce((n, s) => n + (Number.isFinite(s.totalTokens) ? s.totalTokens : 0), 0),
      unknownCostSamples: list.filter((s) => s.cost === 'unknown' || s.cost == null).length,
    },
  };
}

/**
 * Convert a real persisted native task row (createdAtMs / acceptedAtMs / terminalAtMs /
 * receiptDeliveredAtMs or deliveredAt) into one stage sample. No synthetic timings are invented.
 */
export function sampleTaskRow(row = {}) {
  const ms = (v) => (Number.isFinite(v) ? v : undefined);
  const delivered = Number.isFinite(row.receiptDeliveredAtMs) ? row.receiptDeliveredAtMs
    : (Number.isFinite(row.deliveredAt) ? row.deliveredAt : undefined);
  return {
    id: row.taskId,
    receivedAt: ms(row.createdAtMs),
    acceptedAt: ms(row.acceptedAtMs),
    terminalAt: ms(row.terminalAtMs),
    deliveredAt: ms(delivered),
    ...(Number.isFinite(row.usage?.totalTokens) ? { totalTokens: row.usage.totalTokens } : {}),
    ...(row.reviewMode ? { reviewMode: row.reviewMode } : {}),
    cost: row.costClass ?? 'unknown',
  };
}

/** Summarize real Chat-controlled task rows observed on this host (fixture or production). */
export function summarizeTaskRows(rows = []) {
  const samples = (Array.isArray(rows) ? rows : [])
    .filter((r) => r && (r.research || r.standardWork))
    .map(sampleTaskRow);
  return summarizeSamples(samples);
}
