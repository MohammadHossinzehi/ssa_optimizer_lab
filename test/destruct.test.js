'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { L, differential } = require('./helpers');

function runParallel(copies, env) {
  const vals = copies.map(({ src }) => (typeof src === 'number' ? src : env.get(src) ?? 0));
  const out = new Map(env);
  copies.forEach(({ dst }, i) => out.set(dst, vals[i]));
  return out;
}
function runSequence(seq, env) {
  const out = new Map(env);
  for (const { dst, src } of seq) out.set(dst, typeof src === 'number' ? src : out.get(src) ?? 0);
  return out;
}

test('sequentialize matches parallel semantics on random permutations and cycles', () => {
  const r = L.rng(99);
  const regs = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  for (let t = 0; t < 3000; t++) {
    const k = r.int(1, regs.length);
    const dsts = regs.slice().sort(() => r.next() - 0.5).slice(0, k);
    const copies = dsts.map((dst) => ({ dst, src: r.chance(0.15) ? r.int(-3, 3) : r.pick(regs) }));
    let tmpN = 0;
    const seq = L.sequentialize(copies, () => `t${tmpN++}`);
    const env = new Map(regs.map((x, i) => [x, i * 10 + 1]));
    const want = runParallel(copies, env);
    const got = runSequence(seq, env);
    for (const x of regs) assert.equal(got.get(x), want.get(x), JSON.stringify(copies));
    // At most one temporary per cycle.
    assert.ok(tmpN <= Math.floor(k / 2) + 1);
  }
});

test('a pure rotation needs exactly one temporary', () => {
  const copies = [{ dst: 'a', src: 'b' }, { dst: 'b', src: 'c' }, { dst: 'c', src: 'a' }];
  let n = 0;
  const seq = L.sequentialize(copies, () => `t${n++}`);
  assert.equal(n, 1);
  assert.equal(seq.length, 4);
});

test('swap problem: phis reading each other leave SSA correctly', () => {
  const mod = L.parseModule(fs.readFileSync(`${__dirname}/../examples/swap.ir`, 'utf8'));
  const ssa = mod.functions[0];
  const out = L.fromSSA(L.cloneFunction(ssa));
  for (const n of [0, 1, 2, 3, 6, 7]) {
    assert.equal(L.run({ functions: [out] }, 'swap', [n]).result, L.run(mod, 'swap', [n]).result, `n=${n}`);
  }
  assert.match(L.printFunction(out), /tmp/);
});

test('lost copy problem: a phi result used after the loop survives', () => {
  const f = L.parseFunction(`func f(n) {
entry:
  jmp loop
loop:
  x = phi entry:1, loop:y
  y = add x 1
  c = lt y n
  br c loop exit
exit:
  ret x
}`);
  const out = L.fromSSA(L.cloneFunction(f));
  for (const n of [0, 1, 2, 5, 9]) {
    assert.equal(L.run({ functions: [out] }, 'f', [n]).result, L.run({ functions: [f] }, 'f', [n]).result, `n=${n}`);
  }
});

test('copies coalesce into their definition when that is invisible', () => {
  const mod = L.parseModule(fs.readFileSync(`${__dirname}/../examples/calls.ir`, 'utf8'));
  const c = L.compileModule(mod);
  const main = c.out.functions.find((f) => f.name === 'main');
  const copies = main.blocks.flatMap((b) => b.insts).filter((i) => i.op === 'copy' && typeof i.args[0] === 'string');
  assert.equal(copies.length, 0, L.printFunction(main));
  assert.ok(L.run(c.out, 'main', [10]).steps <= L.run(mod, 'main', [10]).steps);
});

test('full pipeline round trip on 1500 random programs', () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const f = L.randomProgram(seed, { maxDepth: 3 + (seed % 2) });
    const { ssa, out } = L.compileFunction(f);
    assert.equal(differential(f, ssa), null, `ssa seed ${seed}`);
    const d = differential(f, out);
    assert.equal(d, null, `out seed ${seed}: ${JSON.stringify(d)}`);
    assert.ok(!out.blocks.some((b) => b.insts.some((i) => i.op === 'phi')));
  }
});
