// Runs dmFixValues_ against a small stand-in for a sheet: node tests/fixvalues.js
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const ctx = {}; vm.createContext(ctx); vm.runInContext(fs.readFileSync(__dirname + '/../sheets-addon/Code.gs', 'utf8'), ctx);
function run(col, first, last, end = 30, conf = {}, answer = 1, vals = {}) {
  const f = Array.from({ length: end }, (_, i) => [col[i + 1] || '', conf[i + 1] || '']), v = f.map((_, i) => [vals[i + 1] || 'L' + (i + 1), 0.5]), w = [];
  let asked = 0;
  const sheet = { getLastRow: () => end, getRange: (r, c, n) => ({ getFormulas: () => f.slice(r - 1, r - 1 + n), getValues: () => v.slice(r - 1, r - 1 + n),
    setValues: (o) => { assert.equal(o.length, n); assert.equal(o[0][0], 'L' + r); w.push([r, r + n - 1]); w.out = o; } }) };
  const ok = ctx.dmFixValues_({ ButtonSet: {}, Button: { YES: 1 }, alert: () => { asked++; return answer; } }, sheet, 2, first, last);
  return { ok, asked, w: JSON.stringify(w), out: w.out };
}
const F = (r) => '=DM_CLASSIFY(' + r + ',"Bug,Praise",TRUE)';
const two = { 2: F('A2:A5'), 8: '=SUM(1,1)', 12: F('A12:A21') };
assert.equal(run(two, 12, 15).w, '[[12,21]]');            // second output, first one untouched
assert.equal(run(two, 14, 15).w, '[[12,21]]');            // selection inside the output
assert.equal(run(two, 2, 15).w, '[[2,5],[12,21]]');       // both, B8 untouched
assert.equal(run(two, 23, 25).asked, 0);                  // plain values below: nothing to do
assert.equal(run({ 2: F('A2:A11') }, 2, 5).w, '[[2,11]]');
assert.equal(run({ 2: F('A2:A') }, 2, 5).w, '[[2,30]]');  // open range
assert.equal(run({ 2: F("'My tab'!$A$2:$A$4") }, 2, 5).w, '[[2,4]]');
assert.equal(run({ 2: F('A2'), 3: F('A3'), 4: F('A4') }, 2, 3).w, '[[2,3]]'); // one formula per row
assert.equal(run({ 2: '=ARRAYFORMULA(DM_CLASSIFY(Texts;E1:E3;TRUE))', 9: '=1' }, 3, 3).w, '[[2,8]]');
assert.equal(run(two, 12, 15, 30, { 19: '=1+1' }).out[7][1], '=1+1');
const no = run(two, 12, 15, 30, {}, 0); assert.equal(no.ok, false); assert.equal(no.w, '[]');
for (const e of ['#NAME?', '#REF!', '#N/A', 'Loading...']) { const x = run(two, 12, 15, 30, {}, 1, { 12: e }); assert.equal(x.ok, false); assert.equal(x.w, '[]'); }

console.log('fixvalues ok');
