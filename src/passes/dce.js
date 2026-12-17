'use strict';
// Dead code elimination on SSA by mark and sweep.
//
// Instructions with observable effects (print, call, ret, br, jmp) are live
// roots. Liveness flows backwards from a use to the single SSA definition of
// each operand, so one worklist pass marks everything that matters and the
// rest, including dead phi cycles that a "delete if unused" loop would never
// remove, is swept.

const { isVar, operands, hasSideEffects } = require('../ir');

function dce(fn) {
  const def = new Map();
  for (const b of fn.blocks) for (const inst of b.insts) if (inst.dest) def.set(inst.dest, inst);
  const live = new Set();
  const work = [];
  const mark = (inst) => {
    if (live.has(inst)) return;
    live.add(inst);
    work.push(inst);
  };
  for (const b of fn.blocks) for (const inst of b.insts) if (hasSideEffects(inst)) mark(inst);
  while (work.length) {
    const inst = work.pop();
    for (const x of operands(inst)) if (isVar(x) && def.has(x)) mark(def.get(x));
  }
  let changed = false;
  for (const b of fn.blocks) {
    const before = b.insts.length;
    b.insts = b.insts.filter((i) => live.has(i));
    if (b.insts.length !== before) changed = true;
  }
  return changed;
}

module.exports = { dce };
