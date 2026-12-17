'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { L } = require('./helpers');

test('int32 semantics: wraparound, truncating division, total division', () => {
  assert.equal(L.evalOp('add', 2147483647, 1), -2147483648);
  assert.equal(L.evalOp('mul', 65536, 65536), 0);
  assert.equal(L.evalOp('div', -7, 2), -3);
  assert.equal(L.evalOp('mod', -7, 2), -1);
  assert.equal(L.evalOp('div', 5, 0), 0);
  assert.equal(L.evalOp('mod', 5, 0), 0);
  assert.equal(L.evalOp('div', -2147483648, -1), -2147483648);
  assert.equal(L.evalOp('shl', 1, 33), 2);
  assert.equal(L.evalOp('shr', -8, 1), -4);
  assert.equal(L.evalOp('not', 0), -1);
  assert.equal(L.evalOp('lt', -1, 0), 1);
});

test('parse and print round trip', () => {
  const src = `func f(a, b) {
entry:
  x = add a b
  y = phi entry:x, other:3
  z = call g x 4
  print z
  br x one two
one:
  ret
two:
  ret -5
}`;
  const mod = L.parseModule(src);
  const printed = L.printModule(mod);
  assert.equal(L.printModule(L.parseModule(printed)), printed);
  assert.match(printed, /ret 0/);
  assert.match(printed, /y = phi entry:x, other:3/);
});

test('br to the same label twice is normalised to jmp', () => {
  const f = L.parseFunction('func f() {\nentry:\n  br 1 a a\na:\n  ret 1\n}');
  assert.equal(f.blocks[0].insts[0].op, 'jmp');
});

test('parse errors carry line numbers', () => {
  const cases = [
    ['func f() {\nentry:\n  x = frob 1 2\n  ret x\n}', /line 3: unknown operation 'frob'/],
    ['func f() {\nentry:\n  jmp nowhere\n}', /unknown label 'nowhere'/],
    ['func f() {\nentry:\n  x = 1\n}', /does not end in jmp, br or ret/],
    ['func f() {\nentry:\n  ret 1\n  x = 2\n}', /line 4: instruction after terminator/],
    ['func f() {\n  x = 1\n}', /line 2: instruction before the first label/],
    ['func f() {\nentry:\n  ret 1\n', /missing a closing/],
  ];
  for (const [src, re] of cases) assert.throws(() => L.parseModule(src), re);
});

test('interpreter: reads of unassigned variables give 0, calls and prints work', () => {
  const mod = L.parseModule(`
func sq(x) {
entry:
  y = mul x x
  ret y
}
func main(n) {
entry:
  print ghost
  r = call sq n
  print r
  ret r
}`);
  const out = L.run(mod, 'main', [-9]);
  assert.equal(out.result, 81);
  assert.deepEqual(out.output, [0, 81]);
});

test('interpreter: step limit and call depth are enforced', () => {
  const loop = L.parseModule('func f() {\nentry:\n  jmp entry\n}');
  assert.throws(() => L.run(loop, 'f', [], { maxSteps: 1000 }), L.StepLimitError);
  assert.equal(L.observe(loop, 'f', [], { maxSteps: 1000 }), 'timeout');
  const rec = L.parseModule('func f() {\nentry:\n  x = call f\n  ret x\n}');
  assert.throws(() => L.run(rec, 'f', []), L.StepLimitError);
});

test('interpreter: phis in one block are a parallel assignment', () => {
  const mod = L.parseModule(require('fs').readFileSync(`${__dirname}/../examples/swap.ir`, 'utf8'));
  // a, b swap n-1 times: n=1 -> 12, n=2 -> 21, n=5 -> 12
  assert.equal(L.run(mod, 'swap', [1]).result, 12);
  assert.equal(L.run(mod, 'swap', [2]).result, 21);
  assert.equal(L.run(mod, 'swap', [5]).result, 12);
});
