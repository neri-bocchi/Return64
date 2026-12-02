// Return64 - Lua -> JavaScript compiler.
// Each program is translated into a JS function that uses the runtime (runtime.js). Local names are
// renamed (x -> x$12) and globals live in the _G table, so the generated code cannot touch anything
// in the browser. A CPU counter is inserted in loops and calls, along with the current line for
// error messages.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});

  const ARITH = {
    '+': '$add', '-': '$sub', '*': '$mul', '/': '$div', '%': '$mod', '//': '$idiv', '^': '$pow',
    '..': '$cat', '&': '$band', '|': '$bor', '~': '$bxor', '<<': '$shl', '>>': '$shr',
  };
  const CMP = { '<': '$lt', '<=': '$le', '>': '$gt', '>=': '$ge' };
  const LITERAL = new Set(['nil', 'true', 'false', 'num', 'str']);
  const FOLD = new Set(['+', '-', '*', '/', '%', '^', '//']);
  const BUDGET = 'if(--$S.b<0)$cpu();';
  // The CPU counter counts estimated cycles of the R64 CPU (native/CPU.md): each block (function body,
  // loop iteration, branch of an if) charges, when it starts, what its direct instructions cost.
  const charge = w => `if(($S.b-=${w})<0)$cpu();`;
  let biosNames = null;   // console functions: called with SYS (5 cycles) instead of LDG + CALL
  // (includes the backward-compatibility aliases of R64.API_ALIASES, which use the same BIOS services)
  const isBios = n => (biosNames || (biosNames = new Set((R64.API || []).map(a => a[0]).concat(['print'], Object.keys(R64.API_ALIASES || {}))))).has(n);
  const CMPOPS = new Set(['==', '~=', '<', '<=', '>', '>=']);

  function err(msg, line) { throw new R64.CompileError(msg, line, 0); }

  function numLit(v) {
    if (v !== v) return '(0/0)';
    if (v === Infinity) return '(1/0)';
    if (v === -Infinity) return '(-1/0)';
    if (Object.is(v, -0)) return '(-0)';
    return v < 0 ? '(' + v + ')' : String(v);
  }
  const isMulti = e => e.k === 'call' || e.k === 'mcall' || e.k === 'vararg';

  class Gen {
    constructor() {
      this.uid = 0;
      this.scopes = [];
      this.fn = null;
    }
    newId(base) { return base + '$' + (++this.uid); }
    pushScope() { this.scopes.push(new Map()); }
    popScope() { this.scopes.pop(); }
    declare(name, attrib) {
      const js = name + '$' + (++this.uid);
      this.scopes[this.scopes.length - 1].set(name, { js, isConst: attrib === 'const', fn: this.fn });
      return js;
    }
    resolve(name) {
      for (let i = this.scopes.length - 1; i >= 0; i--) {
        const v = this.scopes[i].get(name);
        if (v) return v;
      }
      return null;
    }
    temp() { const t = '$t' + (++this.uid); this.fn.temps.push(t); return t; }

    // ---------------------------------------------------------- functions
    chunk(ast) {
      const body = this.funcBody([], true, ast.body, 0);
      return body;
    }
    funcBody(params, vararg, body, line) {
      const saved = this.fn;
      this.fn = { temps: [], loops: [], vararg };
      this.pushScope();
      const ps = params.map(p => this.declare(p));
      if (vararg) ps.push('...$va');
      const lastSt = body[body.length - 1];
      const w = this.wBlock(body) + (lastSt && lastSt.k === 'return' ? 0 : 4);   // no return at the end: implicit RET
      const code = this.stmts(body);
      this.popScope();
      const temps = this.fn.temps.length ? 'let ' + this.fn.temps.join(',') + ';' : '';
      this.fn = saved;
      const last = body[body.length - 1];
      const tail = last && last.k === 'return' ? '' : 'return $E;';
      return `function(${ps.join(',')}){${temps}${charge(w)}${code}${tail}}`;
    }

    // ---------------------------------------------------------- estimated cost in R64 cycles
    // Only the direct part: inner blocks (branches, loops, functions) charge their own cost when they run.
    wBlock(list, loc) {
      loc = loc || new Set();
      let w = 0;
      for (const st of list) w += this.wStmt(st, loc);
      return w;
    }
    isLocal(n, loc) { return loc.has(n) || !!this.resolve(n); }
    // reading or writing a variable: local 0 (it is a register), from an outer function 1 (LDU/STU), global 3
    wVar(n, loc) { if (loc.has(n)) return 0; const v = this.resolve(n); return v ? (v.fn === this.fn ? 0 : 1) : 3; }
    // operand of an instruction: constants go inside the instruction (RK) and cost nothing extra
    wRK(e, loc) { return e && LITERAL.has(e.k) ? 0 : this.wExpr(e, loc); }
    // table of a field: if it is an outer variable, reading it is part of the same instruction (GETTABUP/SETTABUP)
    wObj(e, loc) { return e.k === 'name' && this.wVar(e.name, loc) === 1 ? 0 : this.wExpr(e, loc); }
    wList(es, loc) { let w = 0; for (const e of es) w += this.wExpr(e, loc); return w; }
    wExpr(e, loc) {
      if (!e) return 0;
      switch (e.k) {
        case 'nil': case 'true': case 'false': case 'num': case 'str': return 1;
        case 'vararg': return 2;
        case 'name': return this.wVar(e.name, loc);
        case 'paren': return this.wExpr(e.e, loc);
        case 'index': return this.wObj(e.obj, loc) + this.wRK(e.key, loc) + 3;
        case 'func': return 15;
        // NEWT, plus memory (1 cycle per 16 bytes) and storing each field
        case 'table': { let w = 15; for (const it of e.items) w += this.wRK(it.key, loc) + this.wRK(it.v, loc) + 3; return w; }
        case 'call':
          if (e.fn.k === 'name' && !this.isLocal(e.fn.name, loc) && isBios(e.fn.name)) return 5 + this.wList(e.args, loc);
          return this.wExpr(e.fn, loc) + this.wList(e.args, loc) + 10;
        case 'mcall': return this.wExpr(e.obj, loc) + this.wList(e.args, loc) + 14;
        case 'un': return this.wExpr(e.a, loc) + (e.op === '#' ? 2 : 1);
        case 'bin': {
          const op = e.op, w = this.wRK(e.a, loc) + this.wRK(e.b, loc);
          // and/or: the second half is often not evaluated; half of its cost is charged
          if (op === 'and' || op === 'or') return this.wRK(e.a, loc) + Math.ceil(this.wRK(e.b, loc) / 2) + 1;
          if (CMPOPS.has(op)) return w + 2;
          if (op === '/' || op === '%' || op === '//') return w + 4;
          return w + (op === '^' ? 20 : op === '..' ? 5 : 1);
        }
        default: return 1;
      }
    }
    wStmt(st, loc) {
      switch (st.k) {
        // the result goes straight into the local's register: only copying another local (MOV) or loading nil costs extra
        case 'local': {
          let w = this.wList(st.exprs, loc) + Math.max(0, st.names.length - st.exprs.length);
          for (const e of st.exprs) if (e.k === 'name' && this.isLocal(e.name, loc)) w++;
          for (const n of st.names) loc.add(n.name);
          return w;
        }
        case 'localfunction': loc.add(st.name); return 16;
        case 'assign': {
          let w = this.wList(st.exprs, loc);
          for (const t of st.targets) w += t.k === 'name' ? this.wVar(t.name, loc) : this.wObj(t.obj, loc) + this.wRK(t.key, loc) + 3;
          for (const e of st.exprs) if (e.k === 'name' && this.isLocal(e.name, loc)) w++;
          return w;
        }
        case 'callstat': return this.wExpr(st.call, loc);
        case 'if': return this.wExpr(st.conds[0].cond, loc) + 1;
        case 'fornum': return this.wExpr(st.start, loc) + this.wExpr(st.limit, loc) + this.wExpr(st.step, loc) + 4;   // FORP and the last iteration
        case 'forin': return this.wList(st.exprs, loc) + 2;
        case 'return': return this.wList(st.exprs, loc) + 4;
        case 'break': case 'goto': return 1;
        default: return 0;   // do, while, repeat, label: their bodies charge on their own
      }
    }

    // ---------------------------------------------------------- blocks and goto
    // extra: what each loop iteration costs besides the body (the condition, the jump)
    block(stmts, extra) {
      this.pushScope();
      const w = this.wBlock(stmts) + (extra || 0);
      const c = this.stmts(stmts);
      this.popScope();
      return (w > 0 ? charge(w) : '') + c;
    }

    stmts(list) {
      const labels = [];
      list.forEach((s, i) => { if (s.k === 'label') labels.push(i); });
      if (!labels.length) return list.map(s => this.stmt(s)).join('');
      // Labels: translated to named JS blocks/loops.
      const seen = new Set();
      const regions = [];
      for (const p of labels) {
        const name = list[p].name;
        if (seen.has(name)) err(`label '${name}' already defined`, list[p].line);
        seen.add(name);
        const fwd = [], back = [];
        list.forEach((s, i) => {
          if (i === p) return;
          const found = [];
          collectGotos(s, name, found);
          for (const g of found) (i < p ? fwd : back).push({ g, i });
        });
        if (fwd.length) {
          const start = Math.min(...fwd.map(x => x.i));
          const lbl = this.newId('$g');
          // cannot jump into the scope of a local, except at the end of the block
          const voidAfter = list.slice(p + 1).every(s => s.k === 'label') && !list.repeatBody;
          for (let i = start; i < p; i++) {
            const s = list[i];
            if ((s.k === 'local' || s.k === 'localfunction') && !voidAfter) {
              const nm = s.k === 'local' ? s.names[0].name : s.name;
              err(`'goto ${name}' jumps into the scope of local '${nm}'`, fwd[0].g.line);
            }
          }
          for (const x of fwd) { x.g.jsLabel = lbl; x.g.kind = 'f'; }
          regions.push({ start, end: p, kind: 'f', lbl });
        }
        if (back.length) {
          const lbl = this.newId('$g');
          for (const x of back) { x.g.jsLabel = lbl; x.g.kind = 'b'; }
          regions.push({ start: p + 1, end: list.length, kind: 'b', lbl });
        }
      }
      regions.sort((a, b) => a.start - b.start || b.end - a.end);
      for (let i = 0; i < regions.length; i++) for (let j = i + 1; j < regions.length; j++) {
        const a = regions[i], b = regions[j];
        if (b.start < a.end && b.end > a.end) err('unsupported goto combination (crossing jumps)', list[labels[0]].line);
      }
      const emit = (from, to, regs) => {
        let out = '';
        let i = from;
        while (i < to) {
          const r = regs.find(r => r.start === i && r.end <= to);
          if (r) {
            const inner = regs.filter(x => x !== r && x.start >= r.start && x.end <= r.end);
            const body = emit(r.start, r.end, inner);
            out += r.kind === 'f' ? `${r.lbl}:{${body}}` : `${r.lbl}:for(;;){${BUDGET}${body}break;}`;
            i = r.end;
            regs = regs.filter(x => !inner.includes(x) && x !== r);
          } else {
            out += this.stmt(list[i]);
            i++;
          }
        }
        return out;
      };
      return emit(0, list.length, regions);
    }

    // ---------------------------------------------------------- statements
    stmt(st) {
      const ln = `$S.l=${st.line};`;
      switch (st.k) {
        case 'local': return ln + this.localStmt(st);
        case 'localfunction': {
          const js = this.declare(st.name);
          return `${ln}let ${js};${js}=${this.funcExpr(st.func)};`;
        }
        case 'assign': return ln + this.assign(st);
        case 'callstat': return ln + this.callRaw(st.call) + ';';
        case 'do': return `{${this.block(st.body)}}`;
        case 'if': {
          let s = '';
          st.conds.forEach((c, i) => {
            const cond = this.cond(c.cond);
            // each elseif charges its condition only when it is evaluated (the first if's goes in the outer block)
            s += (i === 0 ? `${ln}if(${cond})` : `else if(($S.l=${c.line},$S.b-=${this.wExpr(c.cond, new Set()) + 1},${cond}))`) + `{${this.block(c.body)}}`;
          });
          if (st.els) s += `else{${this.block(st.els)}}`;
          return s;
        }
        case 'while': {
          const L = this.newId('$lp');
          const cond = this.cond(st.cond);
          this.fn.loops.push(L);
          const body = this.block(st.body, this.wExpr(st.cond, new Set()) + 2);
          this.fn.loops.pop();
          return `${L}:while(($S.l=${st.line},${cond})){${body}}`;
        }
        case 'repeat': {
          const L = this.newId('$lp');
          this.fn.loops.push(L);
          this.pushScope();
          st.body.repeatBody = true;
          const loc = new Set();
          const w = this.wBlock(st.body, loc) + this.wExpr(st.cond, loc) + 2;
          const body = this.stmts(st.body);
          const cond = this.cond(st.cond);
          this.popScope();
          this.fn.loops.pop();
          return `${L}:for(;;){${charge(w)}${body}$S.l=${st.cond.line || st.line};if(${cond})break;}`;
        }
        case 'fornum': return ln + this.forNum(st);
        case 'forin': return ln + this.forIn(st);
        case 'return': return ln + this.ret(st);
        case 'break': {
          const L = this.fn.loops[this.fn.loops.length - 1];
          if (!L) err("'break' outside a loop", st.line);
          return `break ${L};`;
        }
        case 'goto': {
          if (!st.jsLabel) err(`no visible label '${st.label}' for goto`, st.line);
          return st.kind === 'f' ? `break ${st.jsLabel};` : `continue ${st.jsLabel};`;
        }
        case 'label': return '';
        default: err('unknown statement ' + st.k, st.line);
      }
    }

    // Adjusts a list of expressions to n values. Returns {pre, vals}
    adjust(exprs, n, forceTemps) {
      const pre = [];
      const vals = [];
      if (exprs.length === 0) { for (let i = 0; i < n; i++) vals.push('undefined'); return { pre: '', vals }; }
      const last = exprs[exprs.length - 1];
      const multiTail = isMulti(last) && exprs.length < n;
      const needTemps = forceTemps || multiTail || exprs.length > n;
      exprs.forEach((e, i) => {
        if (i === exprs.length - 1 && multiTail) {
          const need = n - i;
          if (e.k === 'vararg') { for (let k = 0; k < need; k++) vals.push(`$va[${k}]`); return; }
          if (need === 1) { const t = this.temp(); pre.push(`${t}=${this.expr(e).c};`); vals.push(t); return; }
          const t = this.temp();
          pre.push(`${t}=$mr(${this.callRaw(e)});`);
          for (let k = 0; k < need; k++) vals.push(`${t}[${k}]`);
          return;
        }
        const c = this.expr(e).c;
        if (i >= n) { pre.push(isMulti(e) ? c + ';' : `void(${c});`); return; }
        if (needTemps && !LITERAL.has(e.k)) { const t = this.temp(); pre.push(`${t}=${c};`); vals.push(t); } else vals.push(c);
      });
      while (vals.length < n) vals.push('undefined');
      return { pre: pre.join(''), vals };
    }

    localStmt(st) {
      const { pre, vals } = this.adjust(st.exprs, st.names.length, false);
      const decl = st.names.map((nm, i) => `${this.declare(nm.name, nm.attrib)}=${vals[i]}`);
      return `${pre}let ${decl.join(',')};`;
    }

    assign(st) {
      if (st.targets.length === 1 && st.exprs.length === 1) {
        return this.assignTo(st.targets[0], this.expr(st.exprs[0]).c, st.line);
      }
      const { pre, vals } = this.adjust(st.exprs, st.targets.length, true);
      return pre + st.targets.map((t, i) => this.assignTo(t, vals[i], st.line)).join('');
    }
    assignTo(t, val, line) {
      if (t.k === 'name') {
        const v = this.resolve(t.name);
        if (v) {
          if (v.isConst) err(`attempt to assign to const variable '${t.name}'`, line);
          return `${v.js}=${val};`;
        }
        return `$Gs(${JSON.stringify(t.name)},${val});`;
      }
      const d = this.desc(t.obj);
      return `$si(${this.expr(t.obj).c},${this.expr(t.key).c},${val}${d ? ',' + JSON.stringify(d) : ''});`;
    }

    forNum(st) {
      const L = this.newId('$lp');
      const a = this.newId('$fa'), b = this.newId('$fb'), s = this.newId('$fs'), i = this.newId('$fi');
      let head = `let ${a}=$fornum(${this.expr(st.start).c},"initial value"),${b}=$fornum(${this.expr(st.limit).c},"limit")`;
      let stepCode, cond;
      if (!st.step || st.step.k === 'num') {
        const v = st.step ? st.step.v : 1;
        if (v === 0) return `throw $rterr("'for' step is zero");`;
        head += ';';
        stepCode = numLit(v);
        cond = v > 0 ? `${i}<=${b}` : `${i}>=${b}`;
      } else {
        head += `,${s}=$fornum(${this.expr(st.step).c},"step");if(${s}===0)throw $rterr("'for' step is zero");`;
        stepCode = s;
        cond = `(${s}>0?${i}<=${b}:${i}>=${b})`;
      }
      this.pushScope();
      const v = this.declare(st.name);
      this.fn.loops.push(L);
      const body = this.block(st.body, 2);
      this.fn.loops.pop();
      this.popScope();
      return `{${head}${L}:for(let ${i}=${a};${cond};${i}+=${stepCode}){let ${v}=${i};${body}}}`;
    }

    forIn(st) {
      const L = this.newId('$lp');
      const it = this.newId('$it');
      let src;
      if (st.exprs.length === 1 && isMulti(st.exprs[0])) src = st.exprs[0].k === 'vararg' ? '$va' : `$mr(${this.callRaw(st.exprs[0])})`;
      else src = '[' + this.argList(st.exprs) + ']';
      this.pushScope();
      const vars = st.names.map((n, k) => `${this.declare(n)}=${k === 0 ? it + '.k' : k === 1 ? it + '.v' : `${it}.x(${k})`}`);
      this.fn.loops.push(L);
      const body = this.block(st.body, 11);
      this.fn.loops.pop();
      this.popScope();
      return `{const ${it}=$iter(${src});${L}:while(${it}.step()){let ${vars.join(',')};${body}}}`;
    }

    ret(st) {
      const ex = st.exprs;
      if (ex.length === 0) return 'return $E;';
      if (ex.length === 1) {
        const e = ex[0];
        if (e.k === 'call' || e.k === 'mcall') return `return ${this.callRaw(e)};`;
        if (e.k === 'vararg') return 'return $mk($va.slice());';
        return `return ${this.expr(e).c};`;
      }
      return `return $mk([${this.argList(ex)}]);`;
    }

    // ---------------------------------------------------------- expressions
    // Returns {c: code, b: is a JS boolean}
    expr(e) {
      switch (e.k) {
        case 'nil': return { c: 'undefined' };
        case 'true': return { c: 'true', b: true };
        case 'false': return { c: 'false', b: true };
        case 'num': return { c: numLit(e.v) };
        case 'str': return { c: JSON.stringify(e.v) };
        case 'vararg': return { c: '$va[0]' };
        case 'func': return { c: this.funcExpr(e) };
        case 'paren': return this.expr(e.e);
        case 'name': {
          const v = this.resolve(e.name);
          return { c: v ? v.js : `$Gg(${JSON.stringify(e.name)})` };
        }
        case 'index': {
          const d = this.desc(e.obj);
          return { c: `$idx(${this.expr(e.obj).c},${this.expr(e.key).c}${d ? ',' + JSON.stringify(d) : ''})` };
        }
        case 'call': case 'mcall': return { c: `$1(${this.callRaw(e)})` };
        case 'table': return { c: this.table(e) };
        case 'un': {
          if (e.op === 'not') return { c: `(!${this.cond(e.a)})`, b: true };
          const a = this.expr(e.a).c;
          if (e.op === '-') return { c: `$unm(${a})` };
          if (e.op === '#') return { c: `$len(${a})` };
          return { c: `$bnot(${a})` };
        }
        case 'bin': return this.binary(e);
        default: err('unknown expression ' + e.k, e.line);
      }
    }

    funcExpr(f) { return this.funcBody(f.params, f.vararg, f.body, f.line); }

    cond(e) {
      const r = this.expr(e);
      return r.b ? r.c : `$t(${r.c})`;
    }

    binary(e) {
      const op = e.op;
      if (op === 'and' || op === 'or') {
        const A = this.expr(e.a), B = this.expr(e.b);
        if (A.b) return { c: `(${A.c}${op === 'and' ? '&&' : '||'}${B.c})`, b: !!B.b };
        const t = this.temp();
        if (op === 'and') return { c: `((${t}=${A.c})===undefined||${t}===false?${t}:${B.c})` };
        return { c: `((${t}=${A.c})!==undefined&&${t}!==false?${t}:${B.c})` };
      }
      if (op === '==' || op === '~=') {
        const A = this.expr(e.a).c, B = this.expr(e.b).c;
        if (LITERAL.has(e.a.k) || LITERAL.has(e.b.k)) return { c: `(${A}${op === '==' ? '===' : '!=='}${B})`, b: true };
        return { c: op === '==' ? `$eq(${A},${B})` : `(!$eq(${A},${B}))`, b: true };
      }
      if (CMP[op]) {
        if (e.a.k === 'num' && e.b.k === 'num') {
          const x = e.a.v, y = e.b.v;
          return { c: String(op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : x >= y), b: true };
        }
        return { c: `${CMP[op]}(${this.expr(e.a).c},${this.expr(e.b).c})`, b: true };
      }
      // constant folding
      if (e.a.k === 'num' && e.b.k === 'num' && FOLD.has(op)) {
        const x = e.a.v, y = e.b.v;
        let v;
        switch (op) {
          case '+': v = x + y; break;
          case '-': v = x - y; break;
          case '*': v = x * y; break;
          case '/': v = x / y; break;
          case '^': v = Math.pow(x, y); break;
          case '%': if (y !== 0) { v = x % y; if (v !== 0 && (v < 0) !== (y < 0)) v += y; } break;
          case '//': if (y !== 0) v = Math.floor(x / y); break;
        }
        if (v !== undefined) return { c: numLit(v) };
      }
      if (op === '..' && (e.a.k === 'str' || e.a.k === 'num') && (e.b.k === 'str' || e.b.k === 'num')) {
        const s = (e.a.k === 'str' ? e.a.v : R64.Lua.n2s(e.a.v)) + (e.b.k === 'str' ? e.b.v : R64.Lua.n2s(e.b.v));
        return { c: JSON.stringify(s) };
      }
      return { c: `${ARITH[op]}(${this.expr(e.a).c},${this.expr(e.b).c})` };
    }

    // Unadjusted call: may return a Multi
    callRaw(e) {
      if (e.k === 'mcall') {
        const t = this.temp();
        const d = this.desc(e.obj);
        const args = this.argList(e.args);
        return `(${t}=${this.expr(e.obj).c},$c($idx(${t},${JSON.stringify(e.name)}${d ? ',' + JSON.stringify(d) : ''}),${JSON.stringify("method '" + e.name + "'")})(${t}${args ? ',' + args : ''}))`;
      }
      const d = this.desc(e.fn);
      return `$c(${this.expr(e.fn).c}${d ? ',' + JSON.stringify(d) : ''})(${this.argList(e.args)})`;
    }

    argList(args) {
      return args.map((a, i) => {
        if (i === args.length - 1 && isMulti(a)) return a.k === 'vararg' ? '...$va' : `...$mr(${this.callRaw(a)})`;
        return this.expr(a).c;
      }).join(',');
    }

    table(e) {
      const pos = [], kv = [];
      e.items.forEach((it, i) => {
        if (it.type === 'pos') {
          if (i === e.items.length - 1 && isMulti(it.v)) pos.push(it.v.k === 'vararg' ? '...$va' : `...$mr(${this.callRaw(it.v)})`);
          else pos.push(this.expr(it.v).c);
        } else kv.push(this.expr(it.key).c, this.expr(it.v).c);
      });
      if (!pos.length && !kv.length) return '$tn()';
      if (!kv.length) return `$tn([${pos.join(',')}])`;
      return `$tn(${pos.length ? '[' + pos.join(',') + ']' : 'null'},[${kv.join(',')}])`;
    }

    // Description of an expression for error messages
    desc(e) {
      if (e.k === 'name') return (this.resolve(e.name) ? 'local' : 'global') + ` '${e.name}'`;
      if (e.k === 'index' && e.key.k === 'str') return `field '${e.key.v}'`;
      if (e.k === 'mcall') return `method '${e.name}'`;
      return null;
    }
  }

  function collectGotos(st, name, out) {
    if (!st) return;
    if (st.k === 'goto') { if (st.label === name) out.push(st); return; }
    const blocks = [];
    if (st.body) blocks.push(st.body);
    if (st.conds) st.conds.forEach(c => blocks.push(c.body));
    if (st.els) blocks.push(st.els);
    for (const b of blocks) {
      if (b.some(s => s.k === 'label' && s.name === name)) continue; // the inner label hides it
      for (const s of b) collectGotos(s, name, out);
    }
  }

  const PRELUDE = '"use strict";const $S=$R.S,$cpu=$R.cpu,$E=$R.EMPTY,$1=$R.first,$mr=$R.mr,$mk=$R.mk,$t=$R.truthy,' +
    '$c=$R.call,$idx=$R.idx,$si=$R.setidx,$tn=$R.newTable,$add=$R.add,$sub=$R.sub,$mul=$R.mul,$div=$R.div,$mod=$R.mod,' +
    '$idiv=$R.idiv,$pow=$R.pow,$unm=$R.unm,$band=$R.band,$bor=$R.bor,$bxor=$R.bxor,$shl=$R.shl,$shr=$R.shr,$bnot=$R.bnot,' +
    '$cat=$R.cat,$len=$R.len,$eq=$R.eq,$lt=$R.lt,$le=$R.le,$gt=$R.gt,$ge=$R.ge,$fornum=$R.fornum,$iter=$R.iter,' +
    '$rterr=$R.rterr,$Gg=$R.gg,$Gs=$R.gs;\n';

  // Lua -> JS text (body of a factory that receives $R and returns the main function)
  function compileToJS(src) {
    const ast = R64.parse(src);
    const g = new Gen();
    const fn = g.chunk(ast);
    return PRELUDE + 'return ' + fn + ';';
  }

  // Creates (and caches in the runtime) the $R environment seen by the generated code.
  function envFor(rt) {
    if (rt.env) return rt.env;
    const L = R64.Lua, G = rt.G, Gh = G.h;
    rt.env = Object.assign({}, L.HELPERS, {
      gg(k) { const v = Gh.get(k); return v !== undefined || G.mt === undefined ? v : L.HELPERS.idxMeta(G, k); },
      gs(k, v) {
        if (G.mt !== undefined) { L.setidx(G, k, v); return; }
        if (v === undefined) Gh.delete(k); else Gh.set(k, v);
      },
    });
    return rt.env;
  }
  function instantiate(rt, js) {
    // eslint-disable-next-line no-new-func
    const factory = new Function('$R', js);
    return factory(envFor(rt));
  }

  R64.Lua = R64.Lua || {};
  R64.Lua.compileToJS = compileToJS;
  R64.Lua.instantiate = instantiate;
  R64.Lua.loadString = function (rt, src) { return instantiate(rt, compileToJS(src)); };

  // ---------------------------------------------------------- cartridges
  function parseMeta(src) {
    const meta = {};
    const re = /^[ \t]*--[ \t]*(title|author|fps|res|colors)[ \t]*:[ \t]*(.+?)[ \t]*$/gim;
    let m;
    while ((m = re.exec(src))) {
      const k = m[1].toLowerCase();
      if (meta[k] === undefined) meta[k] = m[2];
    }
    return meta;
  }
  R64.parseMeta = parseMeta;

  // ---------------------------------------------------------- libraries (-- include: name)
  // A line "-- include: physics" is replaced, when the cartridge is built, with
  //   local physics = (function(...) <lib/physics.lua on a single line> end)()
  // The library stays on ONE line so the game's line numbers do not change. To do that, comments are
  // removed, line breaks become spaces (they mean nothing in Lua) and long strings [[...]] become quoted
  // strings. The ROM stores the program already assembled.
  function oneLine(s, name) {
    const n = s.length;
    let out = '', i = 0, line = 1;
    const longLevel = (j) => {            // [[ or [==[ at j: returns the number of '=' (or -1)
      if (s[j] !== '[') return -1;
      let k = j + 1, l = 0;
      while (s[k] === '=') { k++; l++; }
      return s[k] === '[' ? l : -1;
    };
    const closeLong = (from, l, what) => {
      const end = s.indexOf(']' + '='.repeat(l) + ']', from);
      if (end < 0) throw new R64.CompileError(`${name}.lua: unfinished ${what} (line ${line})`, 0, 0);
      for (let k = from; k < end; k++) if (s[k] === '\n') line++;
      return end;
    };
    while (i < n) {
      const c = s[i];
      if (c === '-' && s[i + 1] === '-') {
        const l = longLevel(i + 2);
        if (l >= 0) i = closeLong(i, l, 'long comment') + l + 2;
        else while (i < n && s[i] !== '\n') i++;
        out += ' ';
      } else if (c === '"' || c === "'") {
        out += c; i++;
        while (i < n && s[i] !== c) {
          if (s[i] === '\\') {
            out += '\\'; i++;
            if (s[i] === '\r') { i++; if (s[i] === '\n') i++; out += 'n'; line++; continue; }   // \ + newline = newline
            if (s[i] === '\n') { i++; out += 'n'; line++; continue; }
          } else if (s[i] === '\n') throw new R64.CompileError(`${name}.lua: unfinished string (line ${line})`, 0, 0);
          if (i < n) out += s[i++];
        }
        out += c; i++;
      } else if (c === '[' && longLevel(i) >= 0) {
        const l = longLevel(i);
        const end = closeLong(i, l, 'long string');
        const body = s.slice(i + l + 2, end).replace(/^\r?\n/, '');
        out += '"' + body.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n') + '"';
        i = end + l + 2;
      } else if (c === '\n' || c === '\r') {
        if (c === '\n') line++;
        out += ' '; i++;
      } else { out += c; i++; }
    }
    return out;
  }

  // Backward compatibility: Spanish library names from v0.2 (do not use in new code).
  // "-- include: fisica" loads lib/physics.lua but still binds the local variable `fisica`.
  const LIB_ALIASES = { fisica: 'physics' };
  R64.LIB_ALIASES = LIB_ALIASES;

  // libs: {name: text} or a function name -> text (or null if it does not exist)
  R64.include = function (src, libs) {
    const re = /^[ \t]*--[ \t]*include[ \t]*:[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*(\r?)$/i;
    if (!/^[ \t]*--[ \t]*include[ \t]*:/im.test(src)) return src;
    const lookup = (n) => (typeof libs === 'function' ? libs(n) : libs && Object.prototype.hasOwnProperty.call(libs, n) ? libs[n] : undefined);
    const lines = src.split('\n');
    const seen = new Set();
    for (let k = 0; k < lines.length; k++) {
      if (!/^[ \t]*--[ \t]*include[ \t]*:/i.test(lines[k])) continue;
      const m = re.exec(lines[k]);
      if (!m) throw new R64.CompileError("'-- include:' expects the name of a library, for example: -- include: physics", k + 1, 0);
      const name = m[1];
      if (seen.has(name)) throw new R64.CompileError(`library '${name}' is included twice`, k + 1, 0);
      seen.add(name);
      let text = lookup(name);
      if (text == null && LIB_ALIASES[name]) text = lookup(LIB_ALIASES[name]);
      if (text == null) throw new R64.CompileError(`library '${name}' not found (lib/${name}.lua)`, k + 1, 0);
      try { R64.parse(text); } catch (e) {
        throw new R64.CompileError(`in library ${name}.lua, line ${e.line}: ${e.message}`, k + 1, 0);
      }
      lines[k] = `local ${name} = (function(...) ${oneLine(text, name)} end)()${m[2]}`;
    }
    return lines.join('\n');
  };

  // Compiles a Lua program into an in-memory cartridge (what a .r64 ROM contains).
  R64.compile = function (src, opts) {
    opts = opts || {};
    src = R64.include(src, opts.libs);
    const meta = parseMeta(src);
    let w = R64.SCREEN_W, h = R64.SCREEN_H;
    if (meta.res) {
      const m = /^(\d+)\s*[xX×]\s*(\d+)$/.exec(meta.res);
      if (!m) throw new R64.CompileError(`invalid resolution '${meta.res}' (use for example 640x480)`, 1, 0);
      w = parseInt(m[1], 10); h = parseInt(m[2], 10);
      if (w < 64 || h < 64 || w > R64.MAX_W || h > R64.MAX_H) {
        throw new R64.CompileError(`resolution out of range: ${w}x${h} (minimum 64x64, maximum ${R64.MAX_W}x${R64.MAX_H})`, 1, 0);
      }
    }
    // color mode: "-- colors: palette" (palette indices 0-63, like cartridges v2-v4) or rgba (0xRRGGBBAA, the default).
    // opts.colors (the version of a ROM being loaded) wins over the source.
    let colors = 'rgba';
    if (meta.colors !== undefined) {
      if (meta.colors !== 'palette' && meta.colors !== 'rgba') {
        const k = src.search(/^[ \t]*--[ \t]*colors[ \t]*:/im);
        throw new R64.CompileError(`invalid colors '${meta.colors}' (use palette or rgba)`, src.slice(0, k).split('\n').length, 0);
      }
      colors = meta.colors;
    }
    if (opts.colors) colors = opts.colors === 'rgba' ? 'rgba' : 'palette';
    const js = compileToJS(src);
    try { new Function('$R', js); } catch (e) { // eslint-disable-line no-new-func
      throw new R64.CompileError('internal compiler error: ' + e.message, 0, 0);
    }
    let images = opts.images || [];
    const models = opts.models || [], sounds = opts.sounds || [];
    try {
      R64.checkSounds(sounds);
      R64.checkImages(images);
      images = images.map(im => R64.imageFor(im, colors));   // palette: quantized; rgba: kept as RGBA
      R64.checkModels(models, images);
    } catch (e) { throw new R64.CompileError(e.message, 0, 0); }
    return {
      colors,
      images,
      models,
      sounds,
      title: opts.title || meta.title || 'Untitled',
      author: opts.author || meta.author || '',
      fps: parseInt(meta.fps, 10) === 30 ? 30 : 60,
      w, h,
      src,
      js,
    };
  };
})();
