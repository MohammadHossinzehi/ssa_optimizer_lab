'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { L, differential } = require('./helpers');

const example = (name) => L.parseModule(fs.readFileSync(`${__dirname}/../examples/${name}.ir`, 'utf8'));
const phis = (fn) => fn.blocks.flatMap((b) => b.insts.filter((i) => i.op === 'phi'));

test('gcd: phis for a and b at the loop header, none for t or z', () => {
  const ssa = L.assertSSA(L.toSSA(example('gcd').functions[0]));
  const header = ssa.blocks.find((b) => b.label === 'loop');
  const names = phis(ssa).map((p) => p.dest.split('.')[0]).sort();
  assert.deepEqual(names, ['a', 'b']);
  assert.ok(header.insts.slice(0, 2).every((i) => i.op === 'phi'));
  assert.equal(L.run({ functions: [ssa] }, 'gcd', [48, 18]).result, 6);
});

test('random programs: SSA verifies and behaves exactly like the input', () => {
  for (let seed = 1; seed <= 800; seed++) {
    const f = L.randomProgram(seed);
    for (const pruned of [true, false]) {
      const ssa = L.toSSA(f, { pruned });
      assert.deepEqual(L.verifySSA(ssa), [], `seed ${seed} pruned=${pruned}`);
      assert.equal(differential(f, ssa), null, `seed ${seed} pruned=${pruned}`);
    }
  }
});

test('pruned SSA never places more phis than minimal SSA, and usually fewer', () => {
  let fewer = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const f = L.randomProgram(seed);
    const p = L.toSSA(f).ssaStats.phis;
    const m = L.toSSA(f, { pruned: false }).ssaStats.phis;
    assert.ok(p <= m, `seed ${seed}`);
    if (p < m) fewer++;
  }
  assert.ok(fewer > 100, `pruning only helped in ${fewer} programs`);
});

test('pruned SSA has no dead phis on random programs', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const ssa = L.toSSA(L.randomProgram(seed));
    const before = phis(ssa).length;
    // A phi kept by liveness must be used by something (maybe another phi).
    const used = new Set();
    for (const b of ssa.blocks) for (const i of b.insts) for (const x of L.operands(i)) used.add(x);
    for (const p of phis(ssa)) assert.ok(used.has(p.dest), `seed ${seed}: dead phi ${p.dest}`);
    assert.ok(before >= 0);
  }
});

test('entry block with a back edge gets a fresh entry', () => {
  const f = L.parseFunction(`func f(n) {
entry:
  n = sub n 1
  c = gt n 0
  br c entry done
done:
  ret n
}`);
  const ssa = L.assertSSA(L.toSSA(f));
  assert.notEqual(ssa.blocks[0].label, 'entry');
  assert.equal(L.run({ functions: [ssa] }, 'f', [5]).result, 0);
});

test('verifier catches broken SSA', () => {
  const bad = L.parseFunction(`func f(a) {
entry:
  x = add a 1
  x = add x 1
  br x l r
l:
  y = 1
  jmp j
r:
  jmp j
j:
  z = phi l:y
  w = add y 1
  ret w
}`);
  const errs = L.verifySSA(bad).join('\n');
  assert.match(errs, /'x' is defined more than once/);
  assert.match(errs, /phi z in 'j' has inputs \[l\] but preds are \[l,r\]/);
  assert.match(errs, /use of 'y' in 'j' is not dominated/);
});

test('liveness: loop carried variables are live around the loop', () => {
  const f = example('gcd').functions[0];
  const { liveIn, liveOut } = L.liveness(f);
  assert.deepEqual([...liveIn.get('loop')].sort(), ['a', 'b']);
  assert.deepEqual([...liveOut.get('body')].sort(), ['a', 'b']);
  assert.deepEqual([...liveIn.get('done')], ['a']);
});
