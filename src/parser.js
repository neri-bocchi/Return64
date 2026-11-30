// Return64 - Lua 5.3 lexer and parser -> AST.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});

  const KEYWORDS = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'goto', 'if', 'in',
    'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while']);
  R64.LUA_KEYWORDS = KEYWORDS;

  function err(msg, line) { throw new R64.CompileError(msg, line, 0); }

  const isDigit = c => c >= 48 && c <= 57;
  const isHex = c => isDigit(c) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70);
  const isAlpha = c => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95;
  const isAlnum = c => isAlpha(c) || isDigit(c);

  // ------------------------------------------------------------ lexer
  function lex(src) {
    const toks = [];
    let i = 0, line = 1;
    const n = src.length;
    const push = (t, v, ln) => toks.push({ t, v, line: ln || line });

    // Long bracket level: [[ -> 0, [==[ -> 2 ; -1 if it is not a long bracket
    function longLevel(p) {
      if (src[p] !== '[') return -1;
      let q = p + 1, lv = 0;
      while (src[q] === '=') { q++; lv++; }
      return src[q] === '[' ? lv : -1;
    }
    function readLong(p, lv, what) {
      // p points to the first '['
      const startLine = line;
      p += lv + 2;
      if (src[p] === '\r') { p++; if (src[p] === '\n') p++; line++; } else if (src[p] === '\n') { p++; if (src[p] === '\r') p++; line++; }
      const close = ']' + '='.repeat(lv) + ']';
      let out = '';
      for (;;) {
        const k = src.indexOf(close, p);
        if (k < 0) err(`unfinished ${what} (starts at line ${startLine})`, startLine);
        const chunk = src.slice(p, k);
        for (let j = 0; j < chunk.length; j++) if (chunk.charCodeAt(j) === 10) line++;
        out += chunk;
        return { s: out, end: k + close.length };
      }
    }

    while (i < n) {
      const c = src.charCodeAt(i);
      if (c === 10) { line++; i++; continue; }
      if (c === 32 || c === 9 || c === 13 || c === 11 || c === 12) { i++; continue; }
      // comments
      if (c === 45 && src.charCodeAt(i + 1) === 45) {
        const lv = longLevel(i + 2);
        if (lv >= 0) { i = readLong(i + 2, lv, 'long comment').end; continue; }
        while (i < n && src.charCodeAt(i) !== 10) i++;
        continue;
      }
      const ln = line;
      // names and keywords
      if (isAlpha(c)) {
        let j = i + 1;
        while (j < n && isAlnum(src.charCodeAt(j))) j++;
        const w = src.slice(i, j);
        if (KEYWORDS.has(w)) push(w, w); else push('name', w);
        i = j;
        continue;
      }
      // numbers
      if (isDigit(c) || (c === 46 && isDigit(src.charCodeAt(i + 1)))) {
        let j = i, v;
        if (c === 48 && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
          j = i + 2;
          let mant = 0, any = false, exp = 0;
          while (j < n && isHex(src.charCodeAt(j))) { mant = mant * 16 + parseInt(src[j], 16); j++; any = true; }
          if (src[j] === '.') { j++; while (j < n && isHex(src.charCodeAt(j))) { mant = mant * 16 + parseInt(src[j], 16); exp -= 4; j++; any = true; } }
          if (!any) err('malformed hexadecimal number', ln);
          if (src[j] === 'p' || src[j] === 'P') {
            j++;
            let sg = 1;
            if (src[j] === '+' || src[j] === '-') { if (src[j] === '-') sg = -1; j++; }
            const s0 = j;
            while (j < n && isDigit(src.charCodeAt(j))) j++;
            if (s0 === j) err('malformed hexadecimal number', ln);
            exp += sg * parseInt(src.slice(s0, j), 10);
          }
          v = mant * Math.pow(2, exp);
          // large hexadecimal integers wrap around in Lua (64 bits); here they are limited to 2^53
        } else {
          while (j < n && isDigit(src.charCodeAt(j))) j++;
          if (src[j] === '.') { j++; while (j < n && isDigit(src.charCodeAt(j))) j++; }
          if (src[j] === 'e' || src[j] === 'E') {
            let k = j + 1;
            if (src[k] === '+' || src[k] === '-') k++;
            if (!isDigit(src.charCodeAt(k))) err('malformed number near ' + src.slice(i, k + 1), ln);
            while (k < n && isDigit(src.charCodeAt(k))) k++;
            j = k;
          }
          v = parseFloat(src.slice(i, j));
        }
        if (j < n && (isAlnum(src.charCodeAt(j)) || src[j] === '.')) err(`malformed number near '${src.slice(i, j + 1)}'`, ln);
        push('num', v, ln);
        i = j;
        continue;
      }
      // strings
      if (c === 34 || c === 39) {
        const q = src[i];
        let j = i + 1, out = '';
        for (;;) {
          if (j >= n) err('unfinished string', ln);
          const ch = src[j];
          if (ch === q) { j++; break; }
          if (ch === '\n') err('unfinished string', ln);
          if (ch !== '\\') { out += ch; j++; continue; }
          j++;
          const e = src[j];
          switch (e) {
            case 'n': out += '\n'; j++; break;
            case 't': out += '\t'; j++; break;
            case 'r': out += '\r'; j++; break;
            case 'a': out += '\x07'; j++; break;
            case 'b': out += '\b'; j++; break;
            case 'f': out += '\f'; j++; break;
            case 'v': out += '\v'; j++; break;
            case '\\': out += '\\'; j++; break;
            case '"': out += '"'; j++; break;
            case "'": out += "'"; j++; break;
            case '\n': out += '\n'; line++; j++; break;
            case 'x': {
              const h = src.slice(j + 1, j + 3);
              if (!/^[0-9a-fA-F]{2}$/.test(h)) err('invalid escape \\x', line);
              out += String.fromCharCode(parseInt(h, 16)); j += 3; break;
            }
            case 'z': {
              j++;
              while (j < n && /\s/.test(src[j])) { if (src[j] === '\n') line++; j++; }
              break;
            }
            case 'u': {
              const m = /^\{([0-9a-fA-F]+)\}/.exec(src.slice(j + 1, j + 12));
              if (!m) err('invalid escape \\u', line);
              const cp = parseInt(m[1], 16);
              if (cp > 0x10ffff) err('escape \\u out of range', line);
              out += String.fromCodePoint(cp); j += 1 + m[0].length; break;
            }
            default: {
              if (e !== undefined && isDigit(e.charCodeAt(0))) {
                let k = j, d = '';
                while (k < j + 3 && isDigit(src.charCodeAt(k))) d += src[k++];
                const v = parseInt(d, 10);
                if (v > 255) err('decimal escape too large', line);
                out += String.fromCharCode(v); j = k; break;
              }
              err(`invalid escape sequence '\\${e === undefined ? '' : e}' in string`, line);
            }
          }
        }
        push('str', out, ln);
        i = j;
        continue;
      }
      // long bracket as a string
      if (c === 91) {
        const lv = longLevel(i);
        if (lv >= 0) { const r = readLong(i, lv, 'long string'); push('str', r.s, ln); i = r.end; continue; }
      }
      // operators
      const three = src.substr(i, 3);
      if (three === '...') { push('...', '...'); i += 3; continue; }
      const two = src.substr(i, 2);
      if (['==', '~=', '<=', '>=', '//', '::', '<<', '>>', '..'].includes(two)) { push(two, two); i += 2; continue; }
      const one = src[i];
      if ('+-*/%^#&~|<>=(){}[];:,.'.includes(one)) { push(one, one); i++; continue; }
      if (two === '!=') err("'!=' does not exist in Lua: use '~='", ln);
      err(`unexpected character '${one}'`, ln);
    }
    toks.push({ t: 'eof', v: '<eof>', line });
    return toks;
  }

  // ------------------------------------------------------------ parser
  // priorities [left, right] as in lparser.c
  const BINPRI = {
    'or': [1, 1], 'and': [2, 2],
    '<': [3, 3], '>': [3, 3], '<=': [3, 3], '>=': [3, 3], '~=': [3, 3], '==': [3, 3],
    '|': [4, 4], '~': [5, 5], '&': [6, 6], '<<': [7, 7], '>>': [7, 7],
    '..': [9, 8], '+': [10, 10], '-': [10, 10],
    '*': [11, 11], '/': [11, 11], '//': [11, 11], '%': [11, 11],
    '^': [14, 13],
  };
  const UNARY_PRI = 12;
  const BLOCK_END = new Set(['else', 'elseif', 'end', 'until', 'eof']);

  function parse(src) {
    const toks = lex(src);
    let p = 0;
    let fnStack = [{ vararg: true }];

    const peek = () => toks[p];
    const next = () => toks[p++];
    const check = t => toks[p].t === t;
    const accept = t => { if (toks[p].t === t) { p++; return true; } return false; };
    const tokDesc = tk => tk.t === 'eof' ? '<end of file>' : tk.t === 'str' ? `'"${tk.v.slice(0, 20)}"'` : `'${tk.v}'`;
    function expect(t, what, openTok) {
      if (toks[p].t === t) return toks[p++];
      const tk = toks[p];
      let m = `'${t}' expected`;
      if (what) m += ` ${what}`;
      if (openTok && openTok.line !== tk.line) m += ` (to close '${openTok.v}' at line ${openTok.line})`;
      err(m + ` near ${tokDesc(tk)}`, tk.line);
    }
    function name() {
      const tk = toks[p];
      if (tk.t !== 'name') err(`name expected near ${tokDesc(tk)}`, tk.line);
      p++;
      return tk.v;
    }

    function block() {
      const body = [];
      for (;;) {
        const tk = peek();
        if (BLOCK_END.has(tk.t)) break;
        if (tk.t === 'return') {
          next();
          let exprs = [];
          if (!BLOCK_END.has(peek().t) && !check(';')) exprs = exprList();
          accept(';');
          body.push({ k: 'return', exprs, line: tk.line });
          if (!BLOCK_END.has(peek().t)) err(`'return' must be the last statement of the block (near ${tokDesc(peek())})`, peek().line);
          break;
        }
        const st = statement();
        if (st) body.push(st);
      }
      return body;
    }

    function statement() {
      const tk = peek();
      const line = tk.line;
      switch (tk.t) {
        case ';': next(); return null;
        case 'if': {
          next();
          const conds = [];
          const cond = expr();
          expect('then', "after the 'if' condition");
          conds.push({ cond, body: block(), line });
          let els = null;
          for (;;) {
            if (check('elseif')) {
              const l2 = next().line;
              const c2 = expr();
              expect('then', "after the 'elseif' condition");
              conds.push({ cond: c2, body: block(), line: l2 });
            } else if (accept('else')) { els = block(); expect('end', '', tk); break; } else { expect('end', '', tk); break; }
          }
          return { k: 'if', conds, els, line };
        }
        case 'while': {
          next();
          const cond = expr();
          expect('do', "after the 'while' condition");
          const body = block();
          expect('end', '', tk);
          return { k: 'while', cond, body, line };
        }
        case 'do': {
          next();
          const body = block();
          expect('end', '', tk);
          return { k: 'do', body, line };
        }
        case 'for': {
          next();
          const n1 = name();
          if (accept('=')) {
            const start = expr();
            expect(',', "in numeric 'for'");
            const limit = expr();
            const step = accept(',') ? expr() : null;
            expect('do', "in 'for'");
            const body = block();
            expect('end', '', tk);
            return { k: 'fornum', name: n1, start, limit, step, body, line };
          }
          const names = [n1];
          while (accept(',')) names.push(name());
          expect('in', "in 'for' (or '=' for a numeric for)");
          const exprs = exprList();
          expect('do', "in 'for'");
          const body = block();
          expect('end', '', tk);
          return { k: 'forin', names, exprs, body, line };
        }
        case 'repeat': {
          next();
          const body = block();
          expect('until', '', tk);
          const cond = expr();
          return { k: 'repeat', body, cond, line };
        }
        case 'function': {
          next();
          // funcname: Name {'.' Name} [':' Name]
          let target = { k: 'name', name: name(), line };
          let isMethod = false;
          let fname = target.name;
          while (check('.') || check(':')) {
            const sep = next().t;
            const nm = name();
            fname += sep + nm;
            target = { k: 'index', obj: target, key: { k: 'str', v: nm }, line };
            if (sep === ':') { isMethod = true; break; }
          }
          const func = funcBody(line, isMethod, fname);
          return { k: 'assign', targets: [target], exprs: [func], line };
        }
        case 'local': {
          next();
          if (accept('function')) {
            const nm = name();
            const func = funcBody(line, false, nm);
            return { k: 'localfunction', name: nm, func, line };
          }
          const names = [];
          do {
            const nm = name();
            let attrib = null;
            if (accept('<')) {
              attrib = name();
              expect('>', 'after the attribute');
              if (attrib !== 'const' && attrib !== 'close') err(`unknown attribute '${attrib}'`, line);
              if (attrib === 'close') err("the '<close>' attribute is not supported", line);
            }
            names.push({ name: nm, attrib });
          } while (accept(','));
          const exprs = accept('=') ? exprList() : [];
          return { k: 'local', names, exprs, line };
        }
        case '::': {
          next();
          const nm = name();
          expect('::', 'to close the label');
          return { k: 'label', name: nm, line };
        }
        case 'break': next(); return { k: 'break', line };
        case 'goto': next(); return { k: 'goto', label: name(), line };
        default: {
          const e = suffixed();
          if (check('=') || check(',')) {
            const targets = [e];
            while (accept(',')) targets.push(suffixed());
            for (const t of targets) if (t.k !== 'name' && t.k !== 'index') err('cannot assign to that expression', line);
            expect('=', 'in the assignment');
            const exprs = exprList();
            return { k: 'assign', targets, exprs, line };
          }
          if (e.k !== 'call' && e.k !== 'mcall') {
            const tk2 = peek();
            if (['+', '-', '*', '/'].includes(tk2.t) && toks[p + 1] && toks[p + 1].t === '=') err(`'${tk2.t}=' does not exist in Lua: write x = x ${tk2.t} ...`, tk2.line);
            err(`syntax error near ${tokDesc(tk2)}` + (e.k === 'name' ? ` (missing '=' after '${e.name}'?)` : ''), tk2.line);
          }
          return { k: 'callstat', call: e, line };
        }
      }
    }

    function funcBody(line, isMethod, fname) {
      const params = [];
      let vararg = false;
      if (isMethod) params.push('self');
      expect('(', 'for the function parameters');
      if (!check(')')) {
        do {
          if (accept('...')) { vararg = true; break; }
          params.push(name());
        } while (accept(','));
      }
      expect(')', 'to close the parameters');
      fnStack.push({ vararg });
      const body = block();
      fnStack.pop();
      expect('end', '', { v: 'function', line });
      return { k: 'func', params, vararg, body, line, name: fname || null };
    }

    function exprList() {
      const list = [expr()];
      while (accept(',')) list.push(expr());
      return list;
    }

    function expr(limit) {
      limit = limit || 0;
      let e;
      const tk = peek();
      if (tk.t === 'not' || tk.t === '-' || tk.t === '#' || tk.t === '~') {
        next();
        const a = expr(UNARY_PRI);
        if (tk.t === '-' && a.k === 'num') e = { k: 'num', v: -a.v, line: tk.line };
        else e = { k: 'un', op: tk.t, a, line: tk.line };
      } else e = simple();
      for (;;) {
        const op = peek().t;
        const pri = BINPRI[op];
        if (!pri || pri[0] <= limit) break;
        const ln = next().line;
        const b = expr(pri[1]);
        e = { k: 'bin', op, a: e, b, line: ln };
      }
      return e;
    }

    function simple() {
      const tk = peek();
      switch (tk.t) {
        case 'num': next(); return { k: 'num', v: tk.v, line: tk.line };
        case 'str': next(); return { k: 'str', v: tk.v, line: tk.line };
        case 'nil': next(); return { k: 'nil', line: tk.line };
        case 'true': next(); return { k: 'true', line: tk.line };
        case 'false': next(); return { k: 'false', line: tk.line };
        case '...': {
          next();
          if (!fnStack[fnStack.length - 1].vararg) err("cannot use '...' outside a vararg function", tk.line);
          return { k: 'vararg', line: tk.line };
        }
        case '{': return table();
        case 'function': next(); return funcBody(tk.line, false, null);
        default: return suffixed();
      }
    }

    function primary() {
      const tk = peek();
      if (tk.t === 'name') { next(); return { k: 'name', name: tk.v, line: tk.line }; }
      if (tk.t === '(') {
        next();
        const e = expr();
        expect(')', '', tk);
        return { k: 'paren', e, line: tk.line };
      }
      if (tk.t === 'eof') err('unexpected end of file (something missing?)', tk.line);
      err(`unexpected expression near ${tokDesc(tk)}`, tk.line);
    }

    function suffixed() {
      let e = primary();
      for (;;) {
        const tk = peek();
        switch (tk.t) {
          case '.': next(); e = { k: 'index', obj: e, key: { k: 'str', v: name(), line: tk.line }, line: tk.line }; break;
          case '[': {
            next();
            const key = expr();
            expect(']', '', tk);
            e = { k: 'index', obj: e, key, line: tk.line };
            break;
          }
          case ':': {
            next();
            const nm = name();
            e = { k: 'mcall', obj: e, name: nm, args: callArgs(), line: tk.line };
            break;
          }
          case '(': case 'str': case '{':
            e = { k: 'call', fn: e, args: callArgs(), line: tk.line };
            break;
          default:
            return e;
        }
      }
    }

    function callArgs() {
      const tk = peek();
      if (tk.t === 'str') { next(); return [{ k: 'str', v: tk.v, line: tk.line }]; }
      if (tk.t === '{') return [table()];
      if (tk.t !== '(') err(`function arguments expected near ${tokDesc(tk)}`, tk.line);
      next();
      if (accept(')')) return [];
      const args = exprList();
      expect(')', 'to close the call', tk);
      return args;
    }

    function table() {
      const open = expect('{');
      const items = [];
      while (!check('}')) {
        if (check('[')) {
          const tk = next();
          const key = expr();
          expect(']', '', tk);
          expect('=', 'in the table field');
          items.push({ type: 'key', key, v: expr() });
        } else if (check('name') && toks[p + 1].t === '=') {
          const nm = next().v;
          next();
          items.push({ type: 'key', key: { k: 'str', v: nm }, v: expr() });
        } else {
          items.push({ type: 'pos', v: expr() });
        }
        if (!accept(',') && !accept(';')) break;
      }
      expect('}', 'to close the table', open);
      return { k: 'table', items, line: open.line };
    }

    const body = block();
    if (!check('eof')) {
      const tk = peek();
      err(`unexpected '${tk.v}'` + (tk.t === 'end' ? " (one 'end' too many)" : ''), tk.line);
    }
    return { k: 'chunk', body, vararg: true };
  }

  R64.lex = lex;
  R64.parse = parse;
})();
