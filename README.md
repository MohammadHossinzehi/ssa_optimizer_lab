# ssa_optimizer_lab

The middle of an optimising compiler, built from first principles in zero dependency JavaScript: take a small three address IR, put it into SSA form, optimise it with the classic sparse algorithms, and translate it back out of SSA without breaking it.

Every stage is checked against a reference interpreter. Thousands of randomly generated programs are run before and after each pass, and the output has to match exactly.

```
source IR ──► dominators ──► pruned SSA ──► SCCP ─► simplifycfg ─► copyprop ─► GVN ─► DCE ──► out of SSA ──► IR
              (CHK + LT)     (Cytron)                                                       (split edges,
                                                                                            parallel copies)
```

## Why this exists

Most explanations of SSA stop at "put a phi where two definitions meet." The interesting parts are what comes after: which dominance frontier algorithm to trust, why pruned SSA matters, why sparse conditional constant propagation finds constants that folding plus dead branch removal never will, and why the naive way of leaving SSA silently miscompiles code once copy propagation has run (the lost copy and swap problems). This repo implements each of those pieces small enough to read in an evening, and tests them hard enough to trust.

## What is implemented

| Area | Algorithm | File |
| --- | --- | --- |
| IR | Text format parser and printer with line numbered errors, int32 semantics | `src/ir.js` |
| Oracle | Interpreter for ordinary and SSA IR (phis as a parallel assignment), calls, step and depth limits | `src/interp.js` |
| CFG | Reverse postorder, unreachable block removal, critical edge splitting, entry normalisation | `src/cfg.js` |
| Dominators | Cooper, Harvey and Kennedy iterative algorithm; Lengauer and Tarjan with path compression (iterative, so a 20000 block chain is fine) | `src/dominators.js` |
| Frontiers | Dominance frontiers (CHK runner form), iterated frontiers | `src/dominators.js` |
| Liveness | Backward dataflow that understands phi uses on edges | `src/liveness.js` |
| SSA construction | Cytron et al. phi placement, pruned by liveness (minimal SSA available too), renaming by an explicit stack dominator tree walk | `src/ssa.js` |
| SSA verifier | Single assignment, phis at block tops, phi inputs match predecessors, every definition dominates every use | `src/ssa.js` |
| SCCP | Wegman and Zadeck sparse conditional constant propagation with executable edges and absorbing constants (`x*0`, `x&0`, `x\|-1`) | `src/passes/sccp.js` |
| GVN | Dominator tree value numbering with scoped hash tables, commutative canonicalisation, redundant phi merging and an exact int32 peephole simplifier | `src/passes/gvn.js` |
| Copy propagation | Copy removal and trivial phi elimination (Braun et al. 2013) | `src/passes/copyprop.js` |
| DCE | Mark and sweep from effects, so dead phi cycles disappear too | `src/passes/dce.js` |
| CFG cleanup | Empty block forwarding and straight line block merging that preserve SSA | `src/passes/simplifycfg.js` |
| Out of SSA | Critical edge splitting, parallel copy sequentialisation with one temporary per cycle, copy coalescing | `src/destruct.js` |
| Fuzzing | Seeded generator of terminating structured programs and of arbitrary (often irreducible) CFGs | `src/gen.js` |

## The IR

```
# Euclid's algorithm
func gcd(a, b) {
entry:
  jmp loop
loop:
  z = eq b 0
  br z done body
body:
  t = mod a b
  a = b
  b = t
  jmp loop
done:
  ret a
}
```

Instructions are `x = op a b` for `add sub mul div mod and or xor shl shr lt le gt ge eq ne`, `x = op a` for `neg not`, plain copies `x = y` or `x = 5`, `x = call f a b`, `print a`, and the terminators `jmp L`, `br c L1 L2` and `ret a`. SSA input may also use `x = phi L1:a, L2:b`.

All values are int32 with wraparound. Reading a variable that was never assigned gives 0, and division or modulo by zero gives 0. Those choices make every program total and deterministic, which is what lets the test suite compare programs by simply running them.

## Running it

Needs Node 18 or newer and nothing else. No install step.

```
node bin/ssa_lab.js run   examples/gcd.ir 48 18        # interpret: gcd(48, 18) = 6
node bin/ssa_lab.js ssa   examples/gcd.ir              # show pruned SSA
node bin/ssa_lab.js opt   examples/constants.ir        # optimised SSA plus which passes fired
node bin/ssa_lab.js out   examples/swap.ir             # optimise and leave SSA
node bin/ssa_lab.js check examples/calls.ir 10         # run before and after, compare behaviour
node bin/ssa_lab.js dom   examples/gcd.ir              # idoms and dominance frontiers
node bin/ssa_lab.js opt   examples/redundancy.ir passes=gvn,copyprop,dce
node bin/ssa_lab.js fuzz  2000                         # differential test on 2000 random programs

npm test
```

`examples/constants.ir` is the clearest demonstration of SCCP. The variable `k` starts at 7, is multiplied by 1 on one path and incremented on a path guarded by `k > 100`. A pessimistic analysis sees two definitions meeting at a loop header and gives up. SCCP starts by assuming the guarded block is dead, discovers `k` stays 7, confirms the guard is false, and the whole function collapses to a counter loop and `ret 42`:

```
$ node bin/ssa_lab.js opt examples/constants.ir
func main(n.0) {
entry:
  jmp head
head:
  i.1 = phi entry:0, latch:i.2
  c.0 = lt i.1 n.0
  br c.0 latch exit
latch:
  i.2 = add i.1 1
  jmp head
exit:
  ret 42
}
# main: sccp@0 simplifycfg@0
```

`examples/swap.ir` is the classic swap problem. Two phis in a loop header read each other. Lowering them one copy at a time would make `a` and `b` equal; the parallel copy sequentialiser emits a temporary instead:

```
loop_loop.0:
  i = j
  tmp.0 = a
  a = b
  b = tmp.0
  jmp loop
```

## Design notes

**Two dominator algorithms, on purpose.** CHK is short and easy to audit; Lengauer and Tarjan is the one with the good asymptotics and the subtle code. Having both means each checks the other, and both are checked against a brute force definition (d dominates b iff deleting d disconnects b from the entry) on 1500 random graphs including irreducible ones. The LT implementation compresses paths iteratively, so it does not depend on the JS call stack.

**The entry block is a join point if anything jumps back to it.** It has an implicit predecessor, the function entry, so one back edge is already a merge. The frontier code treats it that way, and SSA construction inserts a fresh entry block in that case so no phi ever needs an input from outside the function. A frontier test against the textbook definition caught the missing special case during development.

**Pruned SSA.** Phis are only inserted where the variable is live on entry. On random programs this places strictly fewer phis than minimal SSA in a large fraction of cases, and the tests check that no surviving phi is dead.

**Leaving SSA safely.** After copy propagation, phi results and phi inputs have overlapping lifetimes, so the textbook "copy at the end of each predecessor" breaks. Critical edges are split first, so every copy has a block where it affects exactly one edge, and the copies for one edge are treated as a single parallel assignment. The sequentialiser repeatedly emits any copy whose destination nobody still needs; when only cycles are left it saves one register to a temporary, which costs one extra copy per cycle. A final coalescing step folds `d = s` back into the instruction that produced `s` when that is invisible, so loop counters do not pay for an extra copy every iteration.

**Optimistic versus pessimistic.** SCCP and the trivial phi removal in copy propagation are optimistic: they assume the best and back off only when proven wrong, which is why they handle loops. GVN here is the dominator scoped variant, so it never merges values across branches that do not dominate each other (there is a test for exactly that).

## Testing

`npm test` runs 40 tests with Node's built in runner, in a few seconds:

* **Dominators:** CHK and LT against brute force on 1500 random CFGs; frontiers against the definition on 600 graphs; a 20000 block chain.
* **SSA:** construction verified and run differentially on 800 random programs in both pruned and minimal modes; pruned never places more phis than minimal; the verifier is shown to catch double definitions, wrong phi arity and undominated uses.
* **Passes:** each pass alone on 400 random programs must keep the SSA verifier happy and preserve behaviour; targeted tests for SCCP's loop constant, GVN redundancy and its dominance limit, DCE of dead phi cycles, trivial phis and CFG merging; every peephole rule is checked exhaustively against `evalOp` on int32 edge values.
* **Out of SSA:** the sequentialiser against parallel semantics on 3000 random copy sets; the swap and lost copy problems explicitly; the whole pipeline on 1500 random programs.

The random program generator only emits loops driven by a dedicated counter the body never writes, so every generated program terminates and every difference is a real miscompile, not a timeout.

## Project layout

```
bin/ssa_lab.js          command line front end
src/ir.js               IR, parser, printer, op semantics
src/interp.js           reference interpreter
src/cfg.js              CFG utilities
src/dominators.js       CHK, Lengauer Tarjan, frontiers
src/liveness.js         liveness analysis
src/ssa.js              SSA construction and verifier
src/passes/*.js         sccp, gvn, copyprop, dce, simplifycfg
src/destruct.js         out of SSA translation
src/pipeline.js         pass manager
src/gen.js              random program and CFG generators
examples/*.ir           sample programs
test/*.test.js          test suite
```

## References

* Cytron, Ferrante, Rosen, Wegman, Zadeck. *Efficiently Computing Static Single Assignment Form and the Control Dependence Graph.* TOPLAS 1991.
* Cooper, Harvey, Kennedy. *A Simple, Fast Dominance Algorithm.* 2001.
* Lengauer, Tarjan. *A Fast Algorithm for Finding Dominators in a Flowgraph.* TOPLAS 1979.
* Wegman, Zadeck. *Constant Propagation with Conditional Branches.* TOPLAS 1991.
* Briggs, Cooper, Simpson. *Value Numbering.* Software: Practice and Experience 1997.
* Braun, Buchwald, Hack, Leißa, Mallon, Zwinkau. *Simple and Efficient Construction of Static Single Assignment Form.* CC 2013.
* Boissinot, Darte, Rastello, Dupont de Dinechin, Guillon. *Revisiting Out of SSA Translation for Correctness, Code Quality, and Efficiency.* CGO 2009.

## License

MIT
