'use strict';
// Seeded random generators used by the tests and the fuzz CLI command.
//
// randomProgram builds a structured program (assignments, prints, if/else,
// bounded while loops, early returns) and lowers it to unstructured IR.
// Loops count a dedicated variable that the body never writes, so every
// generated program terminates. randomCFG builds arbitrary (often
// irreducible) graphs for the dominator tests.

function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
  };
}

const OPS = ['add', 'sub', 'mul', 'div', 'mod', 'and', 'or', 'xor', 'shl', 'shr',
  'lt', 'le', 'gt', 'ge', 'eq', 'ne'];

function randomProgram(seed, opts = {}) {
  const r = rng(seed);
  const vars = ['a', 'b', 'c', 'd', 'e'];
  const params = ['p', 'q'];
  const readable = vars.concat(params);
  const maxDepth = opts.maxDepth ?? 3;
  const blocks = [];
  let counter = 0;
  let loopId = 0;
  let cur = { label: 'entry', insts: [] };
  blocks.push(cur);
  const newLabel = (base) => `${base}${counter++}`;
  const start = (label) => { cur = { label, insts: [] }; blocks.push(cur); };
  const emit = (inst) => cur.insts.push(inst);
  const operand = () => (r.chance(0.3) ? r.int(-4, 9) : r.pick(readable));
  const jmp = (l) => emit({ op: 'jmp', dest: null, args: [], labels: [l] });

  const stmts = (depth, n) => { for (let i = 0; i < n; i++) stmt(depth); };
  const stmt = (depth) => {
    const roll = r.next();
    if (roll < 0.45 || depth >= maxDepth) {
      const dest = r.pick(vars);
      if (r.chance(0.15)) emit({ op: 'copy', dest, args: [operand()] });
      else if (r.chance(0.1)) emit({ op: r.pick(['neg', 'not']), dest, args: [operand()] });
      else emit({ op: r.pick(OPS), dest, args: [operand(), operand()] });
    } else if (roll < 0.6) {
      emit({ op: 'print', dest: null, args: [operand()] });
    } else if (roll < 0.8) {
      const t = newLabel('then');
      const e = newLabel('else');
      const j = newLabel('join');
      const c = r.pick(vars);
      emit({ op: r.pick(['lt', 'eq', 'ne', 'gt']), dest: c, args: [operand(), operand()] });
      emit({ op: 'br', dest: null, args: [c], labels: [t, e] });
      start(t);
      stmts(depth + 1, r.int(0, 3));
      if (r.chance(0.1)) emit({ op: 'ret', dest: null, args: [operand()] });
      else jmp(j);
      start(e);
      stmts(depth + 1, r.int(0, 3));
      jmp(j);
      start(j);
    } else {
      const i = `i${loopId++}`;
      const h = newLabel('head');
      const body = newLabel('body');
      const exit = newLabel('exit');
      emit({ op: 'copy', dest: i, args: [0] });
      jmp(h);
      start(h);
      const c = `c${i}`;
      emit({ op: 'lt', dest: c, args: [i, r.int(0, 4)] });
      emit({ op: 'br', dest: null, args: [c], labels: [body, exit] });
      start(body);
      stmts(depth + 1, r.int(1, 4));
      emit({ op: 'add', dest: i, args: [i, 1] });
      jmp(h);
      start(exit);
    }
  };
  stmts(0, r.int(3, 9));
  emit({ op: 'ret', dest: null, args: [r.pick(readable)] });
  return { name: 'f', params, blocks };
}

function randomCFG(seed, n) {
  const r = rng(seed);
  const labels = Array.from({ length: n }, (_, i) => `n${i}`);
  const blocks = labels.map((label, i) => {
    const k = i === n - 1 && r.chance(0.5) ? 0 : r.int(0, 2);
    const targets = [];
    while (targets.length < k) {
      // Bias forward so most nodes are reachable, but allow back and cross edges.
      const t = r.chance(0.7) ? r.int(Math.min(i + 1, n - 1), n - 1) : r.int(0, n - 1);
      if (!targets.includes(labels[t])) targets.push(labels[t]);
      else break;
    }
    let term;
    if (targets.length === 0) term = { op: 'ret', dest: null, args: [0] };
    else if (targets.length === 1) term = { op: 'jmp', dest: null, args: [], labels: targets };
    else term = { op: 'br', dest: null, args: ['x'], labels: targets };
    return { label, insts: [term] };
  });
  return { name: 'g', params: ['x'], blocks };
}

module.exports = { rng, randomProgram, randomCFG };
