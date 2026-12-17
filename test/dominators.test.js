'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { L } = require('./helpers');

// Brute force: d dominates b iff b is unreachable from the entry once d is
// deleted (or d === b).
function naiveDominators(fn) {
  const map = L.blockMap(fn);
  const entry = fn.blocks[0].label;
  const reach = (banned) => {
    const seen = new Set();
    if (banned === entry) return seen;
    const stack = [entry];
    seen.add(entry);
    while (stack.length) {
      for (const s of L.successors(map.get(stack.pop()))) {
        if (s !== banned && !seen.has(s)) { seen.add(s); stack.push(s); }
      }
    }
    return seen;
  };
  const reachable = reach(null);
  const doms = new Map();
  for (const b of reachable) doms.set(b, new Set([b]));
  for (const d of reachable) {
    const r = reach(d);
    for (const b of reachable) if (!r.has(b)) doms.get(b).add(d);
  }
  // idom(b) is the strict dominator dominated by all the others.
  const idom = new Map();
  for (const [b, ds] of doms) {
    if (b === entry) { idom.set(b, null); continue; }
    const strict = [...ds].filter((d) => d !== b);
    idom.set(b, strict.find((c) => strict.every((d) => doms.get(c).has(d))));
  }
  return { idom, doms };
}

const sorted = (m) => [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}:${v}`).join(' ');

test('CHK and Lengauer Tarjan agree with brute force on 1500 random graphs', () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const g = L.randomCFG(seed, 2 + (seed % 30));
    const { idom } = naiveDominators(g);
    const want = sorted(idom);
    assert.equal(sorted(L.dominatorsCHK(g)), want, `CHK seed ${seed}`);
    assert.equal(sorted(L.dominatorsLT(g)), want, `LT seed ${seed}`);
  }
});

test('Lengauer Tarjan handles a 20000 block chain without recursion', () => {
  const n = 20000;
  const blocks = [];
  for (let i = 0; i < n; i++) {
    const t = i === n - 1 ? { op: 'ret', dest: null, args: [0] }
      : { op: 'br', dest: null, args: ['x'], labels: [`b${i + 1}`, `b${Math.max(0, i - 3)}`] };
    if (i === 0 && t.labels) t.labels[1] = 'b1x';
    blocks.push({ label: `b${i}`, insts: [t] });
  }
  blocks.push({ label: 'b1x', insts: [{ op: 'jmp', dest: null, args: [], labels: ['b1'] }] });
  const g = { name: 'chain', params: ['x'], blocks };
  const a = L.dominatorsLT(g);
  const b = L.dominatorsCHK(g);
  assert.equal(a.get(`b${n - 1}`), `b${n - 2}`);
  assert.equal(sorted(a), sorted(b));
});

test('dominance frontiers match the definition on random graphs', () => {
  // DF(x) = { y : x dominates a predecessor of y, and x does not strictly dominate y }
  for (let seed = 1; seed <= 600; seed++) {
    const g = L.randomCFG(seed * 7, 2 + (seed % 25));
    const idom = L.dominatorsCHK(g);
    const df = L.dominanceFrontiers(g, idom);
    const preds = L.predecessors(g);
    for (const x of idom.keys()) {
      const want = new Set();
      for (const y of idom.keys()) {
        const strictly = x !== y && L.dominates(idom, x, y);
        if (strictly) continue;
        if (preds.get(y).some((p) => idom.has(p) && L.dominates(idom, x, p))) want.add(y);
      }
      assert.deepEqual([...df.get(x)].sort(), [...want].sort(), `seed ${seed} node ${x}`);
    }
  }
});

test('gcd example: loop header is its own frontier', () => {
  const f = L.parseFunction(require('fs').readFileSync(`${__dirname}/../examples/gcd.ir`, 'utf8'));
  const idom = L.dominatorsLT(f);
  assert.equal(idom.get('body'), 'loop');
  assert.equal(idom.get('done'), 'loop');
  const df = L.dominanceFrontiers(f, idom);
  assert.deepEqual([...df.get('body')], ['loop']);
  assert.deepEqual([...df.get('loop')], ['loop']);
});
