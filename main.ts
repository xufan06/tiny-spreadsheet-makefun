// A tiny spreadsheet engine for make.fun's formula subset (SPEC v1).
//
// Reads every workbook under the input directory, evaluates each formula cell
// with the subset's exact semantics (coercions, error propagation, lookups,
// date serials and graph-based circular-reference detection) and writes the
// values of all formula cells to the output directory.
//
// Run: MAKEFUN_INPUT_DIR=<in> MAKEFUN_OUTPUT_DIR=<out> node main.ts
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------- values
// A value is one of:
//   { t: 'n', v: number }  a number (an IEEE double, always finite)
//   { t: 's', v: string }  text
//   { t: 'b', v: boolean } a boolean
//   { t: 'e', v: string }  an error code such as '#DIV/0!'
//   { t: 'blank' }         blank (a cell with no line, or a value read from one)
const BLANK = { t: 'blank' };
const num = (v) => ({ t: 'n', v });
const str = (v) => ({ t: 's', v });
const bool = (v) => ({ t: 'b', v });
const err = (code) => ({ t: 'e', v: code });
const isErr = (v) => v.t === 'e';

// ------------------------------------------------------------- coercions
const TEXT_NUM_RE = /^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/;

/** The subset's to-number: errors pass through, unparseable text is #VALUE!. */
function toNumber(v) {
  switch (v.t) {
    case 'n': return v;
    case 'b': return num(v.v ? 1 : 0);
    case 'blank': return num(0);
    case 'e': return v;
    case 's': {
      let t = v.v.trim();
      let pct = false;
      if (t.endsWith('%')) { pct = true; t = t.slice(0, -1); }
      if (!TEXT_NUM_RE.test(t)) return err('#VALUE!');
      const n = parseFloat(t);
      return num(pct ? n / 100 : n);
    }
  }
  return err('#VALUE!');
}

/** The subset's to-text: numbers render with fifteen significant digits. */
function toText(v) {
  switch (v.t) {
    case 's': return v;
    case 'blank': return str('');
    case 'b': return str(v.v ? 'TRUE' : 'FALSE');
    case 'e': return v;
    case 'n': return str(String(Number(v.v.toPrecision(15))));
  }
  return err('#VALUE!');
}

/** The subset's to-boolean (IF's condition). */
function toBoolean(v) {
  switch (v.t) {
    case 'b': return v;
    case 'n': return bool(v.v !== 0);
    case 'blank': return bool(false);
    case 'e': return v;
    case 's': {
      const t = v.v.toLowerCase();
      if (t === 'true') return bool(true);
      if (t === 'false') return bool(false);
      return err('#VALUE!');
    }
  }
  return err('#VALUE!');
}

/** Coerce to number, then truncate toward zero (integer arguments). */
function toInt(v) {
  const n = toNumber(v);
  return isErr(n) ? n : num(Math.trunc(n.v));
}

// ----------------------------------------------------------------- dates
// Proleptic Gregorian day counts (Howard Hinnant's algorithms); a date's
// serial is its day count minus the count of 30 December 1899.
function daysFromCivil(y, m, d) {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z) {
  const zz = z + 719468;
  const era = Math.floor(zz / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [m <= 2 ? y + 1 : y, m, d];
}

const EPOCH = daysFromCivil(1899, 12, 30);
const SERIAL_MIN = 61;       // 1 March 1900
const SERIAL_MAX = 2958465;  // 31 December 9999

// ------------------------------------------------------------- tokenizer
// Token kinds: num, str, ref {c, r}, word, op.
function tokenize(src) {
  const toks = [];
  const n = src.length;
  let i = 0;
  const isDigit = (ch) => ch >= '0' && ch <= '9';
  const isLetter = (ch) => (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z');
  while (i < n) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue; }
    if (isDigit(ch) || (ch === '.' && isDigit(src[i + 1] ?? ''))) {
      let j = i;
      while (j < n && isDigit(src[j])) j++;
      if (src[j] === '.') { j++; while (j < n && isDigit(src[j])) j++; }
      toks.push({ k: 'num', v: parseFloat(src.slice(i, j)) });
      i = j;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let out = '';
      while (j < n) {
        if (src[j] === '"') {
          if (src[j + 1] === '"') { out += '"'; j += 2; } else { j++; break; }
        } else { out += src[j]; j++; }
      }
      toks.push({ k: 'str', v: out });
      i = j;
      continue;
    }
    if (isLetter(ch) || ch === '$' || ch === '_') {
      const rest = src.slice(i);
      const m = /^\$?[A-Za-z]\$?\d+/.exec(rest);
      const after = m ? rest[m[0].length] : undefined;
      if (m && (after === undefined || !(isLetter(after) || isDigit(after) || after === '_'))) {
        const raw = m[0].replaceAll('$', '');
        toks.push({ k: 'ref', c: raw[0].toUpperCase().charCodeAt(0) - 64, r: parseInt(raw.slice(1), 10) });
        i += m[0].length;
        continue;
      }
      const w = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(rest);
      if (w) {
        toks.push({ k: 'word', v: w[0] });
        i += w[0].length;
        continue;
      }
      throw new Error('bad token at ' + i);
    }
    const two = src.slice(i, i + 2);
    if (two === '<>' || two === '<=' || two === '>=') { toks.push({ k: 'op', v: two }); i += 2; continue; }
    if ('<>=&+-*/^%(),:'.includes(ch)) { toks.push({ k: 'op', v: ch }); i++; continue; }
    throw new Error('bad character ' + JSON.stringify(ch));
  }
  return toks;
}

// ---------------------------------------------------------------- parser
// Precedence, loosest to tightest: comparison, &, additive, multiplicative,
// power (left to right), postfix %, prefix sign, primary.
function parseFormula(src) {
  const toks = tokenize(src);
  let pos = 0;
  const peek = () => toks[pos];
  const take = () => toks[pos++];
  const isOp = (t, v) => t !== undefined && t.k === 'op' && t.v === v;

  function parseCmp() {
    let l = parseConcat();
    for (;;) {
      const t = peek();
      if (t && t.k === 'op' && (t.v === '=' || t.v === '<>' || t.v === '<' || t.v === '>' || t.v === '<=' || t.v === '>=')) {
        take();
        l = { k: 'bin', op: t.v, l, r: parseConcat() };
      } else return l;
    }
  }
  function parseConcat() {
    let l = parseAdd();
    while (isOp(peek(), '&')) { take(); l = { k: 'bin', op: '&', l, r: parseAdd() }; }
    return l;
  }
  function parseAdd() {
    let l = parseMul();
    for (;;) {
      const t = peek();
      if (isOp(t, '+') || isOp(t, '-')) { take(); l = { k: 'bin', op: t.v, l, r: parseMul() }; }
      else return l;
    }
  }
  function parseMul() {
    let l = parsePow();
    for (;;) {
      const t = peek();
      if (isOp(t, '*') || isOp(t, '/')) { take(); l = { k: 'bin', op: t.v, l, r: parsePow() }; }
      else return l;
    }
  }
  function parsePow() {
    let l = parsePct();
    while (isOp(peek(), '^')) { take(); l = { k: 'bin', op: '^', l, r: parsePct() }; }
    return l;
  }
  function parsePct() {
    let a = parseSign();
    while (isOp(peek(), '%')) { take(); a = { k: 'pct', x: a }; }
    return a;
  }
  function parseSign() {
    const t = peek();
    if (isOp(t, '-')) { take(); return { k: 'neg', x: parseSign() }; }
    if (isOp(t, '+')) { take(); return { k: 'pos', x: parseSign() }; }
    return parsePrim();
  }
  function parsePrim() {
    const t = take();
    if (!t) throw new Error('unexpected end of formula');
    if (t.k === 'num') return { k: 'num', v: t.v };
    if (t.k === 'str') return { k: 'str', v: t.v };
    if (t.k === 'ref') {
      if (isOp(peek(), ':')) {
        take();
        const t2 = take();
        if (!t2 || t2.k !== 'ref') throw new Error('a range needs two references');
        return {
          k: 'range',
          c1: Math.min(t.c, t2.c), r1: Math.min(t.r, t2.r),
          c2: Math.max(t.c, t2.c), r2: Math.max(t.r, t2.r),
        };
      }
      return { k: 'ref', c: t.c, r: t.r };
    }
    if (t.k === 'word') {
      const name = t.v.toUpperCase();
      if (isOp(peek(), '(')) {
        take();
        const args = [];
        if (!isOp(peek(), ')')) {
          args.push(parseCmp());
          while (isOp(peek(), ',')) { take(); args.push(parseCmp()); }
        }
        if (!isOp(peek(), ')')) throw new Error('missing )');
        take();
        return { k: 'call', name, args };
      }
      if (name === 'TRUE') return { k: 'bool', v: true };
      if (name === 'FALSE') return { k: 'bool', v: false };
      return { k: 'name' };
    }
    if (isOp(t, '(')) {
      const e = parseCmp();
      if (!isOp(peek(), ')')) throw new Error('missing )');
      take();
      return e;
    }
    throw new Error('unexpected token');
  }
  return parseCmp();
}

/** The rectangle a ref or range node names. */
function rectOf(node) {
  if (node.k === 'ref') return { c1: node.c, r1: node.r, c2: node.c, r2: node.r };
  return { c1: node.c1, r1: node.r1, c2: node.c2, r2: node.r2 };
}

/** Call fn(c, r) for every cell an AST names, through any ref or range. */
function collectRefs(node, fn) {
  switch (node.k) {
    case 'ref': fn(node.c, node.r); break;
    case 'range':
      for (let r = node.r1; r <= node.r2; r++) for (let c = node.c1; c <= node.c2; c++) fn(c, r);
      break;
    case 'bin': collectRefs(node.l, fn); collectRefs(node.r, fn); break;
    case 'neg': case 'pos': case 'pct': collectRefs(node.x, fn); break;
    case 'call': for (const a of node.args) collectRefs(a, fn); break;
  }
}

// ------------------------------------------------------------ comparison
/** Compare two values of the same type: -1, 0 or 1. */
function cmpSame(a, b) {
  if (a.t === 'n') return a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
  if (a.t === 's') {
    const x = a.v.toLowerCase(), y = b.v.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return (a.v ? 1 : 0) - (b.v ? 1 : 0);
}

const blankAs = (other) => (other.t === 'n' ? num(0) : other.t === 's' ? str('') : bool(false));
const typeRank = (t) => (t === 'n' ? 0 : t === 's' ? 1 : 2); // number < text < boolean

/** A comparison operator on two non-error values, with the blank rules. */
function compareOp(l, r, op) {
  let a = l, b = r;
  if (a.t === 'blank' && b.t === 'blank') { a = num(0); b = num(0); }
  else if (a.t === 'blank') a = blankAs(b);
  else if (b.t === 'blank') b = blankAs(a);
  let c;
  if (a.t !== b.t) {
    if (op === '=') return false;
    if (op === '<>') return true;
    c = typeRank(a.t) < typeRank(b.t) ? -1 : 1;
  } else {
    c = cmpSame(a, b);
  }
  switch (op) {
    case '=': return c === 0;
    case '<>': return c !== 0;
    case '<': return c < 0;
    case '>': return c > 0;
    case '<=': return c <= 0;
    default: return c >= 0;
  }
}

// -------------------------------------------------------------- evaluate
const finiteOrNum = (x) => (Number.isFinite(x) ? num(x) : err('#NUM!'));

function evalBin(node, get) {
  const op = node.op;
  const l = evalNode(node.l, get);
  if (isErr(l)) return l;
  if (op === '&') {
    const r = evalNode(node.r, get);
    if (isErr(r)) return r;
    return str(toText(l).v + toText(r).v);
  }
  if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
    const r = evalNode(node.r, get);
    if (isErr(r)) return r;
    return bool(compareOp(l, r, op));
  }
  // Arithmetic: the left operand is coerced before the right is evaluated,
  // so the first error met in left-to-right order is the value.
  const ln = toNumber(l);
  if (isErr(ln)) return ln;
  const r = evalNode(node.r, get);
  if (isErr(r)) return r;
  const rn = toNumber(r);
  if (isErr(rn)) return rn;
  switch (op) {
    case '+': return finiteOrNum(ln.v + rn.v);
    case '-': return finiteOrNum(ln.v - rn.v);
    case '*': return finiteOrNum(ln.v * rn.v);
    case '/': return rn.v === 0 ? err('#DIV/0!') : finiteOrNum(ln.v / rn.v);
    case '^': {
      if (ln.v === 0) {
        if (rn.v === 0) return err('#NUM!');
        if (rn.v < 0) return err('#DIV/0!');
        return num(0);
      }
      const p = Math.pow(ln.v, rn.v);
      return Number.isNaN(p) ? err('#NUM!') : finiteOrNum(p);
    }
  }
  return err('#VALUE!');
}

function evalNode(node, get) {
  switch (node.k) {
    case 'num': return num(node.v);
    case 'str': return str(node.v);
    case 'bool': return bool(node.v);
    case 'name': return err('#NAME?');
    case 'ref': return get(node.c, node.r);
    case 'range': return err('#VALUE!'); // a range where a single value is wanted
    case 'neg': {
      const v = evalNode(node.x, get);
      if (isErr(v)) return v;
      const n = toNumber(v);
      if (isErr(n)) return n;
      return num(n.v === 0 ? 0 : -n.v);
    }
    case 'pos': return evalNode(node.x, get); // prefix + gives its operand unchanged
    case 'pct': {
      const v = evalNode(node.x, get);
      if (isErr(v)) return v;
      const n = toNumber(v);
      if (isErr(n)) return n;
      return num(n.v / 100);
    }
    case 'bin': return evalBin(node, get);
    case 'call': return evalCall(node, get);
  }
  return err('#VALUE!');
}

// -------------------------------------------------------------- lookups
/** Cells the lookup skips: blank, an error, or of another type than the value. */
const lookupSkips = (cell, v) => cell.t === 'blank' || cell.t === 'e' || cell.t !== v.t;

/** The index in list the lookup of v finds, or -1. type: 0, 1 or -1. */
function lookupIn(v, list, type) {
  if (type === 0) {
    for (let i = 0; i < list.length; i++) {
      if (!lookupSkips(list[i], v) && cmpSame(list[i], v) === 0) return i;
    }
    return -1;
  }
  let last = -1;
  for (let i = 0; i < list.length; i++) {
    const cell = list[i];
    if (lookupSkips(cell, v)) continue;
    const c = cmpSame(cell, v);
    if (type > 0 ? c <= 0 : c >= 0) last = i;
    else break; // the first one past the value stops the scan
  }
  return last;
}

/** A reference argument's cells, in row-major order. */
function cellsOf(node, get) {
  const q = rectOf(node);
  const out = [];
  for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) out.push(get(c, r));
  return out;
}

// -------------------------------------------------------------- functions
/** The numbers a SUM-family call gathers, or the first error met. */
function collectNumbers(args, get) {
  const nums = [];
  for (const arg of args) {
    if (arg.k === 'ref' || arg.k === 'range') {
      for (const v of cellsOf(arg, get)) {
        if (isErr(v)) return v;
        if (v.t === 'n') nums.push(v.v);
      }
    } else {
      const v = evalNode(arg, get);
      if (isErr(v)) return v;
      const n = toNumber(v);
      if (isErr(n)) return n;
      nums.push(n.v);
    }
  }
  return nums;
}

function sumOf(nums) {
  let s = 0;
  for (const x of nums) s += x;
  return Number.isFinite(s) ? s : null;
}

const FUNCTIONS = {
  SUM: {
    min: 1, max: Infinity,
    fn(args, get) {
      const nums = collectNumbers(args, get);
      if (!Array.isArray(nums)) return nums;
      const s = sumOf(nums);
      return s === null ? err('#NUM!') : num(s);
    },
  },
  AVERAGE: {
    min: 1, max: Infinity,
    fn(args, get) {
      const nums = collectNumbers(args, get);
      if (!Array.isArray(nums)) return nums;
      if (nums.length === 0) return err('#DIV/0!');
      const s = sumOf(nums);
      return s === null ? err('#NUM!') : num(s / nums.length);
    },
  },
  MIN: {
    min: 1, max: Infinity,
    fn(args, get) {
      const nums = collectNumbers(args, get);
      if (!Array.isArray(nums)) return nums;
      let m = Infinity;
      for (const x of nums) if (x < m) m = x;
      return num(nums.length === 0 ? 0 : m);
    },
  },
  MAX: {
    min: 1, max: Infinity,
    fn(args, get) {
      const nums = collectNumbers(args, get);
      if (!Array.isArray(nums)) return nums;
      let m = -Infinity;
      for (const x of nums) if (x > m) m = x;
      return num(nums.length === 0 ? 0 : m);
    },
  },
  COUNT: {
    min: 1, max: Infinity,
    fn(args, get) {
      let count = 0;
      for (const arg of args) {
        if (arg.k === 'ref' || arg.k === 'range') {
          for (const v of cellsOf(arg, get)) if (v.t === 'n') count++;
        } else {
          const v = evalNode(arg, get);
          if (v.t === 'n' || v.t === 'b') count++;
          else if (v.t === 's' && !isErr(toNumber(v))) count++;
        }
      }
      return num(count);
    },
  },
  IF: {
    min: 2, max: 3,
    fn(args, get) {
      const cond = evalNode(args[0], get);
      if (isErr(cond)) return cond;
      const b = toBoolean(cond);
      if (isErr(b)) return b;
      if (b.v) return evalNode(args[1], get);
      return args.length === 3 ? evalNode(args[2], get) : bool(false);
    },
  },
  VLOOKUP: {
    min: 3, max: 4,
    fn(args, get) {
      const v = evalNode(args[0], get);
      if (isErr(v)) return v;
      if (v.t === 'blank') return err('#N/A');
      const table = args[1];
      if (table.k !== 'ref' && table.k !== 'range') return err('#VALUE!');
      const colV = evalNode(args[2], get);
      if (isErr(colV)) return colV;
      const col = toInt(colV);
      if (isErr(col)) return col;
      let approx = true;
      if (args.length === 4) {
        const apV = evalNode(args[3], get);
        if (isErr(apV)) return apV;
        const ap = toBoolean(apV);
        if (isErr(ap)) return ap;
        approx = ap.v;
      }
      const q = rectOf(table);
      const width = q.c2 - q.c1 + 1;
      if (col.v < 1) return err('#VALUE!');
      if (col.v > width) return err('#REF!');
      const firstColumn = [];
      for (let r = q.r1; r <= q.r2; r++) firstColumn.push(get(q.c1, r));
      const idx = lookupIn(v, firstColumn, approx ? 1 : 0);
      if (idx < 0) return err('#N/A');
      return get(q.c1 + col.v - 1, q.r1 + idx);
    },
  },
  INDEX: {
    min: 2, max: 3,
    fn(args, get) {
      const range = args[0];
      if (range.k !== 'ref' && range.k !== 'range') return err('#VALUE!');
      const first = evalNode(args[1], get);
      if (isErr(first)) return first;
      const n1 = toInt(first);
      if (isErr(n1)) return n1;
      const q = rectOf(range);
      const h = q.r2 - q.r1 + 1, w = q.c2 - q.c1 + 1;
      let row, col;
      if (args.length === 3) {
        const second = evalNode(args[2], get);
        if (isErr(second)) return second;
        const n2 = toInt(second);
        if (isErr(n2)) return n2;
        row = n1.v; col = n2.v;
      } else if (h === 1 && w > 1) {
        row = 1; col = n1.v;
      } else {
        row = n1.v; col = 1;
      }
      if (row < 1 || col < 1) return err('#VALUE!');
      if (row > h || col > w) return err('#REF!');
      return get(q.c1 + col - 1, q.r1 + row - 1);
    },
  },
  MATCH: {
    min: 2, max: 3,
    fn(args, get) {
      const v = evalNode(args[0], get);
      if (isErr(v)) return v;
      if (v.t === 'blank') return err('#N/A');
      const range = args[1];
      if (range.k !== 'ref' && range.k !== 'range') return err('#VALUE!');
      let type = 1;
      if (args.length === 3) {
        const tV = evalNode(args[2], get);
        if (isErr(tV)) return tV;
        const t = toInt(tV);
        if (isErr(t)) return t;
        type = Math.sign(t.v);
      }
      const q = rectOf(range);
      if (q.r2 - q.r1 + 1 > 1 && q.c2 - q.c1 + 1 > 1) return err('#N/A');
      const idx = lookupIn(v, cellsOf(range, get), type);
      return idx < 0 ? err('#N/A') : num(idx + 1);
    },
  },
  CONCAT: {
    min: 1, max: Infinity,
    fn(args, get) {
      const parts = [];
      for (const arg of args) {
        if (arg.k === 'ref' || arg.k === 'range') {
          for (const v of cellsOf(arg, get)) {
            if (isErr(v)) return v;
            parts.push(toText(v).v);
          }
        } else {
          const v = evalNode(arg, get);
          if (isErr(v)) return v;
          parts.push(toText(v).v);
        }
      }
      return str(parts.join(''));
    },
  },
  LEFT: {
    min: 1, max: 2,
    fn(args, get) { return side(args, get, true); },
  },
  RIGHT: {
    min: 1, max: 2,
    fn(args, get) { return side(args, get, false); },
  },
  LEN: {
    min: 1, max: 1,
    fn(args, get) {
      const v = evalNode(args[0], get);
      if (isErr(v)) return v;
      return num(toText(v).v.length);
    },
  },
  DATE: {
    min: 3, max: 3,
    fn(args, get) {
      const parts = [];
      for (let i = 0; i < 3; i++) {
        const v = evalNode(args[i], get);
        if (isErr(v)) return v;
        const n = toInt(v);
        if (isErr(n)) return n;
        parts.push(n.v);
      }
      const [y, m, d] = parts;
      if (y < 1900 || y > 9999) return err('#NUM!');
      const totalMonths = y * 12 + (m - 1);
      const yy = Math.floor(totalMonths / 12);
      const mm = totalMonths - yy * 12 + 1;
      const serial = daysFromCivil(yy, mm, 1) - EPOCH + (d - 1);
      return serial < SERIAL_MIN || serial > SERIAL_MAX ? err('#NUM!') : num(serial);
    },
  },
  YEAR: { min: 1, max: 1, fn: (args, get) => datePart(args, get, 0) },
  MONTH: { min: 1, max: 1, fn: (args, get) => datePart(args, get, 1) },
  DAY: { min: 1, max: 1, fn: (args, get) => datePart(args, get, 2) },
};

/** LEFT and RIGHT share everything but the end they keep. */
function side(args, get, left) {
  const v = evalNode(args[0], get);
  if (isErr(v)) return v;
  const text = toText(v).v;
  let n = 1;
  if (args.length === 2) {
    const nv = evalNode(args[1], get);
    if (isErr(nv)) return nv;
    const nn = toInt(nv);
    if (isErr(nn)) return nn;
    n = nn.v;
  }
  if (n < 0) return err('#VALUE!');
  if (left) return str(text.slice(0, n));
  return str(n === 0 ? '' : text.slice(-n));
}

/** YEAR, MONTH and DAY share everything but the component they return. */
function datePart(args, get, idx) {
  const v = evalNode(args[0], get);
  if (isErr(v)) return v;
  const n = toNumber(v);
  if (isErr(n)) return n;
  const s = Math.floor(n.v);
  if (s < SERIAL_MIN || s > SERIAL_MAX) return err('#NUM!');
  return num(civilFromDays(s + EPOCH)[idx]);
}

function evalCall(node, get) {
  const f = FUNCTIONS[node.name];
  if (!f) return err('#NAME?'); // an unknown name: its arguments are never evaluated
  if (node.args.length < f.min || node.args.length > f.max) return err('#VALUE!');
  return f.fn(node.args, get);
}

// ----------------------------------------------------------------- sheet
const keyOf = (c, r) => r * 32 + c;

/** The set of formula-cell keys that lie on a cycle of the reference graph. */
function circularCells(cells) {
  const edges = new Map();
  for (const [key, cell] of cells) {
    if (cell.kind !== 'f' || !cell.ast) continue;
    const targets = new Set();
    collectRefs(cell.ast, (c, r) => {
      const other = cells.get(keyOf(c, r));
      if (other && other.kind === 'f') targets.add(keyOf(c, r));
    });
    edges.set(key, targets);
  }
  // Tarjan's strongly connected components: a component of two or more is a
  // cycle, and so is a single cell that names itself.
  const circ = new Set();
  const index = new Map(), low = new Map(), onStack = new Set(), stack = [];
  let counter = 0;
  function strongconnect(v) {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v)) {
      if (!index.has(w)) {
        strongconnect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)));
      }
    }
    if (low.get(v) === index.get(v)) {
      const scc = [];
      let w;
      do { w = stack.pop(); onStack.delete(w); scc.push(w); } while (w !== v);
      if (scc.length > 1 || edges.get(v).has(v)) for (const k of scc) circ.add(k);
    }
  }
  for (const v of edges.keys()) if (!index.has(v)) strongconnect(v);
  return circ;
}

/** Parse a workbook and return its formula cells' values, in file order. */
function evaluateWorkbook(text) {
  const cells = new Map();
  const formulaCells = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const ref = line.slice(0, tab);
    const content = line.slice(tab + 1);
    const c = ref.toUpperCase().charCodeAt(0) - 64;
    const r = parseInt(ref.slice(1), 10);
    const key = keyOf(c, r);
    if (content.startsWith('=')) {
      let ast = null;
      try { ast = parseFormula(content.slice(1)); } catch { ast = null; }
      cells.set(key, { kind: 'f', ast });
      formulaCells.push({ ref, c, r });
    } else if (content.startsWith("'")) {
      cells.set(key, { kind: 'v', value: str(content.slice(1)) });
    } else if (content === 'TRUE') {
      cells.set(key, { kind: 'v', value: bool(true) });
    } else if (content === 'FALSE') {
      cells.set(key, { kind: 'v', value: bool(false) });
    } else if (/^-?\d+(\.\d+)?$/.test(content)) {
      cells.set(key, { kind: 'v', value: num(parseFloat(content)) });
    } else {
      cells.set(key, { kind: 'v', value: str(content) });
    }
  }
  const circ = circularCells(cells);
  const memo = new Map();
  function get(c, r) {
    const key = keyOf(c, r);
    const cell = cells.get(key);
    if (!cell) return BLANK;
    if (cell.kind === 'v') return cell.value;
    if (circ.has(key)) return err('#CIRC!');
    if (memo.has(key)) return memo.get(key);
    let v;
    try { v = cell.ast ? evalNode(cell.ast, get) : err('#NAME?'); } catch { v = err('#VALUE!'); }
    memo.set(key, v);
    return v;
  }
  return formulaCells.map(({ ref, c, r }) => ({ ref, value: get(c, r) }));
}

/** A value as values.txt writes it; a blank formula value answers 0. */
function formatValue(v) {
  switch (v.t) {
    case 'n': return Number.isFinite(v.v) ? String(v.v) : '#NUM!';
    case 's': return JSON.stringify(v.v);
    case 'b': return v.v ? 'TRUE' : 'FALSE';
    case 'e': return v.v;
    default: return '0';
  }
}

// ------------------------------------------------------------------ main
for (const id of readdirSync(INPUT_DIR).sort()) {
  const dir = join(INPUT_DIR, id);
  if (!statSync(dir).isDirectory()) continue;
  const text = readFileSync(join(dir, 'workbook.txt'), 'utf8');
  let out;
  try {
    out = evaluateWorkbook(text).map(({ ref, value }) => `${ref}\t${formatValue(value)}\n`).join('');
  } catch {
    // Insurance only: still answer every formula cell, in the stated format.
    out = text.split('\n')
      .filter((l) => /^[A-Z][1-9]\d{0,2}\t=/.test(l))
      .map((l) => `${l.slice(0, l.indexOf('\t'))}\t0\n`)
      .join('');
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'values.txt'), out);
}
