'use strict';
// Textual IR: parser, printer, operation semantics and small helpers.
//
// A module is a list of functions. A function is a list of basic blocks; the
// first block is the entry. Every block ends in exactly one terminator.
//
//   func gcd(a, b) {
//   entry:
//     jmp loop
//   loop:
//     z = eq b 0
//     br z done body
//   body:
//     t = mod a b
//     a = b
//     b = t
//     jmp loop
//   done:
//     ret a
//   }
//
// Operands are variable names or 32 bit integer literals. Values are int32
// with wraparound. Reading a variable that was never assigned yields 0, and
// division or modulo by zero yields 0, so every program has a total,
// deterministic meaning. That matters: optimisations can then be checked by
// running programs before and after and comparing output exactly.

const BINARY = new Set(['add', 'sub', 'mul', 'div', 'mod', 'and', 'or', 'xor',
  'shl', 'shr', 'lt', 'le', 'gt', 'ge', 'eq', 'ne']);
const UNARY = new Set(['neg', 'not', 'copy']);
const COMMUTATIVE = new Set(['add', 'mul', 'and', 'or', 'xor', 'eq', 'ne']);
const TERMINATORS = new Set(['jmp', 'br', 'ret']);
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const INT_RE = /^-?\d+$/;

function evalOp(op, a, b) {
  switch (op) {
    case 'add': return (a + b) | 0;
    case 'sub': return (a - b) | 0;
    case 'mul': return Math.imul(a, b);
    case 'div': return b === 0 ? 0 : (a / b) | 0;
    case 'mod': return b === 0 ? 0 : (a % b) | 0;
    case 'and': return a & b;
    case 'or': return a | b;
    case 'xor': return a ^ b;
    case 'shl': return a << (b & 31);
    case 'shr': return a >> (b & 31);
    case 'lt': return a < b ? 1 : 0;
    case 'le': return a <= b ? 1 : 0;
    case 'gt': return a > b ? 1 : 0;
    case 'ge': return a >= b ? 1 : 0;
    case 'eq': return a === b ? 1 : 0;
    case 'ne': return a !== b ? 1 : 0;
    case 'neg': return (-a) | 0;
    case 'not': return ~a;
    case 'copy': return a | 0;
    default: throw new Error(`evalOp: unknown op ${op}`);
  }
}

const isVar = (x) => typeof x === 'string';
const isConst = (x) => typeof x === 'number';

class ParseError extends Error {
  constructor(msg, line) { super(`line ${line}: ${msg}`); this.line = line; }
}

function parseOperand(tok, line) {
  if (INT_RE.test(tok)) return Number(tok) | 0;
  if (NAME_RE.test(tok)) return tok;
  throw new ParseError(`bad operand '${tok}'`, line);
}

function parseLabel(tok, line) {
  if (!NAME_RE.test(tok)) throw new ParseError(`bad label '${tok}'`, line);
  return tok;
}

function parseInstruction(text, line) {
  const toks = text.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
  const head = toks[0];
  if (head === 'jmp') {
    if (toks.length !== 2) throw new ParseError('jmp takes one label', line);
    return { op: 'jmp', dest: null, args: [], labels: [parseLabel(toks[1], line)] };
  }
  if (head === 'br') {
    if (toks.length !== 4) throw new ParseError('br takes a condition and two labels', line);
    return { op: 'br', dest: null, args: [parseOperand(toks[1], line)],
      labels: [parseLabel(toks[2], line), parseLabel(toks[3], line)] };
  }
  if (head === 'ret') {
    if (toks.length > 2) throw new ParseError('ret takes at most one operand', line);
    return { op: 'ret', dest: null, args: [toks.length === 2 ? parseOperand(toks[1], line) : 0] };
  }
  if (head === 'print') {
    if (toks.length !== 2) throw new ParseError('print takes one operand', line);
    return { op: 'print', dest: null, args: [parseOperand(toks[1], line)] };
  }
  if (toks[1] !== '=') throw new ParseError(`cannot parse '${text}'`, line);
  const dest = toks[0];
  if (!NAME_RE.test(dest)) throw new ParseError(`bad destination '${dest}'`, line);
  const rest = toks.slice(2);
  if (rest.length === 0) throw new ParseError('missing right hand side', line);
  if (rest.length === 1) return { op: 'copy', dest, args: [parseOperand(rest[0], line)] };
  const op = rest[0];
  if (op === 'phi') {
    const incoming = rest.slice(1).map((p) => {
      const m = /^([A-Za-z_][A-Za-z0-9_.]*):(.+)$/.exec(p);
      if (!m) throw new ParseError(`bad phi incoming '${p}' (want label:value)`, line);
      return { label: m[1], value: parseOperand(m[2], line) };
    });
    return { op: 'phi', dest, args: [], incoming };
  }
  if (op === 'call') {
    if (rest.length < 2) throw new ParseError('call needs a function name', line);
    return { op: 'call', dest, callee: parseLabel(rest[1], line),
      args: rest.slice(2).map((t) => parseOperand(t, line)) };
  }
  if (BINARY.has(op)) {
    if (rest.length !== 3) throw new ParseError(`${op} takes two operands`, line);
    return { op, dest, args: [parseOperand(rest[1], line), parseOperand(rest[2], line)] };
  }
  if (UNARY.has(op)) {
    if (rest.length !== 2) throw new ParseError(`${op} takes one operand`, line);
    return { op, dest, args: [parseOperand(rest[1], line)] };
  }
  throw new ParseError(`unknown operation '${op}'`, line);
}

function parseModule(src) {
  const lines = src.split('\n');
  const fns = [];
  let fn = null;
  let block = null;
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    const text = lines[i].replace(/#.*$/, '').trim();
    if (!text) continue;
    let m;
    if ((m = /^func\s+([A-Za-z_][A-Za-z0-9_.]*)\s*\(([^)]*)\)\s*\{$/.exec(text))) {
      if (fn) throw new ParseError('nested func', line);
      const params = m[2].split(',').map((s) => s.trim()).filter(Boolean);
      for (const p of params) if (!NAME_RE.test(p)) throw new ParseError(`bad parameter '${p}'`, line);
      fn = { name: m[1], params, blocks: [] };
      block = null;
      continue;
    }
    if (text === '}') {
      if (!fn) throw new ParseError('unexpected }', line);
      finishFunction(fn, line);
      fns.push(fn);
      fn = null;
      continue;
    }
    if (!fn) throw new ParseError('code outside of a func', line);
    if ((m = /^([A-Za-z_][A-Za-z0-9_.]*):$/.exec(text))) {
      if (fn.blocks.some((b) => b.label === m[1])) throw new ParseError(`duplicate label '${m[1]}'`, line);
      block = { label: m[1], insts: [] };
      fn.blocks.push(block);
      continue;
    }
    if (!block) throw new ParseError('instruction before the first label', line);
    if (block.insts.length && TERMINATORS.has(block.insts[block.insts.length - 1].op)) {
      throw new ParseError(`instruction after terminator in block '${block.label}'`, line);
    }
    block.insts.push(parseInstruction(text, line));
  }
  if (fn) throw new ParseError(`func '${fn.name}' is missing a closing }`, lines.length);
  const names = new Set();
  for (const f of fns) {
    if (names.has(f.name)) throw new ParseError(`duplicate func '${f.name}'`, 0);
    names.add(f.name);
  }
  return { functions: fns };
}

function finishFunction(fn, line) {
  if (fn.blocks.length === 0) throw new ParseError(`func '${fn.name}' has no blocks`, line);
  const labels = new Set(fn.blocks.map((b) => b.label));
  for (const b of fn.blocks) {
    const last = b.insts[b.insts.length - 1];
    if (!last || !TERMINATORS.has(last.op)) {
      throw new ParseError(`block '${b.label}' in '${fn.name}' does not end in jmp, br or ret`, line);
    }
    for (const inst of b.insts) {
      for (const l of inst.labels || []) {
        if (!labels.has(l)) throw new ParseError(`unknown label '${l}' in '${fn.name}'`, line);
      }
    }
    // br c L L carries no information and would create a duplicate edge.
    if (last.op === 'br' && last.labels[0] === last.labels[1]) {
      b.insts[b.insts.length - 1] = { op: 'jmp', dest: null, args: [], labels: [last.labels[0]] };
    }
  }
}

function parseFunction(src) {
  const mod = parseModule(src);
  if (mod.functions.length !== 1) throw new Error('expected exactly one func');
  return mod.functions[0];
}

function printInst(inst) {
  const a = inst.args;
  switch (inst.op) {
    case 'jmp': return `jmp ${inst.labels[0]}`;
    case 'br': return `br ${a[0]} ${inst.labels[0]} ${inst.labels[1]}`;
    case 'ret': return `ret ${a[0]}`;
    case 'print': return `print ${a[0]}`;
    case 'copy': return `${inst.dest} = ${a[0]}`;
    case 'phi': return `${inst.dest} = phi ${inst.incoming.map((p) => `${p.label}:${p.value}`).join(', ')}`;
    case 'call': return `${inst.dest} = call ${inst.callee}${a.length ? ' ' + a.join(' ') : ''}`;
    default: return `${inst.dest} = ${inst.op} ${a.join(' ')}`;
  }
}

function printFunction(fn) {
  const out = [`func ${fn.name}(${fn.params.join(', ')}) {`];
  for (const b of fn.blocks) {
    out.push(`${b.label}:`);
    for (const inst of b.insts) out.push(`  ${printInst(inst)}`);
  }
  out.push('}');
  return out.join('\n');
}

function printModule(mod) {
  return mod.functions.map(printFunction).join('\n\n') + '\n';
}

function cloneInst(inst) {
  const c = { ...inst, args: inst.args.slice() };
  if (inst.labels) c.labels = inst.labels.slice();
  if (inst.incoming) c.incoming = inst.incoming.map((p) => ({ ...p }));
  return c;
}

function cloneFunction(fn) {
  return { name: fn.name, params: fn.params.slice(),
    blocks: fn.blocks.map((b) => ({ label: b.label, insts: b.insts.map(cloneInst) })) };
}

function cloneModule(mod) {
  return { functions: mod.functions.map(cloneFunction) };
}

// All operand slots of an instruction, phi incoming values included.
function operands(inst) {
  return inst.op === 'phi' ? inst.incoming.map((p) => p.value) : inst.args;
}

// Rewrite every operand of every instruction through f(operand) -> operand.
function mapOperands(fn, f) {
  for (const b of fn.blocks) {
    for (const inst of b.insts) {
      if (inst.op === 'phi') for (const p of inst.incoming) p.value = f(p.value);
      else inst.args = inst.args.map(f);
    }
  }
}

function hasSideEffects(inst) {
  return inst.op === 'print' || inst.op === 'call' || TERMINATORS.has(inst.op);
}

function isPure(inst) {
  return BINARY.has(inst.op) || UNARY.has(inst.op);
}

// Name generator that never collides with anything already in the function.
function nameSupply(fn) {
  const used = new Set(fn.params);
  for (const b of fn.blocks) {
    used.add(b.label);
    for (const inst of b.insts) if (inst.dest) used.add(inst.dest);
  }
  return (base) => {
    let i = 0;
    let n;
    do { n = `${base}.${i++}`; } while (used.has(n));
    used.add(n);
    return n;
  };
}

module.exports = {
  BINARY, UNARY, COMMUTATIVE, TERMINATORS, ParseError,
  evalOp, isVar, isConst, parseModule, parseFunction, printInst, printFunction,
  printModule, cloneFunction, cloneModule, cloneInst, operands, mapOperands,
  hasSideEffects, isPure, nameSupply,
};
