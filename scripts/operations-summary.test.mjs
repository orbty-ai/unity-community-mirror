import test from 'node:test';
import assert from 'node:assert/strict';
import {summary} from './operations-summary.mjs';
test('operations summary distinguishes measured counts from missing telemetry',()=>{
 const text=summary({active:['a'],locks:{v1:{}},status:{a:{state:'rejected'}},discoveryPending:[{},{}]},123,456);
 assert.match(text,/SNAPSHOT_BYTES \| 123/);assert.match(text,/BUNDLE_BYTES \| 456/);assert.match(text,/ACTIVE_PLUGINS \| 1/);assert.match(text,/PENDING_REPOS \| 2/);assert.match(text,/API_CALLS \| NOT_RECORDED/);assert.match(summary({},0,null),/NOT_AVAILABLE/);
});
