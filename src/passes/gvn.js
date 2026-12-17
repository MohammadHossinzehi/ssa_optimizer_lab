'use strict';
// Dominator based global value numbering with algebraic simplification.
//
// The dominator tree is walked in preorder with a scoped hash table, in the
// style of Briggs, Cooper and Simpson's DVNT. An expression already computed
// by a dominating instruction is redundant: its result is renamed to the
// earlier one and the instruction is deleted. Commutative operands are put in
// a canonical order first so `add a b` and `add b a` share a number. Phis in
// the same block with identical inputs are merged too.
//
// Before hashing, each instruction is run through a small peephole
// simplifier (x + 0, x * 1, x - x, x ^ x, x & x, comparisons of a value with
// itself, constant folding...). Every rule is exact under int32 semantics.

const { isVar, isConst, mapOperands, COMMUTATIVE, BINARY, UNARY, evalOp } = require('../ir');
const { dominatorsCHK, domTreeChildren } = require('../dominators');
const { blockMap } = require('../cfg');

// Returns an operand equal to the instruction's value, or undefined.
function simplify(inst) {
  const [a, b] = inst.args;
  if (UNARY.has(inst.op)) {
    if (isConst(a)) return evalOp(inst.op, a);
    if (inst.op === 'copy') return a;
    return undefined;
  }
  if (isConst(a) && isConst(b)) return evalOp(inst.op, a, b);
  const same = a === b;
  switch (inst.op) {
    case 'add': if (b === 0) return a; if (a === 0) return b; break;
    case 'sub': if (b === 0) return a; if (same) return 0; break;
    case 'mul':
      if (b === 1) return a; if (a === 1) return b;
      if (a === 0 || b === 0) return 0; break;
    case 'div': if (b === 1) return a; if (b === 0) return 0; break;
    case 'mod': if (b === 1 || b === -1 || b === 0) return 0; break;
    case 'and':
      if (same) return a; if (a === 0 || b === 0) return 0;
      if (b === -1) return a; if (a === -1) return b; break;
    case 'or':
      if (same) return a; if (b === 0) return a; if (a === 0) return b;
      if (a === -1 || b === -1) return -1; break;
    case 'xor': if (same) return 0; if (b === 0) return a; if (a === 0) return b; break;
    case 'shl': case 'shr': if (b === 0) return a; break;
    case 'eq': case 'le': case 'ge': if (same) return 1; break;
    case 'ne': case 'lt': case 'gt': if (same) return 0; break;
    default: break;
  }
  return undefined;
}

function keyOf(inst, label) {
  if (inst.op === 'phi') {
    const inc = inst.incoming.map((p) => `${p.label}=${typeof p.value}:${p.value}`).sort();
    return `phi@${label}|${inc.join('|')}`;
  }
  let args = inst.args.map((x) => `${typeof x}:${x}`);
  if (COMMUTATIVE.has(inst.op)) args = args.slice().sort();
  return `${inst.op}|${args.join('|')}`;
}

function gvn(fn) {
  const idom = dominatorsCHK(fn);
  const kids = domTreeChildren(idom);
  const map = blockMap(fn);
  const sub = new Map();
  const resolve = (x) => {
    while (isVar(x) && sub.has(x)) x = sub.get(x);
    return x;
  };
  const table = new Map(); // key -> stack of names (scoping by push and pop)
  let changed = false;
  const work = [{ label: fn.blocks[0].label, added: null }];
  while (work.length) {
    const frame = work.pop();
    if (frame.added) {
      for (const k of frame.added) {
        const s = table.get(k);
        s.pop();
        if (!s.length) table.delete(k);
      }
      continue;
    }
    const added = [];
    const b = map.get(frame.label);
    const kept = [];
    for (const inst of b.insts) {
      if (inst.op === 'phi') {
        for (const p of inst.incoming) p.value = resolve(p.value);
      } else {
        inst.args = inst.args.map(resolve);
      }
      const pure = BINARY.has(inst.op) || UNARY.has(inst.op);
      if (pure) {
        const s = simplify(inst);
        if (s !== undefined) { sub.set(inst.dest, s); changed = true; continue; }
      }
      if (pure || inst.op === 'phi') {
        const k = keyOf(inst, b.label);
        const hit = table.get(k);
        if (hit) { sub.set(inst.dest, hit[hit.length - 1]); changed = true; continue; }
        table.set(k, [inst.dest]);
        added.push(k);
      }
      kept.push(inst);
    }
    b.insts = kept;
    work.push({ label: frame.label, added });
    const children = kids.get(frame.label);
    for (let i = children.length - 1; i >= 0; i--) work.push({ label: children[i], added: null });
  }
  // Uses that the walk reached before the definitions were removed (phi
  // inputs along back edges, mostly) are patched up here.
  if (sub.size) mapOperands(fn, resolve);
  return changed;
}

module.exports = { gvn, simplify };
