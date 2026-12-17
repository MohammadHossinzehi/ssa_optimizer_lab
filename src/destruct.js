'use strict';
// Out of SSA translation.
//
// Naively replacing each phi by a copy at the end of each predecessor is
// wrong after copy propagation and value numbering have run, because phi
// results and inputs then interfere. The two classic failures are:
//
// * the lost copy problem: a copy placed in a block with several successors
//   clobbers a value still needed on the other path. Fixed by splitting
//   critical edges, so every copy has a block of its own to live in.
// * the swap problem: phis in one block read each other's old values, so
//   their copies must behave as one parallel assignment. Fixed by
//   sequentialising each parallel copy, breaking cycles with a temporary.
//
// After splitting, every edge into a phi block either leaves a block with a
// single successor (copies go at its end) or enters a block with a single
// predecessor (copies go at its start); both placements are safe.

const { isVar, nameSupply } = require('./ir');
const { predecessors, successors, splitCriticalEdges, blockMap } = require('./cfg');

// Turn a parallel copy [{dst, src}] into an equivalent sequence of copies.
// `fresh()` returns an unused temporary name when a cycle must be broken.
function sequentialize(copies, fresh) {
  const out = [];
  const pending = new Map();
  const literals = [];
  for (const { dst, src } of copies) {
    if (pending.has(dst) || literals.some((l) => l.dst === dst)) {
      throw new Error(`parallel copy writes '${dst}' twice`);
    }
    if (!isVar(src)) literals.push({ dst, src });
    else if (src !== dst) pending.set(dst, src);
  }
  while (pending.size) {
    const sources = new Set(pending.values());
    let progressed = false;
    for (const [dst, src] of pending) {
      if (sources.has(dst)) continue; // someone still needs dst's old value
      out.push({ dst, src });
      pending.delete(dst);
      progressed = true;
    }
    if (progressed) continue;
    // Only cycles remain. Save one member, then redirect its readers.
    const [victim] = pending.keys();
    const tmp = fresh();
    out.push({ dst: tmp, src: victim });
    for (const [d, s] of pending) if (s === victim) pending.set(d, tmp);
  }
  // Constants read no register, so they can be written last without risk.
  return out.concat(literals);
}

// Cheap copy coalescing on the translated code. A copy `d = s` is folded into
// the instruction that defined s when s has exactly one definition and one
// use, both in this block, and d is neither read nor written in between:
// renaming that definition to write d directly is then invisible. This
// removes the `i.1 = i.2` style copy that loop counters otherwise pay for on
// every iteration.
function coalesceCopies(fn) {
  const defs = new Map();
  const uses = new Map();
  for (const b of fn.blocks) {
    for (const inst of b.insts) {
      if (inst.dest) defs.set(inst.dest, (defs.get(inst.dest) || 0) + 1);
      for (const a of inst.args) if (isVar(a)) uses.set(a, (uses.get(a) || 0) + 1);
    }
  }
  const params = new Set(fn.params);
  let removed = 0;
  for (const b of fn.blocks) {
    for (let k = 0; k < b.insts.length; k++) {
      const cp = b.insts[k];
      if (cp.op !== 'copy' || !isVar(cp.args[0])) continue;
      const src = cp.args[0];
      const dst = cp.dest;
      if (src === dst || params.has(src) || defs.get(src) !== 1 || uses.get(src) !== 1) continue;
      let j = k - 1;
      while (j >= 0 && b.insts[j].dest !== src) j--;
      if (j < 0) continue;
      // The defining instruction may itself read dst: operands are read
      // before the result is written, so that is fine.
      let clash = false;
      for (let m = j + 1; m < k && !clash; m++) {
        const mid = b.insts[m];
        if (mid.dest === dst || mid.args.includes(dst)) clash = true;
      }
      if (clash) continue;
      b.insts[j].dest = dst;
      b.insts.splice(k, 1);
      k--;
      removed++;
    }
  }
  return removed;
}

function fromSSA(fn) {
  splitCriticalEdges(fn);
  const preds = predecessors(fn);
  const map = blockMap(fn);
  const fresh = nameSupply(fn);
  for (const b of fn.blocks) {
    const phis = b.insts.filter((i) => i.op === 'phi');
    if (!phis.length) continue;
    const ps = preds.get(b.label);
    for (const p of ps) {
      const parallel = phis.map((phi) => ({ dst: phi.dest, src: phi.incoming.find((x) => x.label === p).value }));
      const seq = sequentialize(parallel, () => fresh('tmp'))
        .map(({ dst, src }) => ({ op: 'copy', dest: dst, args: [src] }));
      const pb = map.get(p);
      if (successors(pb).length === 1) {
        pb.insts.splice(pb.insts.length - 1, 0, ...seq);
      } else if (ps.length === 1) {
        b.insts.splice(phis.length, 0, ...seq);
      } else {
        throw new Error(`fromSSA: critical edge ${p} -> ${b.label} survived splitting`);
      }
    }
    b.insts = b.insts.filter((i) => i.op !== 'phi');
  }
  coalesceCopies(fn);
  return fn;
}

module.exports = { fromSSA, sequentialize, coalesceCopies };
