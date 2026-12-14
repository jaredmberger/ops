import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize} from '../src/research-agent-monitor.js';
const now=Date.parse('2026-12-14T02:35:00Z');
const run=(id,event='schedule',conclusion='success')=>({id,event,created_at:'2026-12-13T12:17:00Z',status:'completed',conclusion,jobs:[{name:'research',conclusion:'success'}]});
const entry=id=>({investigated_at:'2026-12-13',dossier:'https://github.com/jaredmberger/Ocean-Liner-Curator/actions/runs/'+id});
test('matches real ledger URLs without trailing slash, independent of date',()=>{
 const entries=Array.from({length:5},()=>({...entry(123),investigated_at:'2026-12-14'}));
 entries.push(entry(1234));
 const s=summarize([run(123)],entries,now);
 assert.equal(s.executions[0].recorded,5);
 assert.equal(s.status,'operational');
 assert.equal(s.history.at(-1).status,'scheduled');
 assert.equal(s.history.at(-1).recorded,null);
});
test('future schedule cannot hide failure; manual runs shown separately',()=>{
 const s=summarize([run(123,'schedule','failure'),run(456,'workflow_dispatch')],[entry(456)],now);
 assert.equal(s.status,'failed');
 assert.equal(s.executions.find(r=>r.runId===456).recorded,1);
 assert.equal(s.executions.find(r=>r.runId===456).target,null);
 assert.equal(s.executions.find(r=>r.runId===456).generated,null);
});
test('cancelled is not failed; unmatched ledger counts do not imply generation',()=>{
 const s=summarize([run(123,'schedule','cancelled')],[],now);
 assert.equal(s.status,'cancelled');
 assert.equal(s.executions[0].generated,null);
});
