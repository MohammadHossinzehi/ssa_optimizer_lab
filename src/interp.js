'use strict';
// Reference interpreter. It runs both ordinary IR and SSA IR (phis are
// evaluated as a parallel assignment on entry to a block, reading the values
// that held at the end of the predecessor). It is the oracle every
// optimisation is tested against.

const { evalOp } = require('./ir');

class StepLimitError extends Error {}

function run(mod, fnName, args = [], opts = {}) {
  const maxSteps = opts.maxSteps ?? 1e6;
  const maxDepth = opts.maxDepth ?? 200;
  const fns = new Map(mod.functions.map((f) => [f.name, f]));
  const output = [];
  let steps = 0;

  function call(name, argv, depth) {
    const fn = fns.get(name);
    if (!fn) throw new Error(`call to unknown function '${name}'`);
    if (depth > maxDepth) throw new StepLimitError('call depth limit exceeded');
    const blocks = new Map(fn.blocks.map((b) => [b.label, b]));
    const env = new Map();
    fn.params.forEach((p, i) => env.set(p, (argv[i] ?? 0) | 0));
    const val = (x) => (typeof x === 'number' ? x : (env.get(x) ?? 0));
    let prev = null;
    let block = fn.blocks[0];
    for (;;) {
      let i = 0;
      // Phis: read everything first, then write, so phis in one block see
      // each other's old values (this is what makes swaps work).
      const phiVals = [];
      while (i < block.insts.length && block.insts[i].op === 'phi') {
        const inst = block.insts[i];
        const inc = inst.incoming.find((p) => p.label === prev);
        if (!inc) throw new Error(`phi ${inst.dest} in '${block.label}' has no entry for '${prev}'`);
        phiVals.push([inst.dest, val(inc.value)]);
        i++;
      }
      for (const [d, v] of phiVals) env.set(d, v);
      for (; i < block.insts.length; i++) {
        if (++steps > maxSteps) throw new StepLimitError('step limit exceeded');
        const inst = block.insts[i];
        const a = inst.args;
        switch (inst.op) {
          case 'phi': throw new Error(`phi after non phi in '${block.label}'`);
          case 'print': output.push(val(a[0])); break;
          case 'call': env.set(inst.dest, call(inst.callee, a.map(val), depth + 1)); break;
          case 'ret': return val(a[0]);
          case 'jmp': prev = block.label; block = blocks.get(inst.labels[0]); break;
          case 'br':
            prev = block.label;
            block = blocks.get(val(a[0]) !== 0 ? inst.labels[0] : inst.labels[1]);
            break;
          default:
            env.set(inst.dest, a.length === 2 ? evalOp(inst.op, val(a[0]), val(a[1])) : evalOp(inst.op, val(a[0])));
        }
        if (inst.op === 'jmp' || inst.op === 'br') break;
      }
    }
  }

  const result = call(fnName, args, 0);
  return { result, output, steps };
}

// Convenience: run and fold the result into one comparable string, turning a
// step limit into a distinguished outcome instead of an exception.
function observe(mod, fnName, args, opts) {
  try {
    const r = run(mod, fnName, args, opts);
    return `ret=${r.result} out=[${r.output.join(',')}]`;
  } catch (e) {
    if (e instanceof StepLimitError) return 'timeout';
    throw e;
  }
}

module.exports = { run, observe, StepLimitError };
