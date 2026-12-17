'use strict';
// Dominators, two ways, plus dominance frontiers.
//
// * Cooper, Harvey and Kennedy, "A Simple, Fast Dominance Algorithm" (2001):
//   iterative dataflow over reverse postorder with the two finger intersect.
// * Lengauer and Tarjan (1979), the "simple" variant with path compression:
//   semidominators computed over a DFS spanning tree, then idoms fixed up.
//
// Both return Map label -> immediate dominator label (entry -> null) over the
// blocks reachable from the entry. The test suite checks them against each
// other and against a brute force definition on random graphs.

const { successors, predecessors, reversePostorder, blockMap } = require('./cfg');

function dominatorsCHK(fn) {
  const rpo = reversePostorder(fn);
  const index = new Map(rpo.map((l, i) => [l, i]));
  const preds = predecessors(fn);
  const idom = new Array(rpo.length).fill(-1);
  idom[0] = 0;
  const intersect = (a, b) => {
    while (a !== b) {
      while (a > b) a = idom[a];
      while (b > a) b = idom[b];
    }
    return a;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < rpo.length; i++) {
      let nd = -1;
      for (const p of preds.get(rpo[i])) {
        const pi = index.get(p);
        if (pi === undefined || idom[pi] === -1) continue; // unreachable or not yet processed
        nd = nd === -1 ? pi : intersect(pi, nd);
      }
      if (nd !== idom[i]) { idom[i] = nd; changed = true; }
    }
  }
  const out = new Map();
  rpo.forEach((l, i) => out.set(l, i === 0 ? null : rpo[idom[i]]));
  return out;
}

function dominatorsLT(fn) {
  const map = blockMap(fn);
  const preds = predecessors(fn);
  const entry = fn.blocks[0].label;
  // Iterative DFS numbering (preorder), recording DFS tree parents.
  const dfnum = new Map();
  const vertex = [];
  const parent = [];
  const stack = [[entry, -1]];
  while (stack.length) {
    const [l, par] = stack.pop();
    if (dfnum.has(l)) continue;
    dfnum.set(l, vertex.length);
    parent.push(par);
    vertex.push(l);
    const succ = successors(map.get(l));
    for (let i = succ.length - 1; i >= 0; i--) if (!dfnum.has(succ[i])) stack.push([succ[i], dfnum.get(l)]);
  }
  const n = vertex.length;
  const semi = Array.from({ length: n }, (_, i) => i);
  const ancestor = new Array(n).fill(-1);
  const best = Array.from({ length: n }, (_, i) => i);
  const idom = new Array(n).fill(-1);
  const samedom = new Array(n).fill(-1);
  const bucket = Array.from({ length: n }, () => []);

  // Path compression, iterative to stay safe on very deep graphs.
  const evalv = (v) => {
    if (ancestor[v] === -1) return v;
    const path = [];
    let u = v;
    while (ancestor[ancestor[u]] !== -1) { path.push(u); u = ancestor[u]; }
    for (let i = path.length - 1; i >= 0; i--) {
      const w = path[i];
      const a = ancestor[w];
      if (semi[best[a]] < semi[best[w]]) best[w] = best[a];
      ancestor[w] = ancestor[a];
    }
    return best[v];
  };

  for (let i = n - 1; i >= 1; i--) {
    const w = i;
    const p = parent[w];
    for (const vl of preds.get(vertex[w])) {
      const v = dfnum.get(vl);
      if (v === undefined) continue; // unreachable predecessor
      const u = evalv(v);
      if (semi[u] < semi[w]) semi[w] = semi[u];
    }
    bucket[semi[w]].push(w);
    ancestor[w] = p; // link
    for (const v of bucket[p]) {
      const u = evalv(v);
      if (semi[u] < semi[v]) samedom[v] = u;
      else idom[v] = p;
    }
    bucket[p] = [];
  }
  for (let i = 1; i < n; i++) if (samedom[i] !== -1) idom[i] = idom[samedom[i]];
  const out = new Map();
  vertex.forEach((l, i) => out.set(l, i === 0 ? null : vertex[idom[i]]));
  return out;
}

function domTreeChildren(idom) {
  const kids = new Map([...idom.keys()].map((l) => [l, []]));
  for (const [l, d] of idom) if (d !== null) kids.get(d).push(l);
  return kids;
}

// Does a dominate b? (reflexive)
function dominates(idom, a, b) {
  for (let x = b; x !== null && x !== undefined; x = idom.get(x)) if (x === a) return true;
  return false;
}

// Dominance frontiers using the CHK "runner" formulation.
function dominanceFrontiers(fn, idom) {
  const preds = predecessors(fn);
  const df = new Map([...idom.keys()].map((l) => [l, new Set()]));
  const entry = fn.blocks[0].label;
  for (const b of idom.keys()) {
    const ps = preds.get(b).filter((p) => idom.has(p));
    // The entry has an implicit extra predecessor (function entry itself), so
    // a single back edge into it already makes it a join point.
    if (ps.length < 2 && !(b === entry && ps.length > 0)) continue;
    for (const p of ps) {
      let r = p;
      while (r !== idom.get(b) && r !== null) {
        df.get(r).add(b);
        r = idom.get(r);
      }
    }
  }
  return df;
}

// Iterated dominance frontier of a set of blocks.
function iteratedFrontier(df, blocks) {
  const result = new Set();
  const work = [...blocks];
  const seen = new Set(blocks);
  while (work.length) {
    const x = work.pop();
    for (const y of df.get(x) || []) {
      if (result.has(y)) continue;
      result.add(y);
      if (!seen.has(y)) { seen.add(y); work.push(y); }
    }
  }
  return result;
}

module.exports = {
  dominatorsCHK, dominatorsLT, domTreeChildren, dominates, dominanceFrontiers, iteratedFrontier,
};
