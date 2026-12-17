'use strict';
// Backward liveness over variables. Works on ordinary IR and on SSA IR: a phi
// defines its result at the top of its block, and each phi input is a use at
// the end of the matching predecessor rather than in the phi's own block.

const { isVar, operands } = require('./ir');
const { successors, reversePostorder, blockMap } = require('./cfg');

function liveness(fn) {
  const map = blockMap(fn);
  const order = reversePostorder(fn).reverse();
  const use = new Map();
  const def = new Map();
  const phiUses = new Map(); // label -> vars used by successor phis along edges out of label
  for (const b of fn.blocks) {
    const u = new Set();
    const d = new Set();
    for (const inst of b.insts) {
      if (inst.op === 'phi') { d.add(inst.dest); continue; }
      for (const x of operands(inst)) if (isVar(x) && !d.has(x)) u.add(x);
      if (inst.dest) d.add(inst.dest);
    }
    use.set(b.label, u);
    def.set(b.label, d);
    phiUses.set(b.label, new Set());
  }
  for (const b of fn.blocks) {
    for (const inst of b.insts) {
      if (inst.op !== 'phi') break;
      for (const p of inst.incoming) if (isVar(p.value) && phiUses.has(p.label)) phiUses.get(p.label).add(p.value);
    }
  }
  const liveIn = new Map(fn.blocks.map((b) => [b.label, new Set()]));
  const liveOut = new Map(fn.blocks.map((b) => [b.label, new Set()]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const l of order) {
      const out = new Set(phiUses.get(l));
      for (const s of successors(map.get(l))) {
        const sb = map.get(s);
        const phiDefs = new Set(sb.insts.filter((i) => i.op === 'phi').map((i) => i.dest));
        for (const x of liveIn.get(s)) if (!phiDefs.has(x)) out.add(x);
      }
      const inn = new Set(use.get(l));
      for (const x of out) if (!def.get(l).has(x)) inn.add(x);
      // Phi results are defined at the top of the block, so they are not live in,
      // but keep them out of the set either way.
      if (inn.size !== liveIn.get(l).size || out.size !== liveOut.get(l).size) changed = true;
      liveIn.set(l, inn);
      liveOut.set(l, out);
    }
  }
  return { liveIn, liveOut };
}

module.exports = { liveness };
