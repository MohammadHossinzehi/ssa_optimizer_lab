#!/usr/bin/env node
'use strict';
// Command line front end.
//
//   node bin/ssa_lab.js run   FILE [FUNC] [ARGS...]   interpret the program
//   node bin/ssa_lab.js ssa   FILE                    print pruned SSA form
//   node bin/ssa_lab.js opt   FILE [passes=a,b,c]     print optimised SSA and a pass log
//   node bin/ssa_lab.js out   FILE [passes=a,b,c]     optimise, leave SSA, print the result
//   node bin/ssa_lab.js check FILE [FUNC] [ARGS...]   run before and after optimisation, compare
//   node bin/ssa_lab.js dom   FILE                    idoms, dominator tree and frontiers
//   node bin/ssa_lab.js fuzz  [COUNT] [SEED]          differential test on random programs

const fs = require('fs');
const L = require('../src');

function usage() {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(1);
}

function splitArgs(rest) {
  const opts = {};
  const pos = [];
  for (const a of rest) {
    const m = /^(\w+)=(.*)$/.exec(a);
    if (m) opts[m[1]] = m[2];
    else pos.push(a);
  }
  return { opts, pos };
}

function load(file) {
  return L.parseModule(fs.readFileSync(file, 'utf8'));
}

function pickFunction(mod, name) {
  if (name && !/^-?\d+$/.test(name)) return { fn: name, consumed: true };
  const main = mod.functions.find((f) => f.name === 'main');
  return { fn: (main || mod.functions[0]).name, consumed: false };
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd) usage();
  const { opts, pos } = splitArgs(rest);
  const passes = opts.passes ? opts.passes.split(',').filter(Boolean) : undefined;

  if (cmd === 'fuzz') {
    const count = Number(pos[0] || 500);
    const seed0 = Number(pos[1] || 1);
    let checked = 0;
    for (let s = seed0; s < seed0 + count; s++) {
      const f = L.randomProgram(s);
      const mod = { functions: [f] };
      const r = L.compileFunction(f, { passes });
      for (const args of [[0, 0], [3, -5], [17, 4], [-100, 7]]) {
        const want = L.observe(mod, 'f', args);
        for (const [what, m] of [['ssa', { functions: [r.ssa] }], ['out', { functions: [r.out] }]]) {
          const got = L.observe(m, 'f', args);
          if (got !== want) {
            console.log(`MISMATCH seed=${s} args=${args} stage=${what}\n want ${want}\n got  ${got}`);
            console.log(L.printFunction(f));
            process.exit(2);
          }
        }
        checked++;
      }
    }
    console.log(`ok: ${count} random programs, ${checked} runs, SSA and out of SSA both match the original`);
    return;
  }

  const file = pos[0];
  if (!file) usage();
  const mod = load(file);

  if (cmd === 'run' || cmd === 'check') {
    const { fn, consumed } = pickFunction(mod, pos[1]);
    const args = pos.slice(consumed ? 2 : 1).map(Number);
    const before = L.run(mod, fn, args);
    console.log(`${fn}(${args.join(', ')}) = ${before.result}`);
    if (before.output.length) console.log(`printed: ${before.output.join(' ')}`);
    console.log(`steps: ${before.steps}`);
    if (cmd === 'check') {
      const c = L.compileModule(mod, { passes });
      const after = L.run(c.out, fn, args);
      const same = after.result === before.result && after.output.join() === before.output.join();
      console.log(`optimised: ${after.result}, steps: ${after.steps} (${same ? 'identical behaviour' : 'MISMATCH'})`);
      if (!same) process.exit(2);
    }
    return;
  }
  if (cmd === 'ssa') {
    const fns = mod.functions.map((f) => L.assertSSA(L.toSSA(f)));
    process.stdout.write(L.printModule({ functions: fns }));
    return;
  }
  if (cmd === 'opt' || cmd === 'out') {
    const c = L.compileModule(mod, { passes });
    process.stdout.write(L.printModule(cmd === 'opt' ? c.ssa : c.out));
    if (cmd === 'opt') {
      c.logs.forEach((log, i) => {
        const fired = log.filter((e) => e.changed).map((e) => `${e.pass}@${e.round}`);
        console.log(`# ${mod.functions[i].name}: ${fired.length ? fired.join(' ') : 'nothing to do'}`);
      });
    }
    return;
  }
  if (cmd === 'dom') {
    for (const f of mod.functions) {
      const idom = L.dominatorsLT(f);
      const df = L.dominanceFrontiers(f, idom);
      console.log(`func ${f.name}`);
      for (const [l, d] of idom) {
        console.log(`  ${l.padEnd(10)} idom=${String(d).padEnd(10)} DF={${[...df.get(l)].join(', ')}}`);
      }
    }
    return;
  }
  usage();
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exit(1);
}
