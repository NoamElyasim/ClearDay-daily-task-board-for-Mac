import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newer, shouldAnnounce, throttle } from '../src/shared/version.mjs';

test('newer compares release versions part by part', () => {
  assert.equal(newer('0.9.0', '0.8.1'), true);
  assert.equal(newer('0.10.0', '0.9.9'), true);
  assert.equal(newer('v1.0.0', '0.99.0'), true);
  assert.equal(newer('0.9.0', '0.9.0'), false);
  assert.equal(newer('0.8.1', '0.9.0'), false);
  assert.equal(newer('0.9.1-beta', '0.9.0'), true);
  assert.equal(newer('0.9', '0.9.0'), false);
});

test('a new version is announced once, unless it was dismissed with Later', () => {
  const base = { latest: '0.13.2', current: '0.13.1', skipped: null, announced: null };
  assert.equal(shouldAnnounce(base), true);
  assert.equal(shouldAnnounce({ ...base, announced: '0.13.2' }), false);   // already announced
  assert.equal(shouldAnnounce({ ...base, skipped: '0.13.2' }), false);     // Later
  assert.equal(shouldAnnounce({ ...base, announced: '0.13.1' }), true);    // an older one was
  assert.equal(shouldAnnounce({ ...base, current: '0.13.2' }), false);     // already on it
  assert.equal(shouldAnnounce({ ...base, latest: undefined }), false);
});

test('checks asked for often run at most once per gap', () => {
  let t = 0;
  const gate = throttle(10, () => t);
  assert.equal(gate.ready(), true);
  t = 5; assert.equal(gate.ready(), false);
  t = 10; assert.equal(gate.ready(), true);
  t = 12; gate.stamp();               // a scheduled check counts too
  t = 20; assert.equal(gate.ready(), false);
  t = 22; assert.equal(gate.ready(), true);
});
