'use strict';
// CFG cleanup that keeps SSA intact.
//
// 1. Remove blocks unreachable from the entry (and their phi inputs).
// 2. Merge a block into its predecessor when that predecessor ends in an
//    unconditional jump to it and it has no other predecessor. Its phis then
//    have exactly one input and become plain copies; phis in its successors
//    are renamed to the merged block.
//
// Copy propagation afterwards removes the copies the merge introduces.

const { predecessors, successors, removeUnreachable, blockMap, terminator } = require('../cfg');

function simplifycfg(fn) {
  let changed = removeUnreachable(fn);
  // Forward empty blocks: a block holding only `jmp T`, where T has no phis,
  // can be bypassed by pointing its predecessors straight at T. A branch whose
  // two targets then coincide becomes a jump.
  for (;;) {
    const map = blockMap(fn);
    const preds = predecessors(fn);
    const empty = fn.blocks.find((b, i) => i > 0 && b.insts.length === 1 && b.insts[0].op === 'jmp'
      && b.insts[0].labels[0] !== b.label && map.get(b.insts[0].labels[0]).insts[0].op !== 'phi'
      && preds.get(b.label).length > 0);
    if (!empty) break;
    const target = empty.insts[0].labels[0];
    for (const p of preds.get(empty.label)) {
      const pb = map.get(p);
      const t = terminator(pb);
      t.labels = t.labels.map((l) => (l === empty.label ? target : l));
      if (t.op === 'br' && t.labels[0] === t.labels[1]) {
        pb.insts[pb.insts.length - 1] = { op: 'jmp', dest: null, args: [], labels: [target] };
      }
    }
    removeUnreachable(fn);
    changed = true;
  }
  let progress = true;
  while (progress) {
    progress = false;
    const preds = predecessors(fn);
    const map = blockMap(fn);
    for (const b of fn.blocks) {
      const t = terminator(b);
      if (t.op !== 'jmp') continue;
      const s = t.labels[0];
      if (s === fn.blocks[0].label || s === b.label || preds.get(s).length !== 1) continue;
      const sb = map.get(s);
      const body = sb.insts.map((inst) => (inst.op === 'phi'
        ? { op: 'copy', dest: inst.dest, args: [inst.incoming[0].value] }
        : inst));
      b.insts = b.insts.slice(0, -1).concat(body);
      for (const succ of successors(sb)) {
        for (const inst of map.get(succ).insts) {
          if (inst.op !== 'phi') break;
          for (const p of inst.incoming) if (p.label === s) p.label = b.label;
        }
      }
      fn.blocks = fn.blocks.filter((x) => x !== sb);
      progress = true;
      changed = true;
      break; // edges changed; recompute predecessor info
    }
  }
  return changed;
}

module.exports = { simplifycfg };
