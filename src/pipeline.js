'use strict';
// Pass manager: SSA in, a list of passes, SSA out, optionally back out of SSA.

const { cloneFunction } = require('./ir');
const { toSSA, assertSSA } = require('./ssa');
const { fromSSA } = require('./destruct');
const { sccp } = require('./passes/sccp');
const { copyprop } = require('./passes/copyprop');
const { gvn } = require('./passes/gvn');
const { dce } = require('./passes/dce');
const { simplifycfg } = require('./passes/simplifycfg');

const PASSES = { sccp, copyprop, gvn, dce, simplifycfg };
const DEFAULT_PIPELINE = ['sccp', 'simplifycfg', 'copyprop', 'gvn', 'copyprop', 'dce'];

// Run passes over an SSA function. With `fixpoint`, repeat the whole list
// until nothing changes (bounded, since every pass only ever shrinks the
// program or leaves it alone).
function optimizeSSA(fn, passes = DEFAULT_PIPELINE, opts = {}) {
  const log = [];
  const rounds = opts.fixpoint === false ? 1 : 10;
  for (let r = 0; r < rounds; r++) {
    let any = false;
    for (const name of passes) {
      const pass = PASSES[name];
      if (!pass) throw new Error(`unknown pass '${name}' (have: ${Object.keys(PASSES).join(', ')})`);
      const changed = pass(fn);
      if (opts.verify !== false) assertSSA(fn);
      log.push({ round: r, pass: name, changed });
      any = any || changed;
    }
    if (!any) break;
  }
  return log;
}

function isSSAInput(fn) {
  return fn.blocks.some((b) => b.insts.some((i) => i.op === 'phi'));
}

// Accepts ordinary IR (converted with toSSA) or IR that is already in SSA
// form (anything containing a phi, which is then verified and used as is).
function compileFunction(fn, opts = {}) {
  const ssa = isSSAInput(fn) ? cloneFunction(fn) : toSSA(fn, opts);
  if (opts.verify !== false) assertSSA(ssa);
  const log = optimizeSSA(ssa, opts.passes || DEFAULT_PIPELINE, opts);
  const optimizedSSA = cloneFunction(ssa);
  const out = fromSSA(ssa);
  return { ssa: optimizedSSA, out, log };
}

function compileModule(mod, opts = {}) {
  const results = mod.functions.map((f) => compileFunction(f, opts));
  return {
    ssa: { functions: results.map((r) => r.ssa) },
    out: { functions: results.map((r) => r.out) },
    logs: results.map((r) => r.log),
  };
}

module.exports = { PASSES, DEFAULT_PIPELINE, optimizeSSA, compileFunction, compileModule };
