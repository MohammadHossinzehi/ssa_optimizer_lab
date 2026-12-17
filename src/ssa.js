'use strict';
// SSA construction (Cytron, Ferrante, Rosen, Wegman and Zadeck 1991) and an
// SSA verifier.
//
// Phis are placed on the iterated dominance frontier of each variable's
// definition sites. In "pruned" mode (the default) a phi is only placed where
// the variable is live on entry, which removes the dead phis minimal SSA
// would create. Renaming walks the dominator tree with one stack per
// variable; the walk is iterative so deep dominator trees cannot overflow the
// JS call stack.

const { cloneFunction, isVar, nameSupply } = require('./ir');
const { predecessors, successors, removeUnreachable, ensureEntryHasNoPreds, blockMap } = require('./cfg');
const { dominatorsCHK, domTreeChildren, dominanceFrontiers, iteratedFrontier, dominates } = require('./dominators');
const { liveness } = require('./liveness');

function toSSA(input, opts = {}) {
  const pruned = opts.pruned !== false;
  const fn = cloneFunction(input);
  for (const b of fn.blocks) {
    if (b.insts.some((i) => i.op === 'phi')) throw new Error(`toSSA: '${fn.name}' already contains phis`);
  }
  ensureEntryHasNoPreds(fn);
  removeUnreachable(fn);
  const map = blockMap(fn);
  const preds = predecessors(fn);
  const idom = dominatorsCHK(fn);
  const df = dominanceFrontiers(fn, idom);
  const { liveIn } = liveness(fn);
  const entry = fn.blocks[0].label;

  // Definition sites per variable. Parameters are defined in the entry block.
  const defsites = new Map();
  const addDef = (v, l) => {
    if (!defsites.has(v)) defsites.set(v, new Set());
    defsites.get(v).add(l);
  };
  for (const p of fn.params) addDef(p, entry);
  for (const b of fn.blocks) for (const inst of b.insts) if (inst.dest) addDef(inst.dest, b.label);

  // Phi placement.
  let phiCount = 0;
  for (const [v, sites] of defsites) {
    for (const y of iteratedFrontier(df, sites)) {
      if (pruned && !liveIn.get(y).has(v)) continue;
      map.get(y).insts.unshift({
        op: 'phi', dest: v, args: [], origVar: v,
        incoming: preds.get(y).map((p) => ({ label: p, value: v })),
      });
      phiCount++;
    }
  }

  // Renaming.
  // Versions are named v.0, v.1, ... skipping anything already used in the
  // function, so they never collide with user written names.
  const fresh = nameSupply(fn);
  const stacks = new Map();
  const top = (v) => {
    const s = stacks.get(v);
    return s && s.length ? s[s.length - 1] : 0; // never assigned on this path: reads 0
  };
  const push = (v) => {
    const n = fresh(v);
    if (!stacks.has(v)) stacks.set(v, []);
    stacks.get(v).push(n);
    return n;
  };
  fn.params = fn.params.map((p) => push(p));
  const kids = domTreeChildren(idom);
  const work = [{ label: entry, pushed: null }];
  while (work.length) {
    const frame = work.pop();
    if (frame.pushed) {
      for (const v of frame.pushed) stacks.get(v).pop();
      continue;
    }
    const pushed = [];
    const b = map.get(frame.label);
    for (const inst of b.insts) {
      if (inst.op !== 'phi') inst.args = inst.args.map((a) => (isVar(a) ? top(a) : a));
      if (inst.dest) {
        const orig = inst.dest;
        inst.dest = push(orig);
        pushed.push(orig);
      }
    }
    for (const s of successors(b)) {
      for (const inst of map.get(s).insts) {
        if (inst.op !== 'phi') break;
        const inc = inst.incoming.find((p) => p.label === b.label);
        inc.value = top(inst.origVar);
      }
    }
    work.push({ label: frame.label, pushed });
    const children = kids.get(frame.label);
    for (let i = children.length - 1; i >= 0; i--) work.push({ label: children[i], pushed: null });
  }
  for (const b of fn.blocks) for (const inst of b.insts) delete inst.origVar;
  fn.ssaStats = { phis: phiCount };
  return fn;
}

// Returns a list of human readable problems; empty means the function is in
// strict SSA form.
function verifySSA(fn) {
  const errors = [];
  const preds = predecessors(fn);
  const idom = dominatorsCHK(fn);
  const defBlock = new Map();
  const defIndex = new Map();
  const entry = fn.blocks[0].label;
  for (const p of fn.params) { defBlock.set(p, entry); defIndex.set(p, -1); }
  for (const b of fn.blocks) {
    if (!idom.has(b.label)) errors.push(`block '${b.label}' is unreachable`);
    let seenNonPhi = false;
    b.insts.forEach((inst, i) => {
      if (inst.op === 'phi' && seenNonPhi) errors.push(`phi ${inst.dest} below a non phi in '${b.label}'`);
      if (inst.op !== 'phi') seenNonPhi = true;
      if (!inst.dest) return;
      if (defBlock.has(inst.dest)) errors.push(`'${inst.dest}' is defined more than once`);
      defBlock.set(inst.dest, b.label);
      defIndex.set(inst.dest, i);
    });
  }
  const defDominates = (v, label, index) => {
    const db = defBlock.get(v);
    if (db === undefined) return false;
    if (db === label) return defIndex.get(v) < index;
    return dominates(idom, db, label);
  };
  for (const b of fn.blocks) {
    if (!idom.has(b.label)) continue;
    b.insts.forEach((inst, i) => {
      if (inst.op === 'phi') {
        const labels = inst.incoming.map((p) => p.label).sort();
        const want = preds.get(b.label).slice().sort();
        if (labels.join() !== want.join()) {
          errors.push(`phi ${inst.dest} in '${b.label}' has inputs [${labels}] but preds are [${want}]`);
        }
        for (const p of inst.incoming) {
          if (isVar(p.value) && !defDominates(p.value, p.label, Infinity)) {
            errors.push(`phi ${inst.dest}: '${p.value}' does not reach the end of '${p.label}'`);
          }
        }
        return;
      }
      for (const a of inst.args) {
        if (isVar(a) && !defDominates(a, b.label, i)) {
          errors.push(`use of '${a}' in '${b.label}' is not dominated by its definition`);
        }
      }
    });
  }
  return errors;
}

function assertSSA(fn) {
  const errors = verifySSA(fn);
  if (errors.length) throw new Error(`invalid SSA in '${fn.name}':\n  ${errors.join('\n  ')}`);
  return fn;
}

module.exports = { toSSA, verifySSA, assertSSA };
