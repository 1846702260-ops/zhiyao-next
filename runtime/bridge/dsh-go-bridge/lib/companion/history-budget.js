// Wire-size guard for native Session history pages and follow opening snapshots.
// Trims only the OLDEST wire records of a page (keeping newest events, seq order,
// cursor and hasMore=true) so long sessions cannot return multi-MB JSON pages or
// stall the host event loop. Stored session logs are never modified.
export const DEFAULT_MAX_BYTES = Number(process.env.ZY_HISTORY_MAX_BYTES || '1500000');
export const DEFAULT_MAX_RECORDS = Number(process.env.ZY_HISTORY_MAX_RECORDS || '400');
export const DEFAULT_STRIP_STREAM = process.env.ZY_HISTORY_STRIP_STREAM === '1';

function stripStream(record) {
  const event = record?.event;
  if (!event || (event.type !== 'assistant/message' && event.type !== 'assistant/attempt')) return record;
  const data = event.data;
  if (!data || typeof data !== 'object' || !('stream' in data)) return record;
  const { stream: _omit, ...rest } = data;
  return { ...record, event: { ...event, data: rest } };
}

function recordBytes(record) {
  try { return Buffer.byteLength(JSON.stringify(record), 'utf8'); } catch { return 0; }
}

export function capRecords(records, { maxBytes = DEFAULT_MAX_BYTES, maxRecords = DEFAULT_MAX_RECORDS, stripStreamHistory = DEFAULT_STRIP_STREAM } = {}) {
  if (!Array.isArray(records) || records.length === 0) return { records, trimmed: false, stripped: false };
  if (stripStreamHistory) records = records.map(stripStream);
  let bytes = 0;
  let start = records.length;
  // Always keep at least the newest record to guarantee forward progress.
  for (let i = records.length - 1; i >= 0; i--) {
    const size = recordBytes(records[i]);
    const count = records.length - i;
    if (count > 1 && (count > maxRecords || bytes + size > maxBytes)) break;
    bytes += size;
    start = i;
  }
  const trimmed = start > 0;
  return { records: trimmed ? records.slice(start) : records, trimmed, stripped: stripStreamHistory, bytes };
}

function capPage(page, opts) {
  if (!page || !Array.isArray(page.records)) return page;
  const capped = capRecords(page.records, opts);
  const changed = capped.trimmed || capped.stripped;
  if (!changed) return page;
  return { ...page, records: capped.records, hasMore: capped.trimmed ? true : page.hasMore };
}

export function wrapController(controller, opts = {}) {
  if (!controller || controller.__zyHistoryBudget) return;
  const budget = {
    maxBytes: Number(opts.maxBytes ?? DEFAULT_MAX_BYTES),
    maxRecords: Number(opts.maxRecords ?? DEFAULT_MAX_RECORDS),
    stripStreamHistory: opts.stripStreamHistory ?? DEFAULT_STRIP_STREAM,
  };
  const origPage = controller.page;
  const origEvents = controller.events;
  const origFollow = controller.follow;
  const wrap = (fn) => async function budgeted(request, signal) {
    const result = await fn.call(this, request, signal);
    const before = result?.records?.length ?? 0;
    const out = capPage(result, budget);
    if (out !== result) {
      try { process.stderr.write(`zy-history-budget: page records ${before}->${out.records.length} hasMore=${out.hasMore}\n`); } catch {}
    }
    return out;
  };
  if (typeof origPage === 'function') controller.page = wrap(origPage);
  if (typeof origEvents === 'function') controller.events = wrap(origEvents);
  if (typeof origFollow === 'function') {
    controller.follow = async function* budgetedFollow(request, signal) {
      for await (const frame of origFollow.call(this, request, signal)) {
        if (frame && frame.type === 'snapshot' && Array.isArray(frame.records)) {
          const before = frame.records.length;
          const out = capPage(frame, budget);
          if (out !== frame) {
            try { process.stderr.write(`zy-history-budget: snapshot records ${before}->${out.records.length} hasMore=${out.hasMore}\n`); } catch {}
          }
          yield out;
        } else {
          yield frame;
        }
      }
    };
  }
  Object.defineProperty(controller, '__zyHistoryBudget', { value: { origPage, origEvents, origFollow, budget }, enumerable: false, configurable: true });
}

export function unwrapController(controller) {
  const saved = controller?.__zyHistoryBudget;
  if (!saved) return;
  if (typeof saved.origPage === 'function') controller.page = saved.origPage;
  if (typeof saved.origEvents === 'function') controller.events = saved.origEvents;
  if (typeof saved.origFollow === 'function') controller.follow = saved.origFollow;
  delete controller.__zyHistoryBudget;
}
