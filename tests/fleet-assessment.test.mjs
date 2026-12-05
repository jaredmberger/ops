import test from 'node:test';
import assert from 'node:assert/strict';
import { assessFleet } from '../src/fleet-assessment.js';
const snapshot=(summary,services=[])=>({generatedAt:'2026-12-05T09:50:00Z',summary,services});
const healthy=()=>({reachability:snapshot({healthy:15,total:15}),drift:snapshot({inSync:10,total:10}),scheduled:snapshot({healthy:5,total:5})});
test('nine verified deployments and one unknown are advisory, not degraded',()=>{
 const data=healthy();
 data.drift=snapshot({inSync:9,total:10,unknown:1},[{name:'Example Worker',state:'unknown'}]);
 const result=assessFleet(data);
 assert.equal(result.state,'advisory');
 assert.match(result.detail,/Example Worker/);
});
test('confirmed failures outrank verification uncertainty',()=>{
 const data=healthy();data.drift.summary.unknown=1;data.reachability.summary.degraded=1;
 assert.equal(assessFleet(data).state,'degraded');
 data.reachability.summary.persistent=1;
 assert.equal(assessFleet(data).state,'attention');
});
test('confirmed drift and stale jobs remain attention items',()=>{
 const data=healthy();data.drift.summary.drift=1;assert.equal(assessFleet(data).state,'attention');
 data.drift.summary.drift=0;data.scheduled.summary.stale=1;assert.equal(assessFleet(data).state,'attention');
});
test('recovery clears the advisory; missing telemetry is not healthy',()=>{
 assert.equal(assessFleet({}).state,'advisory');
 assert.equal(assessFleet(healthy()).state,'healthy');
});
test('first failure observes quietly',()=>{
 const data=healthy();data.reachability.summary.observing=1;
 assert.equal(assessFleet(data).state,'observing');
});
