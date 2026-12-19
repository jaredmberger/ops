// Compact, disposable read indexes. Full snapshots and events remain authoritative.
const CORRELATION_PREFIX = 'incident-correlation:';
const EVENT_PREFIX = 'event:';
const REVERSE_EPOCH = 9999999999999;
const DAY_MS = 86400000;
const EVENT_CACHE_KEY = 'operational-history:event-index:v1';
const CACHE_TTL = 2 * 24 * 60 * 60;

export function correlationHistoryMetadata(snapshot) {
  return {
    historySchema: 1,
    generatedAt: snapshot.generatedAt,
    status: snapshot.status,
    summary: {
      activeGroups: Number(snapshot.summary?.activeGroups || 0),
      underlyingActiveIncidents: Number(snapshot.summary?.underlyingActiveIncidents || 0)
    }
  };
}

function correlationKeyTime(name) {
  const match = /^incident-correlation:(\d{13}):/.exec(name);
  return match ? REVERSE_EPOCH - Number(match[1]) : null;
}

async function* listKeys(kv, prefix) {
  let cursor;
  do {
    const page = await kv.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const item of page.keys) yield item;
    if (page.list_complete !== false) return;
    if (!page.cursor || page.cursor === cursor) throw new Error('KV list returned an invalid continuation cursor');
    cursor = page.cursor;
  } while (cursor);
}

export async function readRecentCorrelationSnapshots(kv, now, minutes) {
  const cutoff = now.getTime() - minutes * 60000;
  const out = [];
  for await (const item of listKeys(kv, CORRELATION_PREFIX)) {
    const keyTime = correlationKeyTime(item.name);
    // History keys sort newest-first; once a timestamped key is too old,
    // every subsequent history key is older. Skip mutable latest/state keys.
    if (keyTime === null) continue;
    if (keyTime < cutoff) break;
    if (keyTime > now.getTime()) continue;
    const meta = item.metadata;
    const usable = meta?.historySchema === 1 &&
      Date.parse(meta.generatedAt) === keyTime &&
      typeof meta.status === 'string' &&
      Number.isFinite(meta.summary?.activeGroups) &&
      Number.isFinite(meta.summary?.underlyingActiveIncidents);
    // Existing records, restored backups, and incomplete metadata remain readable.
    const value = usable ? meta : await kv.get(item.name, 'json');
    const ts = Date.parse(value?.generatedAt || '');
    if (!value || !Number.isFinite(ts) || ts < cutoff || ts > now.getTime()) continue;
    out.push(value);
  }
  return out.sort((a,b) => String(a.generatedAt).localeCompare(String(b.generatedAt)));
}

function* eventMonthPrefixes(cutoff, now) {
  const date = new Date(cutoff);
  date.setUTCDate(1);
  date.setUTCHours(0,0,0,0);
  while (date.getTime() <= now.getTime()) {
    yield EVENT_PREFIX + date.toISOString().slice(0,7);
    date.setUTCMonth(date.getUTCMonth()+1);
  }
}

function eventKeyTime(name) {
  // Error Bus event writers append an ISO timestamp and unique suffix.
  const match = /^event:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z):/.exec(name);
  return match ? Date.parse(match[1]) : NaN;
}

export async function readOpsEventSummaries(opsKv, errorKv, now) {
  const cutoff = now.getTime() - 30 * DAY_MS;
  let cached;
  try { cached = await opsKv.get(EVENT_CACHE_KEY, 'json'); }
  catch (error) { console.warn('Ops event read index unavailable', error?.message || String(error)); }
  const builtAt = Date.parse(cached?.builtAt || '');
  const age = now.getTime() - builtAt;
  const valid = cached?.version === 1 && Number.isFinite(age) && age >= 0 && age < DAY_MS &&
    Array.isArray(cached.entries);
  const previous = new Map(valid ? cached.entries.filter(entry =>
    Array.isArray(entry) && typeof entry[0] === 'string' &&
    (entry[1] === null || (['ops-incident','ops-recovery'].includes(entry[1]?.kind) &&
      Number.isFinite(Date.parse(entry[1]?.at || ''))))) : []);
  const next = new Map();
  const out = [];

  // Event records have immutable, unique keys. Re-list the relevant months
  // on every collection to detect new events; refresh classifications daily.
  for (const prefix of eventMonthPrefixes(cutoff, now)) {
    for await (const item of listKeys(errorKv, prefix)) {
      const keyTime = eventKeyTime(item.name);
      if (!Number.isFinite(keyTime) || keyTime < cutoff || keyTime > now.getTime()) continue;
      let summary;
      if (previous.has(item.name)) {
        summary = previous.get(item.name);
      } else {
        const value = await errorKv.get(item.name, 'json');
        // A transiently missing value may appear later; don't cache a miss.
        if (!value) continue;
        const at = Date.parse(value.at || '');
        summary = value.source === 'Curator Ops' &&
          ['ops-incident','ops-recovery'].includes(value.kind) && Number.isFinite(at)
          ? { kind: value.kind, at: value.at } : null;
      }
      next.set(item.name, summary);
      if (summary && Date.parse(summary.at) >= cutoff && Date.parse(summary.at) <= now.getTime()) out.push(summary);
    }
  }

  try {
    await opsKv.put(EVENT_CACHE_KEY, JSON.stringify({
      version: 1, builtAt: valid ? cached.builtAt : now.toISOString(), entries: [...next]
    }), { expirationTtl: CACHE_TTL });
  } catch (error) {
    // A failed cache write must not invalidate the freshly read history.
    console.warn('Ops event read index write failed', error?.message || String(error));
  }
  return out.sort((a,b) => String(b.at).localeCompare(String(a.at)));
}
