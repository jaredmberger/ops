import assert from 'node:assert/strict';
import test from 'node:test';
import {
  correlationHistoryMetadata,
  readRecentCorrelationSnapshots,
  readOpsEventSummaries
} from '../src/history-kv.js';

const now = new Date('2026-12-19T12:00:00.000Z');
const hkey = at => 'incident-correlation:' + String(9999999999999 - Date.parse(at)).padStart(13,'0') + ':id';
const eventKey = at => 'event:' + at + ':id';
function fakeKv(entries = [], pageSize = 1000) {
  const records = new Map(entries.map(([name,value,metadata]) => [name,{value,metadata}]));
  const reads = [], writes = [], lists = [];
  return {
    reads,writes,lists,records,
    async get(name) { reads.push(name); return records.get(name)?.value ?? null; },
    async put(name, raw, options) {
      writes.push({name,options});
      records.set(name,{value:JSON.parse(raw),metadata:options?.metadata});
    },
    async list({prefix,cursor}) {
      lists.push({prefix,cursor});
      const names = [...records.keys()].filter(name => name.startsWith(prefix)).sort();
      const start = Number(cursor || 0);
      const keys = names.slice(start,start+pageSize).map(name => ({name,metadata:records.get(name).metadata}));
      const next = start+keys.length;
      return {keys,list_complete:next>=names.length,cursor:next<names.length?String(next):undefined};
    }
  };
}

test('historical correlation uses compact metadata, reads only recent legacy keys, skips mutable keys and old pages', async () => {
  const recent = {generatedAt:'2026-12-19T10:00:00.000Z',status:'healthy',summary:{activeGroups:0,underlyingActiveIncidents:0},activeGroups:[{details:'full record preserved'}]};
  const legacy = {generatedAt:'2026-12-19T09:00:00.000Z',status:'attention',summary:{activeGroups:2,underlyingActiveIncidents:3}};
  const old = {generatedAt:'2026-12-17T10:00:00.000Z',status:'healthy'};
  const kv = fakeKv([
    [hkey(recent.generatedAt),recent,correlationHistoryMetadata(recent)],
    [hkey(legacy.generatedAt),legacy],
    [hkey(old.generatedAt),old],
    ['incident-correlation:latest',recent],
    ['incident-correlation:state',{}]
  ],2);
  const result = await readRecentCorrelationSnapshots(kv,now,1440);
  assert.deepEqual(result.map(r=>r.status),['attention','healthy']);
  assert.deepEqual(kv.reads,[hkey(legacy.generatedAt)]);
  assert.equal(kv.lists.length,2);
  assert.deepEqual(kv.records.get(hkey(recent.generatedAt)).value,recent);
  assert.deepEqual(result[1].summary,recent.summary);
});

test('malformed or absent metadata falls back to the full history value', async () => {
  const snapshot = {generatedAt:'2026-12-19T10:00:00.000Z',status:'observing',summary:{activeGroups:0,underlyingActiveIncidents:0}};
  const key = hkey(snapshot.generatedAt);
  const kv = fakeKv([[key,snapshot,{historySchema:1,generatedAt:'invalid'}]]);
  assert.deepEqual(await readRecentCorrelationSnapshots(kv,now,1440),[snapshot]);
  assert.deepEqual(kv.reads,[key]);
});

test('event index caches classifications but still detects new events, excludes old keys, and refreshes daily', async () => {
  const recent = '2026-12-19T10:00:00.000Z', older = '2026-11-21T00:00:00.000Z', ignored = '2026-12-18T10:00:00.000Z';
  const old = '2026-11-01T00:00:00.000Z';
  const ops = fakeKv();
  const errors = fakeKv([
    [eventKey(recent),{at:recent,kind:'ops-recovery',source:'Curator Ops'}],
    [eventKey(older),{at:older,kind:'ops-incident',source:'Curator Ops'}],
    [eventKey(ignored),{at:ignored,kind:'ops-incident',source:'Another service'}],
    [eventKey(old),{at:old,kind:'ops-incident',source:'Curator Ops'}]
  ],1);
  const first = await readOpsEventSummaries(ops,errors,now);
  assert.deepEqual(first.map(e=>e.kind),['ops-recovery','ops-incident']);
  assert.equal(errors.reads.length,3);
  assert.ok(!errors.reads.includes(eventKey(old)));
  errors.reads.length=0;
  const newAt='2026-12-19T11:00:00.000Z';
  errors.records.set(eventKey(newAt),{value:{at:newAt,kind:'ops-incident',source:'Curator Ops'}});
  const second=await readOpsEventSummaries(ops,errors,new Date(now.getTime()+300000));
  assert.equal(second.length,3);
  assert.deepEqual(errors.reads,[eventKey(newAt)]);
  errors.reads.length=0;
  const third=await readOpsEventSummaries(ops,errors,new Date(now.getTime()+86400000));
  assert.equal(third.length,3);
  assert.equal(errors.reads.length,4);
});

test('temporarily missing event values are not cached as non-Ops events', async () => {
  const ops=fakeKv(), at='2026-12-19T10:00:00.000Z',key=eventKey(at);
  const errors=fakeKv([[key,null]]);
  assert.deepEqual(await readOpsEventSummaries(ops,errors,now),[]);
  errors.records.set(key,{value:{at,kind:'ops-incident',source:'Curator Ops'}});
  assert.deepEqual(await readOpsEventSummaries(ops,errors,now),[{at,kind:'ops-incident'}]);
  assert.deepEqual(errors.reads,[key,key]);
});

test('correlation writer preserves the full historical snapshot and includes compact KV list metadata', async () => {
  const { default: worker } = await import('../src/incident-correlation.js');
  const ops = fakeKv(), errors = fakeKv();
  const response = await worker.fetch(
    new Request('https://ops.example/api/incident-correlation-check-now',{method:'POST'}),
    {CURATOR_OPS_RECORDS:ops,CURATOR_ERROR_RECORDS:errors},{});
  assert.equal(response.status,200);
  const snapshot = (await response.json()).snapshot;
  const history = ops.writes.find(w=>/^incident-correlation:\d{13}:/.test(w.name));
  assert.ok(history);
  assert.deepEqual(ops.records.get(history.name).value,snapshot);
  assert.deepEqual(history.options.metadata,correlationHistoryMetadata(snapshot));
  assert.equal(history.options.expirationTtl,180*86400);
});
