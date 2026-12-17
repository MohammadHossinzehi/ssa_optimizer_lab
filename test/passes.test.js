'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { L, differential } = require('./helpers');

const example = (name) => L.parseModule(fs.readFileSync(`${__dirname}/../examples/${name}.ir`, 'utf8'));
const count = (fn, op) => fn.blocks.reduce((n, b) => n + b.insts.filter((i) => i.op === op).length, 0);
const size = (fn) => fn.blocks.reduce((n, b) => n + b.insts.length, 0);

test('SCCP proves a loop carried value constant and folds the dead branch', () => {
  const f = example('constants').functions[0];
  const ssa = L.toSSA(f);
  L.sccp(ssa);
  L.assertSSA(ssa);
  const text = L.printFunction(ssa);
  assert.match(text, /ret 42/);
  assert.doesNotMatch(text, /weird/);
  assert.doesNotMatch(text, /\bk\./);
  for (const n of [0, 1, 9]) assert.equal(L.run({ functions: [ssa] }, 'main', [n]).result, 42);
});

test('SCCP is strictly stronger than folding then pruning', () => {
  // x is 1 on the only executable path, so the branch on x is decided, which
  // in turn keeps the other definition of x unreachable: a cycle only an
  // optimistic analysis resolves.
  const f = L.parseFunction(`func f(n) {
entry:
  x = 1
  jmp head
head:
  c = eq x 1
  br c ok bad
bad:
  x = 2
  jmp head2
ok:
  i = add i 1
  d = lt i n
  br d head2 out
head2:
  jmp head
out:
  ret x
}`);
  const ssa = L.toSSA(f);
  L.sccp(ssa);
  L.assertSSA(ssa);
  assert.ok(!ssa.blocks.some((b) => b.label === 'bad'));
  assert.match(L.printFunction(ssa), /ret 1/);
});

test('GVN removes cross block redundancy and applies identities', () => {
  const f = example('redundancy').functions[0];
  const ssa = L.toSSA(f);
  L.gvn(ssa);
  L.copyprop(ssa);
  L.dce(ssa);
  L.assertSSA(ssa);
  assert.equal(count(ssa, 'add'), 1, L.printFunction(ssa));
  assert.equal(count(ssa, 'sub'), 0);
  assert.equal(count(ssa, 'mul'), 1); // only r = s * s survives
  assert.equal(differential(f, ssa, 'poly'), null);
});

test('GVN does not merge values across non dominating branches', () => {
  const f = L.parseFunction(`func f(p, q) {
entry:
  br p l r
l:
  a = add p q
  print a
  jmp j
r:
  b = add p q
  print b
  jmp j
j:
  ret 0
}`);
  const ssa = L.toSSA(f);
  L.gvn(ssa);
  assert.equal(count(ssa, 'add'), 2);
});

test('simplify rules are exact on int32 edge values', () => {
  const vals = [0, 1, -1, 2, -2, 7, 2147483647, -2147483648];
  for (const op of L.BINARY) {
    for (const x of vals) {
      for (const k of vals) {
        for (const [a, b] of [['x', k], [k, 'x'], ['x', 'x']]) {
          const s = L.simplify({ op, dest: 'r', args: [a, b] });
          if (s === undefined) continue;
          const env = (v) => (v === 'x' ? x : v);
          const want = L.evalOp(op, env(a), env(b));
          assert.equal(env(s), want, `${op} ${a} ${b} with x=${x}`);
        }
      }
    }
  }
});

test('DCE removes dead phi cycles that use counting would keep', () => {
  const f = L.parseFunction(`func f(n) {
entry:
  jmp head
head:
  i = phi entry:0, body:j
  junk = phi entry:0, body:junk2
  c = lt i n
  br c body out
body:
  junk2 = add junk 3
  j = add i 1
  jmp head
out:
  ret i
}`);
  L.assertSSA(f);
  L.dce(f);
  L.assertSSA(f);
  assert.doesNotMatch(L.printFunction(f), /junk/);
  assert.equal(L.run({ functions: [f] }, 'f', [4]).result, 4);
});

test('copyprop removes copies and trivial phis', () => {
  const f = L.parseFunction(`func f(a) {
entry:
  b = a
  jmp head
head:
  x = phi entry:b, head:x
  c = lt x 3
  br c head out
out:
  ret x
}`);
  L.copyprop(f);
  L.assertSSA(f);
  assert.equal(count(f, 'phi'), 0);
  assert.equal(count(f, 'copy'), 0);
  assert.match(L.printFunction(f), /lt a 3/);
});

test('simplifycfg merges straight line blocks and forwards empty ones', () => {
  const f = L.parseFunction(`func f(p) {
entry:
  br p a b
a:
  jmp b
b:
  x = add p 1
  jmp c
c:
  ret x
}`);
  const ssa = L.toSSA(f);
  L.simplifycfg(ssa);
  L.assertSSA(ssa);
  assert.equal(ssa.blocks.length, 1, L.printFunction(ssa));
});

for (const name of Object.keys(L.PASSES)) {
  test(`${name} alone preserves behaviour and SSA on 400 random programs`, () => {
    for (let seed = 1; seed <= 400; seed++) {
      const f = L.randomProgram(seed);
      const ssa = L.toSSA(f);
      L.PASSES[name](ssa);
      assert.deepEqual(L.verifySSA(ssa), [], `seed ${seed}`);
      assert.equal(differential(f, ssa), null, `seed ${seed}`);
    }
  });
}

test('the default pipeline shrinks random programs and keeps them correct', () => {
  let before = 0;
  let after = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const f = L.randomProgram(seed);
    const ssa = L.toSSA(f);
    before += size(ssa);
    L.optimizeSSA(ssa);
    after += size(ssa);
    assert.equal(differential(f, ssa), null, `seed ${seed}`);
  }
  assert.ok(after < before * 0.8, `only shrank from ${before} to ${after}`);
});

test('optimiser handles calls and keeps their effects', () => {
  const mod = example('calls');
  const c = L.compileModule(mod);
  const a = L.run(mod, 'main', [12]);
  const b = L.run(c.out, 'main', [12]);
  assert.deepEqual(b.output, a.output);
  assert.equal(b.result, a.result);
});
