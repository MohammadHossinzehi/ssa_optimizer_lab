'use strict';
// Control flow graph utilities: edges, orderings, unreachable code removal,
// critical edge splitting and entry normalisation.

const { nameSupply } = require('./ir');

function terminator(block) {
  return block.insts[block.insts.length - 1];
}

function successors(block) {
  const t = terminator(block);
  return t.labels ? t.labels.slice() : [];
}

function blockMap(fn) {
  return new Map(fn.blocks.map((b) => [b.label, b]));
}

// Map label -> array of predecessor labels, in block order. Blocks are
// normalised so that a terminator never names the same target twice, so
// there are no duplicate edges.
function predecessors(fn) {
  const preds = new Map(fn.blocks.map((b) => [b.label, []]));
  for (const b of fn.blocks) for (const s of successors(b)) preds.get(s).push(b.label);
  return preds;
}

// Iterative DFS, returns labels in reverse postorder from the entry.
function reversePostorder(fn) {
  const map = blockMap(fn);
  const seen = new Set();
  const post = [];
  const entry = fn.blocks[0].label;
  const stack = [[entry, 0]];
  seen.add(entry);
  while (stack.length) {
    const top = stack[stack.length - 1];
    const succ = successors(map.get(top[0]));
    if (top[1] < succ.length) {
      const s = succ[top[1]++];
      if (!seen.has(s)) { seen.add(s); stack.push([s, 0]); }
    } else {
      post.push(top[0]);
      stack.pop();
    }
  }
  return post.reverse();
}

// Drop blocks not reachable from the entry, and phi inputs that came from them.
function removeUnreachable(fn) {
  const live = new Set(reversePostorder(fn));
  const before = fn.blocks.length;
  fn.blocks = fn.blocks.filter((b) => live.has(b.label));
  for (const b of fn.blocks) {
    for (const inst of b.insts) {
      if (inst.op === 'phi') inst.incoming = inst.incoming.filter((p) => live.has(p.label));
    }
  }
  return before !== fn.blocks.length;
}

// Make sure the entry block has no predecessors, so phis never need an input
// from "outside" the function.
function ensureEntryHasNoPreds(fn) {
  const preds = predecessors(fn);
  if (preds.get(fn.blocks[0].label).length === 0) return false;
  const fresh = nameSupply(fn);
  const label = fresh('entry');
  fn.blocks.unshift({ label, insts: [{ op: 'jmp', dest: null, args: [], labels: [fn.blocks[0].label] }] });
  return true;
}

// Retarget the edge from block p to label oldS so it goes to newS instead.
function retarget(p, oldS, newS) {
  const t = terminator(p);
  t.labels = t.labels.map((l) => (l === oldS ? newS : l));
}

// An edge p -> s is critical when p has several successors and s has several
// predecessors. Nothing can be placed "on" such an edge without a new block.
function splitCriticalEdges(fn) {
  const preds = predecessors(fn);
  const fresh = nameSupply(fn);
  const added = [];
  for (const p of fn.blocks.slice()) {
    const succ = successors(p);
    if (succ.length < 2) continue;
    for (const s of succ) {
      if (preds.get(s).length < 2) continue;
      const label = fresh(`${p.label}_${s}`);
      const nb = { label, insts: [{ op: 'jmp', dest: null, args: [], labels: [s] }] };
      retarget(p, s, label);
      const sb = fn.blocks.find((b) => b.label === s);
      for (const inst of sb.insts) {
        if (inst.op !== 'phi') break;
        for (const inc of inst.incoming) if (inc.label === p.label) inc.label = label;
      }
      fn.blocks.splice(fn.blocks.indexOf(p) + 1, 0, nb);
      added.push(label);
    }
  }
  return added;
}

module.exports = {
  terminator, successors, blockMap, predecessors, reversePostorder,
  removeUnreachable, ensureEntryHasNoPreds, splitCriticalEdges, retarget,
};
