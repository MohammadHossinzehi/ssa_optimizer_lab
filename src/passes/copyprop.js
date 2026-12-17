'use strict';
// Copy propagation and trivial phi removal on SSA.
//
// In SSA a copy x = y can simply be deleted with every use of x renamed to y:
// y's definition dominates x's, which dominates every use of x. A phi is
// trivial when all of its inputs, ignoring references to itself, are the same
// value v (Braun et al. 2013); it is replaced by v. A phi whose inputs are
// only itself carries a value that was never assigned, which reads as 0.

const { isVar, mapOperands } = require('../ir');

function resolveChain(sub, x) {
  const seen = new Set();
  while (isVar(x) && sub.has(x)) {
    if (seen.has(x)) throw new Error(`copyprop: substitution cycle through '${x}'`);
    seen.add(x);
    x = sub.get(x);
  }
  return x;
}

function copyprop(fn) {
  let changedAny = false;
  for (;;) {
    const sub = new Map();
    for (const b of fn.blocks) {
      for (const inst of b.insts) {
        if (inst.op === 'copy') {
          const x = resolveChain(sub, inst.args[0]);
          sub.set(inst.dest, x === inst.dest ? 0 : x);
        } else if (inst.op === 'phi') {
          let v;
          let trivial = true;
          for (const p of inst.incoming) {
            const x = resolveChain(sub, p.value);
            if (x === inst.dest) continue;
            if (v === undefined) v = x;
            else if (v !== x) { trivial = false; break; }
          }
          if (trivial) sub.set(inst.dest, v === undefined ? 0 : v);
        }
      }
    }
    if (sub.size === 0) return changedAny;
    changedAny = true;
    for (const b of fn.blocks) b.insts = b.insts.filter((i) => !(i.dest && sub.has(i.dest)));
    mapOperands(fn, (x) => resolveChain(sub, x));
  }
}

module.exports = { copyprop };
