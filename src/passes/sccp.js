'use strict';
// Sparse conditional constant propagation (Wegman and Zadeck 1991).
//
// Each SSA value sits in a three level lattice: TOP (no evidence yet), a
// constant, or BOTTOM (varies). Blocks and CFG edges start unexecutable and
// are only marked executable once some reachable branch can take them. The
// two worklists interleave: discovering a new edge can lower phis, and
// lowering a branch condition can discover new edges. Because both start
// optimistic, SCCP finds constants that iterating constant folding and dead
// branch elimination separately cannot, e.g. a value that is only ever
// assigned the same constant around a loop.

const { evalOp, isVar, operands, BINARY, UNARY } = require('../ir');
const { successors, blockMap, removeUnreachable } = require('../cfg');

const BOTTOM = Symbol('bottom');
// TOP is represented by "no entry in the map".

function meet(a, b) {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (a === BOTTOM || b === BOTTOM) return BOTTOM;
  return a === b ? a : BOTTOM;
}

function sccp(fn) {
  const map = blockMap(fn);
  const value = new Map();
  for (const p of fn.params) value.set(p, BOTTOM);
  const uses = new Map(); // name -> [{inst, block}]
  for (const b of fn.blocks) {
    for (const inst of b.insts) {
      for (const x of operands(inst)) {
        if (!isVar(x)) continue;
        if (!uses.has(x)) uses.set(x, []);
        uses.get(x).push({ inst, block: b.label });
      }
    }
  }
  const execBlocks = new Set();
  const execEdges = new Set();
  const edgeKey = (p, s) => `${p}\u0000${s}`;
  const flowWork = [];
  const ssaWork = [];
  const valueOf = (x) => (isVar(x) ? value.get(x) : x);

  const setValue = (name, v) => {
    const old = value.get(name);
    const nv = meet(old, v);
    if (nv !== old) { value.set(name, nv); ssaWork.push(name); }
  };

  const visitPhi = (inst, label) => {
    let v;
    for (const p of inst.incoming) {
      if (!execEdges.has(edgeKey(p.label, label))) continue;
      v = meet(v, valueOf(p.value));
      if (v === BOTTOM) break;
    }
    if (v !== undefined) setValue(inst.dest, v);
  };

  const evaluate = (inst) => {
    const vals = inst.args.map(valueOf);
    if (vals.every((v) => typeof v === 'number')) return evalOp(inst.op, vals[0], vals[1]);
    // A few operations have absorbing constants, so one known operand is enough.
    if (inst.op === 'mul' || inst.op === 'and') {
      if (vals[0] === 0 || vals[1] === 0) return 0;
    }
    if (inst.op === 'or' && (vals[0] === -1 || vals[1] === -1)) return -1;
    if (vals.some((v) => v === BOTTOM)) return BOTTOM;
    return undefined;
  };

  const visitInst = (inst, label) => {
    if (inst.op === 'phi') { visitPhi(inst, label); return; }
    if (BINARY.has(inst.op) || UNARY.has(inst.op)) {
      const v = evaluate(inst);
      if (v !== undefined) setValue(inst.dest, v);
      return;
    }
    if (inst.op === 'call') { setValue(inst.dest, BOTTOM); return; }
    if (inst.op === 'jmp') { flowWork.push([label, inst.labels[0]]); return; }
    if (inst.op === 'br') {
      const c = valueOf(inst.args[0]);
      if (c === undefined) return;
      if (c === BOTTOM) {
        flowWork.push([label, inst.labels[0]], [label, inst.labels[1]]);
      } else {
        flowWork.push([label, c !== 0 ? inst.labels[0] : inst.labels[1]]);
      }
    }
  };

  const entry = fn.blocks[0].label;
  execBlocks.add(entry);
  for (const inst of map.get(entry).insts) visitInst(inst, entry);

  while (flowWork.length || ssaWork.length) {
    while (flowWork.length) {
      const [p, s] = flowWork.pop();
      const k = edgeKey(p, s);
      if (execEdges.has(k)) continue;
      execEdges.add(k);
      const sb = map.get(s);
      if (!execBlocks.has(s)) {
        execBlocks.add(s);
        for (const inst of sb.insts) visitInst(inst, s);
      } else {
        for (const inst of sb.insts) {
          if (inst.op !== 'phi') break;
          visitPhi(inst, s);
        }
      }
    }
    while (ssaWork.length) {
      const name = ssaWork.pop();
      for (const { inst, block } of uses.get(name) || []) {
        if (execBlocks.has(block)) visitInst(inst, block);
      }
    }
  }

  // Rewrite.
  let changed = false;
  const subst = (x) => {
    if (!isVar(x)) return x;
    const v = value.get(x);
    if (typeof v === 'number') { changed = true; return v; }
    return x;
  };
  for (const b of fn.blocks) {
    if (!execBlocks.has(b.label)) continue;
    const kept = [];
    for (const inst of b.insts) {
      if (inst.dest && typeof value.get(inst.dest) === 'number' && inst.op !== 'call') {
        changed = true; // every use gets the literal, so the definition can go
        continue;
      }
      if (inst.op === 'phi') {
        const before = inst.incoming.length;
        inst.incoming = inst.incoming.filter((p) => execEdges.has(edgeKey(p.label, b.label)));
        if (inst.incoming.length !== before) changed = true;
        for (const p of inst.incoming) p.value = subst(p.value);
      } else {
        inst.args = inst.args.map(subst);
      }
      if (inst.op === 'br') {
        const live = inst.labels.filter((s) => execEdges.has(edgeKey(b.label, s)));
        if (live.length === 1) {
          kept.push({ op: 'jmp', dest: null, args: [], labels: [live[0]] });
          changed = true;
          continue;
        }
      }
      kept.push(inst);
    }
    b.insts = kept;
  }
  // Blocks the analysis proved dead are now unreachable from the entry.
  if (removeUnreachable(fn)) changed = true;
  // Phi inputs from blocks that survived but whose edge was removed.
  const map2 = blockMap(fn);
  for (const b of fn.blocks) {
    const succ = new Set(successors(b));
    for (const s of map2.values()) {
      for (const inst of s.insts) {
        if (inst.op !== 'phi') break;
        if (!succ.has(s.label)) inst.incoming = inst.incoming.filter((p) => p.label !== b.label);
      }
    }
  }
  return changed;
}

module.exports = { sccp };
