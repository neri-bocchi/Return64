// Return64 - tests of the language (Lua), ROM, runtime, GPU and examples. Run with: node test/run.js
const fs = require('fs');
const path = require('path');
const R64 = require('../src/index.js');
const { decodePNG, encodePNG, loadImageDir } = require('../cli/png.js');
const exDir = path.join(__dirname, '..', 'examples');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; } catch (e) { fail++; console.log('FAIL ' + name + '\n   ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n   ') : e)); }
}
function eq(a, b, msg) {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error((msg || '') + ` expected ${B} got ${A}`);
}

// Runs a program and returns the lines printed with print()
function run(src, frames) {
  const logs = [];
  const rom = R64.decodeROM(R64.encodeROM(R64.compile(src)));
  const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
  m.load(rom);
  if (frames && !m.error) m.runFrames(frames);
  if (m.error) throw m.error;
  return logs;
}
function out(src) { return run(src).join('|'); }
function compileErr(src, re) {
  try { R64.compile(src); } catch (e) {
    if (!(e instanceof R64.CompileError)) throw e;
    if (re && !re.test(e.message)) throw new Error('unexpected message: ' + e.message);
    return e;
  }
  throw new Error('a compile error was expected');
}
function runtimeErr(src, re) {
  try { run(src); } catch (e) {
    if (!(e instanceof R64.RuntimeError)) throw e;
    if (re && !re.test(e.message)) throw new Error('unexpected message: ' + e.message);
    return e;
  }
  throw new Error('a runtime error was expected');
}

// ---------- expressions ----------
check('arithmetic and precedence', () => eq(out('print(1 + 2 * 3, (1 + 2) * 3, 7 % 3, -7 % 3, 10 / 4, 7 // 2, 2 ^ 10, -2 ^ 2)'),
  '7\t9\t1\t2\t2.5\t3\t1024\t-4'));
check('concatenation and coercion', () => eq(out('print("a" .. 1 .. "b", "10" + 5, 1 .. "", 0.1 + 0.2)'), 'a1b\t15\t1\t0.3'));
check('comparisons and logic', () => eq(out('print(1 < 2, 2 <= 1, "a" < "b", 1 == 1.0, 1 ~= 2, "1" == 1, not nil, not 0, nil or 5, 3 and 4, false and 9, 0 and "yes")'),
  'true\tfalse\ttrue\ttrue\ttrue\tfalse\ttrue\tfalse\t5\t4\tfalse\tyes'));
check('bitwise operators', () => eq(out('print(3 & 5, 3 | 5, 3 ~ 5, ~0, 1 << 4, 256 >> 4)'), '1\t7\t6\t-1\t16\t16'));
check('length #', () => eq(out('print(#"hello", #{1, 2, 3}, #{})'), '5\t3\t0'));
check('numbers: hex, exponents, formatting', () => eq(out('print(0xff, 1e3, .5, 3.0, 1/3, 1/0, -1/0, 2^53)'),
  '255\t1000\t0.5\t3\t0.33333333333333\tinf\t-inf\t9007199254740992'));
check('strings: escapes and long strings', () => eq(out('print("a\\tb", #"\\n", "\\65\\x42\\u{43}", [[x\n"y"]], [==[a]]b]==])'), 'a\tb\t1\tABC\tx\n"y"\ta]]b'));
check('comments', () => eq(out('print(1) -- one\n--[[ long\nprint(2) ]] print(3)\n--[==[ ]] ]==] print(4)'), '1|3|4'));

// ---------- variables and functions ----------
check('locals and globals', () => eq(out(`
g = 1
local function f(a)
  local b = a * 2
  g = g + b
  return g
end
print(f(3), f(1), g, h)`), '7\t9\t9\tnil'));
check('block scope and shadowing', () => eq(out(`
local x = 1
do local x = 2; print(x) end
local x = x + 10
print(x)`), '2|11'));
check('multiple assignment and swap', () => eq(out(`
local a, b, c = 1, 2
a, b = b, a
local t = {}
t.x, t.y = 10, 20, 30
print(a, b, c, t.x, t.y)`), '2\t1\tnil\t10\t20'));
check('multiple returns', () => eq(out(`
local function f() return 1, 2, 3 end
local a, b = f()
local t = {f(), f()}
print(a, b, #t, (f()), select("#", f()), select(2, f()))
print(f(), "end")`), '1\t2\t4\t1\t3\t2\t3|1\tend'));
check('varargs', () => eq(out(`
local function va(...)
  local n = select("#", ...)
  local t = {...}
  return n, #t, ...
end
print(va(1, nil, 3))
print(table.pack(va()).n)`), '3\t3\t1\tnil\t3|2'));
check('closures (including the for variable)', () => eq(out(`
local function counter()
  local c = 0
  return function() c = c + 1; return c end
end
local a, b = counter(), counter()
a(); a()
local fs = {}
for i = 1, 3 do fs[i] = function() return i end end
print(a(), b(), fs[1](), fs[3]())`), '3\t1\t1\t3'));
check('recursion', () => eq(out('local function fib(n) if n < 2 then return n end return fib(n - 1) + fib(n - 2) end\nprint(fib(20))'), '6765'));
check('functions in tables and methods', () => eq(out(`
local obj = {n = 5}
function obj.double(x) return x * 2 end
function obj:add(k) return self.n + k end
print(obj.double(4), obj:add(3), obj.add(obj, 1))`), '8\t8\t6'));
check('local <const>', () => eq(out('local K <const> = 7\nprint(K * 2)'), '14'));

// ---------- control flow ----------
check('if / elseif / else', () => eq(out(`
local function k(x)
  if x < 0 then return "neg"
  elseif x == 0 then return "zero"
  else return "pos" end
end
print(k(-1), k(0), k(5))`), 'neg\tzero\tpos'));
check('while, repeat and break', () => eq(out(`
local i, s = 0, 0
while true do
  i = i + 1
  if i > 10 then break end
  s = s + i
end
local j = 0
repeat local k = j; j = j + 1 until k >= 3
print(s, j)`), '55\t4'));
check('numeric for', () => eq(out(`
local s = ""
for i = 1, 5 do s = s .. i end
for i = 10, 0, -5 do s = s .. "," .. i end
for i = 0, 1, 0.5 do s = s .. ";" .. i end
for i = 3, 1 do s = s .. "X" end
print(s)`), '12345,10,5,0;0;0.5;1'));
check('generic for: pairs, ipairs, next and function', () => eq(out(`
local s = ""
for i, v in ipairs({"a", "b", nil, "d"}) do s = s .. i .. v end
local n = 0
for k, v in pairs({x = 1, y = 2, 10, 20}) do n = n + v end
local function range(m)
  return function(_, i) if i < m then return i + 1 end end, nil, 0
end
for i in range(3) do s = s .. "/" .. i end
for k, v in next, {7} do s = s .. "#" .. k .. v end
print(s, n)`), '1a2b/1/2/3#17\t33'));
check('goto continue and backward loop', () => eq(out(`
local s = ""
for i = 1, 6 do
  if i % 2 == 0 then goto continue end
  s = s .. i
  ::continue::
end
local n = 0
::again::
n = n + 1
if n < 4 then goto again end
print(s, n)`), '135\t4'));

// ---------- tables and metatables ----------
check('tables: array and hash', () => eq(out(`
local t = {10, 20, 30, x = 1, ["with space"] = 2, [5] = 50}
t[4] = 40
print(#t, t[1], t.x, t["with space"], t[5], t[6])
t[#t] = nil
print(#t)`), '5\t10\t1\t2\t50\tnil|4'));
check('tables: keys of any type', () => eq(out(`
local k1, k2 = {}, function() end
local t = {[k1] = "table", [k2] = "function", [true] = "bool", [1.5] = "decimal"}
print(t[k1], t[k2], t[true], t[1.5], t[{}])`), 'table\tfunction\tbool\tdecimal\tnil'));
check('metatables: __index, __newindex, __call', () => eq(out(`
local base = {greeting = "hello"}
local t = setmetatable({}, {__index = base})
local log = {}
local p = setmetatable({}, {__newindex = function(t, k, v) rawset(t, k, v * 2) end, __call = function(self, x) return x + 1 end})
p.a = 5
print(t.greeting, rawget(t, "greeting"), p.a, p(9), getmetatable(t).__index == base)`), 'hello\tnil\t10\t10\ttrue'));
check('metatables: operators and __tostring', () => eq(out(`
local V = {}
V.__index = V
function V.new(x, y) return setmetatable({x = x, y = y}, V) end
V.__add = function(a, b) return V.new(a.x + b.x, a.y + b.y) end
V.__eq = function(a, b) return a.x == b.x and a.y == b.y end
V.__lt = function(a, b) return a.x < b.x end
V.__len = function(v) return 2 end
V.__tostring = function(v) return "(" .. v.x .. "," .. v.y .. ")" end
V.__concat = function(a, b) return tostring(a) .. tostring(b) end
function V:length() return math.sqrt(self.x ^ 2 + self.y ^ 2) end
local a = V.new(3, 4) + V.new(0, 0)
print(tostring(a), a:length(), a == V.new(3, 4), V.new(1, 0) < a, #a, a .. "!")`), '(3,4)\t5\ttrue\ttrue\t2\t(3,4)!'));
check('classes with inheritance', () => eq(out(`
local Animal = {}
Animal.__index = Animal
function Animal.new(name) return setmetatable({name = name}, Animal) end
function Animal:speak() return self.name .. " makes noise" end
local Dog = setmetatable({}, {__index = Animal})
Dog.__index = Dog
function Dog.new(name) local p = Animal.new(name); return setmetatable(p, Dog) end
function Dog:speak() return self.name .. " barks" end
print(Animal.new("cat"):speak(), Dog.new("rex"):speak())`), 'cat makes noise\trex barks'));

// ---------- standard library ----------
check('string: sub, upper, rep, byte, char, reverse', () => eq(out(`
local s = "Hello World"
print(s:sub(1, 4), s:sub(-5), s:upper(), ("ab"):rep(3, "-"), s:byte(1), string.char(72, 105), s:len(), ("abc"):reverse())`),
  'Hell\tWorld\tHELLO WORLD\tab-ab-ab\t72\tHi\t11\tcba'));
check('string: find and match with patterns', () => eq(out(`
print(string.find("hello world", "wor"))
print(string.find("a.b", ".", 1, true), string.find("abc", "x"))
print(string.match("key=value", "(%w+)=(%w+)"))
print(string.match("  trim  ", "^%s*(.-)%s*$") .. "|")
print(string.match("x = 42", "%d+") + 1, string.match("2024-05-06", "(%d+)-(%d+)-(%d+)"))
print(string.find("abc", "()b()"))
print(string.match("[[hello]]", "%[%[(.*)%]%]"), string.match("f(a(b)c)", "%b()"), string.find("THE (quick) fox", "%f[%a]%a+", 5))`),
  '7\t9|2\tnil|key\tvalue|trim||43\t2024\t05\t06|2\t2\t2\t3|hello\t(a(b)c)\t6\t10'));
check('string: gsub and gmatch', () => eq(out(`
print(string.gsub("hello world", "o", "0"))
print(string.gsub("hello world", "(%w+)", "<%1>"))
print(string.gsub("$name is $age", "%$(%w+)", {name = "Ana", age = 30}))
print(string.gsub("abc", "%w", function(c) return c:upper() .. "." end))
print(string.gsub("abc", "", "-"))
local words = {}
for w in string.gmatch("one two  three", "%a+") do words[#words + 1] = w end
for k, v in string.gmatch("a=1, b=2", "(%w+)=(%w+)") do words[#words + 1] = k .. v end
print(table.concat(words, ","))`),
  'hell0 w0rld\t2|<hello> <world>\t2|Ana is 30\t2|A.B.C.\t3|-a-b-c-\t4|one,two,three,a1,b2'));
check('string.format: zero padding like C (hex, prefix, precision, nan)', () => eq(out(`print(string.format("[%08X][%08x][%#08x][%05d][%+05d][%08.3d][%08.2f][%08.3f]", 255, 255, 255, -42, 42, 5, -2.5, 0/0))`),
  '[000000FF][000000ff][0x0000ff][-0042][+0042][     005][-0002.50][     nan]'));
check('string.format', () => eq(out(`print(string.format("%d|%5d|%-5d|%05d|%+d|%x|%X|%o|%5.2f|%.3s|%s|%q|%g|%g|%e|%c|%%",
  42, 7, 7, 42, 3, 255, 255, 8, 3.14159, "abcdef", nil, "a\\"b", 0.1, 1e20, 12345.678, 65))`),
  '42|    7|7    |00042|+3|ff|FF|10| 3.14|abc|nil|"a\\"b"|0.1|1e+20|1.234568e+04|A|%'));
check('table: insert, remove, concat, sort, unpack', () => eq(out(`
local t = {5, 2, 8, 1}
table.insert(t, 3)
table.insert(t, 1, 9)
print(table.concat(t, ","), table.remove(t), table.remove(t, 1), table.concat(t, ","))
table.sort(t)
print(table.concat(t, " "))
table.sort(t, function(a, b) return a > b end)
print(table.concat(t, " "), table.unpack({1, 2, 3}))
local p = {{n = "b", v = 2}, {n = "a", v = 1}}
table.sort(p, function(x, y) return x.n < y.n end)
print(p[1].n, #table.pack(1, 2), select("#", table.unpack({1, nil, 3}, 1, 3)))`),
  '9,5,2,8,1,3\t3\t9\t5,2,8,1|1 2 5 8|8 5 2 1\t1\t2\t3|a\t2\t3'));
check('math', () => eq(out(`
print(math.floor(3.7), math.ceil(3.2), math.abs(-4), math.max(1, 9, 3), math.min(4, 2), math.sqrt(16), math.huge, math.pi > 3.14)
print(math.fmod(7, 3), math.modf(3.5), math.tointeger(3.0), math.type(1), math.type(1.5), math.type("1"))
math.randomseed(42)
local a = math.random(1, 100)
math.randomseed(42)
print(a == math.random(1, 100), math.random(5) <= 5, math.random() < 1)`),
  '3\t4\t4\t9\t2\t4\tinf\ttrue|1\t3\t3\tinteger\tfloat\tnil|true\ttrue\ttrue'));
check('tostring, tonumber, type', () => eq(out(`
print(tonumber("0x10"), tonumber(" 12 "), tonumber("1e2"), tonumber("ff", 16), tonumber("z", 36), tonumber("abc"), tonumber("10", 2))
print(type(nil), type(1), type("s"), type({}), type(print), type(true), tostring(nil), tostring(false))
print(tostring({}):match("^table: 0x") ~= nil, tostring(print):match("^function: ") ~= nil)`),
  '16\t12\t100\t255\t35\tnil\t2|nil\tnumber\tstring\ttable\tfunction\tboolean\tnil\tfalse|true\ttrue'));
check('pcall, error and assert', () => eq(out(`
print(pcall(function() error("boom") end))
print(pcall(function() error({code = 7}) end) == false, select(2, pcall(function() error({code = 7}) end)).code)
print(pcall(function() local x = nil; return x.field end))
print(pcall(function(a, b) return a + b end, 2, 3))
print(pcall(error, "no position", 0))
print(select(2, pcall(assert, false, "failed")), select(2, pcall(assert, nil)))
print(xpcall(function() error("x") end, function(m) return "handled: " .. m end))`),
  'false\tmain:2: boom|true\t7|false\tmain:4: attempt to index a nil value (local \'x\')|true\t5|false\tno position|failed\tassertion failed!|false\thandled: main:8: x'));
check('load', () => eq(out('local f = load("return 1 + ...")\nprint(f(41), load("x = ") == nil)'), '42\ttrue'));

// ---------- console ----------
check('init / update / draw', () => eq(run(`
local n = 0
function init() print("init") end
function update() n = n + 1 end
function draw() if n == 3 then print("frame", frame(), "n", n) end end`, 3), ['init', 'frame\t3\tn\t3']));
check('constants and resolution', () => eq(out('print(SW, SH, WHITE, BTN_A)'), '640\t480\t4294967295\t4'));
check('per-cartridge resolution (-- res:)', () => {
  const rom = R64.decodeROM(R64.encodeROM(R64.compile('-- res: 400x300\nprint(SW, SH)')));
  eq([rom.w, rom.h], [400, 300]);
  const logs = [];
  const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
  m.load(rom);
  eq([logs[0], m.gpu.w, m.gpu.h], ['400\t300', 400, 300]);
});
check('error: invalid resolution', () => compileErr('-- res: 4000x10\n', /resolution/));
check('savedata / loaddata', () => eq(out(`
savedata("k", {a = {1, 2}, n = 3, s = "x", [10] = true})
local v = loaddata("k")
print(v.a[2], v.n, v.s, v[10], loaddata("nothing"))`), '2\t3\tx\ttrue\tnil'));
check('glProject returns multiple values', () => eq(out('glCam(0, 0, -5, 0, 0, 0)\nlocal x, y, z = glProject(0, 0, 0)\nprint(x, y, z, glProject(0, 0, -10))'), '320\t240\t5\tnil'));
check('glMkMesh and glMesh with ids from 1', () => eq(out('local id = glMkMesh({0,0,0, 1,0,0, 0,1,0, RED})\nglMesh(id)\nprint(id)'), '1'));

// ---------- errors ----------
check('error: missing end', () => { const e = compileErr('function f()\n print(1)', /'end'/); eq(e.line, 2); });
check('error: missing then', () => compileErr('if x print(1) end', /'then'/));
check('error: != suggests ~=', () => compileErr('if a != b then end', /~=/));
check('error: += suggests x = x + ...', () => compileErr('local x = 1\nx += 1', /x = x/));
check('error: break outside a loop', () => compileErr('break', /outside a loop/));
check('error: goto without a label', () => compileErr('goto nowhere', /label/));
check('error: ... outside a vararg function', () => compileErr('local function f() return ... end', /\.\.\./));
check('error: assigning to a constant', () => compileErr('local a <const> = 1\na = 2', /const variable/));
check('error: unfinished string', () => compileErr('print("hello)', /unfinished string/));
check('error: return not at the end', () => compileErr('return 1\nprint(2)', /return/));
check('error: correct line', () => { const e = compileErr('local a = 1\n\nlocal = 3'); eq(e.line, 3); });
check('runtime: arithmetic with nil and line', () => { const e = runtimeErr('local a\nlocal b = a + 1', /arithmetic on a nil value/); eq(e.line, 2); });
check('runtime: calling nil (global)', () => runtimeErr('missing()', /call a nil value \(global 'missing'\)/));
check('runtime: indexing nil (field)', () => runtimeErr('local t = {}\nprint(t.a.b)', /index a nil value \(field 'a'\)/));
check('runtime: comparing different types', () => runtimeErr('print(1 < "2")', /compare number with string/));
check('runtime: infinite loop', () => runtimeErr('while true do end', /CPU limit/));
check('runtime: pcall does not catch the CPU limit', () => runtimeErr('pcall(function() while true do end end)', /CPU limit/));
check('runtime: infinite recursion', () => runtimeErr('local function f() return 1 + f() end\nf()', /stack overflow/));
check('runtime: user error()', () => { const e = runtimeErr('\n\nerror("it broke")', /^it broke$/); eq(e.line, 3); });
check('runtime: line inside a function', () => { const e = runtimeErr('function f(x)\n  return x.y\nend\nf(nil)'); eq(e.line, 2); });

// ---------- safety of the generated code ----------
check('Lua code cannot access JavaScript', () => eq(out('print(globalThis, window, process, require, constructor, __proto__)'), 'nil\tnil\tnil\tnil\tnil\tnil'));
check('JS reserved names as Lua variables', () => eq(out('local class, new, this, var, let = 1, 2, 3, 4, 5\nprint(class + new + this + var + let)'), '15'));
check('special keys in tables', () => eq(out('local t = {}\nt.__proto__ = 1\nt.constructor = 2\nt.toString = 3\nprint(t.__proto__, t.constructor, t.toString, t.hasOwnProperty)'), '1\t2\t3\tnil'));

// ---------- ROM ----------
check('ROM: round trip', () => {
  const rom = R64.compile('-- title: Test\n-- author: Me\n-- fps: 30\nlocal a = "naïve café"\nprint(a, 3.25)');
  const r2 = R64.decodeROM(R64.encodeROM(rom));
  eq([r2.title, r2.author, r2.fps, r2.w, r2.h, r2.src], [rom.title, rom.author, 30, 640, 480, rom.src]);
});
check('ROM: checksum detects corruption', () => {
  const bytes = R64.encodeROM(R64.compile('print(1)'));
  bytes[20] ^= 0xff;
  let ok = false;
  try { R64.decodeROM(bytes); } catch (e) { ok = /checksum/.test(e.message); }
  if (!ok) throw new Error('corruption not detected');
});
check('ROM: rejects the old version', () => {
  const bytes = R64.encodeROM(R64.compile('print(1)'));
  bytes[4] = 1;
  // recompute the CRC so it reaches the version check
  const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length - 4; i++) c = crcT[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  new DataView(bytes.buffer).setUint32(bytes.length - 4, (c ^ 0xffffffff) >>> 0, true);
  let ok = false;
  try { R64.decodeROM(bytes); } catch (e) { ok = /previous version/.test(e.message); }
  if (!ok) throw new Error('the old ROM was not rejected');
});
check('ROM: base64', () => {
  const b = R64.encodeROM(R64.compile('print(1)'));
  eq(Array.from(R64.romFromBase64(R64.romToBase64(b))), Array.from(b));
});

// ---------- graphics ----------
check('gpu: default resolution 640x480', () => { const g = new R64.GPU(); eq([g.w, g.h, g.defaultScale()], [640, 480, 2]); });
check('gpu: cls and pset', () => {
  const g = new R64.GPU();
  g.cls(R64.CONSTANTS.RED);
  g.pset(5, 5, R64.CONSTANTS.WHITE);
  eq([g.pget(0, 0), g.pget(5, 5), g.pget(-1, 0)], [0xFF0000FF, 0xFFFFFFFF, 0]);
});
check('gpu: cube in front of the camera covers the center', () => {
  const g = new R64.GPU();
  g.cls(R64.CONSTANTS.BLACK); g.setCam(0, 0, -3, 0, 0, 0); g.prim('cube', R64.CONSTANTS.RED);
  if (g.pget(320, 240) === R64.CONSTANTS.BLACK) throw new Error('the center should be painted');
  if (g.pget(2, 2) !== R64.CONSTANTS.BLACK) throw new Error('the corner should be empty');
  eq(g.tris > 0 && g.tris <= 6, true, 'front faces only');
});
check('gpu: z-buffer (near hides far)', () => {
  const g = new R64.GPU();
  g.cls(0); g.setCam(0, 0, -5, 0, 0, 0); g.lighting = false;
  g.prim('cube', R64.CONSTANTS.WHITE);                                         // near, white
  g.ident(); g.move(0, 0, 3); g.size(3); g.prim('cube', R64.CONSTANTS.RED);  // far, red, drawn afterwards
  eq(g.pget(320, 240), R64.CONSTANTS.WHITE);
});
check('gpu: camera inside the object (near clipping) does not fail', () => {
  const g = new R64.GPU();
  g.cls(0); g.setCam(0, 0, 0, 0, 0, 1); g.culling = false; g.size(4); g.prim('cube', 12);
  if (g.pget(320, 240) === 0) throw new Error('the inside should be visible');
});
check('gpu: text scale 2 by default', () => {
  const g = new R64.GPU();
  g.cls(0);
  eq(g.text('AB', 0, 0, 63), 16);
});

// ---------- images ----------
// palette index -> the 0xRRGGBBFF color pget returns (the test images are palette images, stored as RGBA)
const P = (() => { const pal = R64.makePalette(); return i => pal[i * 3] * 16777216 + pal[i * 3 + 1] * 65536 + pal[i * 3 + 2] * 256 + 255; })();
function sheet() {
  // 32x16: cell 1 red with a transparent pixel at (0,0), cell 2 green
  const px = new Uint8Array(32 * 16);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 32; x++) px[y * 32 + x] = x < 16 ? 48 : 12;
  px[0] = 255;
  return { name: 'sheet', w: 32, h: 16, px };
}
check('png: encode and decode', () => {
  const rgba = new Uint8Array(3 * 2 * 4);
  rgba.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 0, 10, 20, 30, 255, 170, 85, 0, 255, 255, 255, 255, 255]);
  const p = decodePNG(encodePNG(3, 2, rgba));
  eq([p.w, p.h, Array.from(p.rgba)], [3, 2, Array.from(rgba)]);
});
check('images: file names', () => eq([R64.imageName('My Café.PNG'), R64.imageName('a/b/background-01.png')], ['my_cafe', 'background_01']));
check('images: round trip through the ROM', () => {
  const rom = R64.decodeROM(R64.encodeROM(R64.compile('print(1)', { images: [sheet()] })));
  const px = i => Array.from(rom.images[0].rgba.slice(i * 4, i * 4 + 4));
  eq([rom.images.length, rom.images[0].name, rom.images[0].w, px(0), px(1), px(20)], [1, 'sheet', 32, [0, 0, 0, 0], [255, 0, 0, 255], [0, 255, 0, 255]]);
});
check('images: limits', () => {
  let ok = false;
  try { R64.compile('', { images: [{ name: 'x', w: 2000, h: 1, px: new Uint8Array(2000) }] }); } catch (e) { ok = /maximum/.test(e.message); }
  if (!ok) throw new Error('image too large not detected');
});
check('images: corrupt ROM', () => {
  const b = R64.encodeROM(R64.compile('', { images: [sheet()] }));
  let ok = false;
  try { R64.decodeROM(b.slice(0, b.length - 10)); } catch (e) { ok = true; }
  if (!ok) throw new Error('corruption not detected');
});
function runCart(src, images) {
  const logs = [];
  const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
  m.load(R64.compile(src, { images }));
  if (!m.error) m.runFrames(1);
  if (m.error) throw m.error;
  return { m, logs };
}
check('images: image, imgsize, blit, tile, sspr, flip', () => {
  const { m, logs } = runCart(`
local h = image("sheet")
grid(h, 16)
print(h, image("nothing"), imgsize("sheet"))
function draw()
  cls(BLACK)
  blit(h, 0, 0)                  -- 0..31
  tile(h, 2, 100, 0, 3)          -- green 100..147
  tile("sheet", 1, 200, 0, 2, true)  -- red, flipped: the transparent pixel ends up on the right
  sspr(h, 16, 0, 16, 16, 300, 0, 64, 32)
end`, [sheet()]);
  const g = m.gpu;
  eq(logs, ['1	nil	32	16']);
  eq([g.pget(0, 0), g.pget(1, 0), g.pget(20, 5), g.pget(110, 40), g.pget(200, 0), g.pget(231, 0), g.pget(363, 31), g.pget(364, 31), g.pget(300, 32)],
    [0, 48, 12, 12, 48, 0, 12, 0, 0].map(P));
});
check('images: glTile billboard', () => {
  const { m } = runCart('grid("sheet", 16) function draw() cls(0) glCam(0, 0, -5, 0, 0, 0) glTile("sheet", 2, 0, 0, 0, 2) end', [sheet()]);
  eq(m.gpu.pget(320, 240), P(12));
});
check('textures: cube, repeated plane, glTriT and non-power-of-2 sizes', () => {
  // 4x4 texture: left half red, right half green
  const px = new Uint8Array(16);
  for (let i = 0; i < 16; i++) px[i] = (i % 4) < 2 ? 48 : 12;
  const tx = { name: 'tx', w: 4, h: 4, px };
  const tx3 = { name: 'tx3', w: 3, h: 3, px: new Uint8Array(9).fill(15) };
  const { m } = runCart(`
function draw()
  cls(BLACK) glLit(false) glCam(0, 0, -3, 0, 0, 0)
  glTexture("tx")
  glCube()                                   -- front face: left red, right green
  glTexture(nil)
  glPush() glMove(0, 2, 0) glCube(BLUE) glPop()  -- no texture: flat color
  glTexture("tx3")
  glTriT(-1.5,-0.9,0, 0,1,  -1.5,-0.2,0, 0,0,  -0.8,-0.9,0, 1,1)
end`, [tx, tx3]);
  const g = m.gpu;
  eq([g.pget(300, 240), g.pget(340, 240), g.pget(320, 25), g.pget(135, 350)], [48, 12, 3, 15].map(P));
});
check('textures: correct perspective on a sloped floor', () => {
  // long floor with the texture repeated: the stripes must get smaller with distance
  const px = new Uint8Array(4).fill(48); px[2] = px[3] = 63;   // 2x2: top row red, bottom white
  const { m } = runCart(`
function draw()
  cls(BLACK) glLit(false) glCam(0, 1, -1, 0, 0.5, 5)
  glTexture("p") glTexRepeat(1, 8)
  glPush() glMove(0, 0, 8) glSize(4, 1, 16) glPlane() glPop()
end`, [{ name: 'p', w: 2, h: 2, px }]);
  const g = m.gpu;
  const changes = [];
  let prev = g.pget(320, 479);
  for (let y = 478; y > 240; y--) { const c = g.pget(320, y); if (c !== prev) { changes.push(y); prev = c; } }
  if (changes.length < 4) throw new Error('too few stripes: ' + changes);
  const d1 = changes[0] - changes[1], d2 = changes[changes.length - 2] - changes[changes.length - 1];
  if (!(d1 > d2)) throw new Error('the near stripes should be taller: ' + changes);
});
check('images: clear errors', () => {
  runtimeErr('blit("nothing", 0, 0)', /no such image: 'nothing'/);
  let msg = '';
  try { runCart('grid("sheet", 16) tile("sheet", 9, 0, 0)', [sheet()]); } catch (e) { msg = e.message; }
  if (!/cell 9 out of range/.test(msg)) throw new Error('message: ' + msg);
});

// ---------- examples ----------
// compiles with the PNGs, .glb models and .wav sounds of its folder, like cli/r64.js build
function compileExample(src, dir) {
  const { models, textures } = require('../cli/models.js').loadModelDir(dir, R64);
  const images = R64.withModelImages(fs.existsSync(dir) ? loadImageDir(dir, R64) : [], models, textures);
  const sounds = require('../cli/sounds.js').loadSoundDir(dir, R64);
  return R64.compile(src, { images, models, sounds, libs: require('../cli/libs.js').libsFor(dir + '.lua') });
}
for (const f of fs.readdirSync(exDir).filter(f => f.endsWith('.lua'))) {
  check('example ' + f, () => {
    const src = fs.readFileSync(path.join(exDir, f), 'utf8');
    const m = new R64.Machine({ onLog: () => {}, onError: () => {} });
    m.load(R64.decodeROM(R64.encodeROM(compileExample(src, path.join(exDir, f.replace(/\.lua$/, ''))))));
    // simulate some input
    for (let i = 0; i < 400 && !m.error; i++) {
      m.input.keys = (i % 40 < 20 ? 1 << 1 : 1 << 0) | (i % 30 === 0 ? 1 << 4 : 0) | (i === 5 ? 1 << 8 : 0) | (i > 100 && i % 50 < 30 ? 1 << 2 : 0);
      m.step();
      if (i % 4 === 0) m.render();
    }
    if (m.error) throw m.error;
  });
}

// ---------- fonts ----------
check('custom font from a PNG and UTF-8 text', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'native', 'tests', 'source.lua'), 'utf8');
  const images = loadImageDir(path.join(exDir, '06_bounce'), R64);
  const logs = [];
  const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
  m.load(R64.decodeROM(R64.encodeROM(R64.compile(src, { images }))));
  if (m.error) throw m.error;
  eq(logs.join('\n') + '\n', fs.readFileSync(path.join(__dirname, '..', 'native', 'tests', 'source.expected'), 'utf8'));
});

// ---------- R64 CPU: v4 cartridges (R64 ASM, no source code) ----------
// test/r64/*.r64 are built with the native version: native/r64n build examples/<game>.lua -o test/r64/<game>.r64
function framesOf(rom, n) {
  const now = Date.now;
  Date.now = () => 1234567;                 // same seed for math.random
  try {
    const logs = [];
    const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
    m.load(rom);
    m.input.keys = (1 << 1) | (1 << 4);
    for (let i = 0; i < n && !m.error; i++) { m.step(); m.render(); }
    if (m.error) throw m.error;
    return Buffer.from(m.gpu.fb.buffer).toString('base64') + logs.join('|');
  } finally { Date.now = now; }
}
for (const b of ['01_hello', '05_dungeon', '06_bounce']) {
  check('R64 ASM ' + b + ' looks the same as the source code', () => {
    const bytes = new Uint8Array(fs.readFileSync(path.join(__dirname, 'r64', b + '.r64')));
    const rom = R64.decodeROM(bytes);
    if (!rom.r64 || rom.src) throw new Error('not a v4 cartridge');
    const src = fs.readFileSync(path.join(exDir, b + '.lua'), 'utf8');
    const ref = R64.decodeROM(R64.encodeROM(compileExample(src, path.join(exDir, b))));
    if (framesOf(rom, 120) !== framesOf(ref, 120)) throw new Error('the images do not match');
  });
}
check('R64 ASM: the cartridge does not reveal the code', () => {
  const t = fs.readFileSync(path.join(__dirname, 'r64', '05_dungeon.r64')).toString('latin1');
  if (/enemies|function|ZOMBIES/.test(t)) throw new Error('the code is visible');
});
check('R64 ASM: rejects tampered code', () => {
  const d = new Uint8Array(fs.readFileSync(path.join(__dirname, 'r64', '01_hello.r64')));
  const dv = new DataView(d.buffer, d.byteOffset, d.length);
  let p = 10;
  for (let k = 0; k < 2; k++) p += 2 + dv.getUint16(p, true);
  const code = d.slice(p + 4, p + 4 + dv.getUint32(p, true));
  let q = 5;
  while (code[q] & 0x80) q++; q++;
  while (code[q] & 0x80) q++; q += 5;
  while (code[q] & 0x80) q++; q++;
  new DataView(code.buffer).setUint32(q, ((0x25 << 26) | (200 << 18) | 3) >>> 0, true);   // CALL r200
  try { R64.R64VM.readProgram(code); } catch (e) { if (/invalid ROM/.test(e.message)) return; throw e; }
  throw new Error('not rejected');
});
check('R64 ASM: errors with line and name', () => {
  const m = new R64.Machine({ onLog: () => {}, onError: () => {} });
  m.load(new Uint8Array(fs.readFileSync(path.join(__dirname, 'r64', '01_hello.r64'))));
  if (m.error) throw m.error;
  m.rt.G.set('glPlane', undefined);
  m.render();
  if (!m.error || !/attempt to call a nil value \(global 'glPlane'\)/.test(m.error.message) || m.error.line !== 22) throw new Error(String(m.error));
});

// ---------- .glb models (glModel) ----------
const modDir = path.join(__dirname, '..', 'native', 'tests', 'models');
const { loadModelDir } = require('../cli/models.js');
function modelCart(src) {
  const { models, textures } = loadModelDir(modDir, R64);
  return R64.decodeROM(R64.encodeROM(R64.compile(src, { images: R64.withModelImages([], models, textures), models })));
}
check('models: conversion of the test .glb files', () => {
  const { models, textures } = loadModelDir(modDir, R64);
  eq(models.map(m => [m.name, m.nt, m.frames, !!m.uv, m.image]), [['cube', 12, 1, true, 'cube'], ['wave', 2, 16, false, '']]);
  eq(textures.map(t => t && [t.name, t.w, t.h]), [['cube', 16, 8], null]);
});
check('models: round trip through the ROM and through JSON', () => {
  const rom = modelCart('print(1)');
  eq(rom.models.map(m => m.name), ['cube', 'wave']);
  const m = rom.models[0], j = R64.modelFromJSON(JSON.parse(JSON.stringify(R64.modelToJSON(m))));
  eq([Array.from(j.pos), Array.from(j.idx), Array.from(j.cols), Array.from(j.uv)], [Array.from(m.pos), Array.from(m.idx), Array.from(m.cols), Array.from(m.uv)]);
});
check('models: glModel, own texture and animation', () => {
  const logs = [];
  const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
  m.load(modelCart(fs.readFileSync(path.join(__dirname, '..', 'native', 'tests', 'models.lua'), 'utf8')));
  if (!m.error) { m.step(); m.render(); }
  if (m.error) throw m.error;
  eq(logs.join('\n') + '\n', fs.readFileSync(path.join(__dirname, '..', 'native', 'tests', 'models.expected'), 'utf8'));
});
check('models: ROM with a broken model', () => {
  const bytes = R64.encodeROM(modelCart('print(1)'));
  const broken = bytes.slice(); broken[broken.length - 40] ^= 0xFF;
  try { R64.decodeROM(broken); } catch (e) { if (/corrupt/.test(e.message)) return; throw e; }
  throw new Error('not detected');
});
check('models: invalid .glb', () => {
  try { R64.convertGLB(new Uint8Array(20), 'x', []); } catch (e) { if (/not a \.glb file/.test(e.message)) return; throw e; }
  throw new Error('not detected');
});
check('models: baseline jpeg', () => {
  const { decodeJPEG } = require('../cli/jpeg.js');
  // hand-made 8x8 gray (128) JPEG: DQT of ones, minimal Huffman, one block with DC 0 and end of block
  const b = Buffer.from([0xFF, 0xD8,
    0xFF, 0xDB, 0, 67, 0, ...new Array(64).fill(1),
    0xFF, 0xC0, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0,
    0xFF, 0xC4, 0, 20, 0x00, 1, ...new Array(15).fill(0), 0,
    0xFF, 0xC4, 0, 20, 0x10, 1, ...new Array(15).fill(0), 0,
    0xFF, 0xDA, 0, 8, 1, 1, 0, 0, 63, 0,
    0x00, 0xFF, 0xD9]);
  const im = decodeJPEG(b);
  eq([im.w, im.h, im.rgba[0], im.rgba[1], im.rgba[2], im.rgba[3]], [8, 8, 128, 128, 128, 255]);
});

// ---------- budget control: cpuuse(), gpuuse(), warnings and strict mode ----------
function machine(src, opts) {
  const logs = [], warnings = [];
  const m = new R64.Machine(Object.assign({ onLog: s => logs.push(s), onWarn: s => warnings.push(s), onError: () => {} }, opts));
  m.load(R64.decodeROM(R64.encodeROM(R64.compile(src))));
  return { m, logs, warnings };
}
check('budget: cpuuse measures a loop and gpuuse the triangles', () => {
  const { m, logs } = machine(`
function update()
  local a = cpuuse()
  local s = 0
  for i = 1, 2000 do s = s + i end
  local d = cpuuse() - a
  print(d > 0.02 and d < 0.1)
end
function draw() cls() local g = gpuuse() for i = 1, 10 do glCube(RED) end print(math.floor((gpuuse() - g) * 100000 + 0.5)) end`);
  m.runFrames(1);
  if (m.error) throw m.error;
  eq(logs, ['true', '120']);
});
check('budget: an overrunning frame warns once per second and keeps going', () => {
  const { m, warnings } = machine('function update() local s = 0 for i = 1, 100000 do s = s + i end end');
  for (let i = 0; i < 90; i++) { m.step(); m.render(); }
  if (m.error) throw m.error;
  eq(warnings.length, 2);
  if (!/^WARNING frame \d+: CPU \d+%: the game slows down$/.test(warnings[0])) throw new Error(warnings[0]);
});
check('budget: strict mode, CPU with the line', () => {
  const { m } = machine('function update()\n  local s = 0\n  for i = 1, 100000 do s = s + i end\nend', { strict: true });
  m.runFrames(1);
  if (!m.error || m.error.line !== 3 || !/strict mode: the frame went over the CPU budget/.test(m.error.message)) throw new Error(String(m.error));
});
check('budget: strict mode, GPU', () => {
  const { m } = machine(`local mesh
function init()
  local d = {}
  for i = 1, 3000 do for _, v in ipairs({0,0,0, 1,0,0, 0,1,0, 63}) do d[#d + 1] = v end end
  mesh = glMkMesh(d)
end
function draw() for i = 1, 40 do glMesh(mesh) end end`, { strict: true });
  m.runFrames(1);
  if (!m.error || m.error.line !== 7 || !/strict mode: the frame went over the GPU budget \(102000 of 100000/.test(m.error.message)) throw new Error(String(m.error));
});

// ---------- backward compatibility: Spanish names from v0.2 ----------
check('compat: usocpu/usogpu, Spanish key names and "-- include: fisica"', () => {
  const logs = [];
  const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
  const src = `-- include: fisica
print(type(usocpu()), type(usogpu()), usocpu == cpuuse, usogpu == gpuuse, type(fisica))
function update() print(key("espacio"), key("space"), key("izquierda"), keyp("left"), key("arriba")) end`;
  m.load(R64.decodeROM(R64.encodeROM(R64.compile(src, { libs: require('../cli/libs.js').libsFor(path.join(exDir, 'x.lua')) }))));
  m.input.pressKey('espacio'); m.input.pressKey('left');
  m.runFrames(1);
  if (m.error) throw m.error;
  eq(logs, ['number\tnumber\ttrue\ttrue\ttable', 'true\ttrue\ttrue\ttrue\tfalse']);
  eq([R64.R64VM.BIOS_NUM.usocpu, R64.R64VM.BIOS_NUM.cpuuse, R64.R64VM.BIOS_NUM.usogpu, R64.R64VM.BIOS_NUM.gpuuse], [7, 7, 8, 8]);
  // the IDE passes the libraries as an object keyed by file name
  R64.compile('-- include: fisica\nprint(fisica)', { libs: { physics: 'return {}' } });
});
check('compat: glModel options alto/escala/girar', () => {
  const m = new R64.Machine({ onLog: () => {}, onError: () => {} });
  m.load(modelCart(`a = glModel("cube", {alto = 2, girar = 30})
b = glModel("cube", {height = 2, rotate = 30})
c = glModel("cube", {escala = 3})
d = glModel("cube", {scale = 3})`));
  if (m.error) throw m.error;
  const t = k => Array.from(m.gpu.meshes[m.rt.G.get(k) - 1].t);
  eq(t('a'), t('b'));
  eq(t('c'), t('d'));
  if (JSON.stringify(t('a')) === JSON.stringify(t('c'))) throw new Error('options ignored');
});

// ---------- Quake-style maps: tools/map.js + lib/bsp.lua ----------
{
  const mapTool = require('../tools/map.js');
  // a hollow room of 512 x 512 x 192 units (16 x 16 x 6 m) made of 6 brushes; "hole" leaves a leak in the ceiling
  const room = (hole) => {
    // face with 3 points ordered as in qbsp: (p0 - p1) x (p2 - p1) points outside the brush
    const side = (p0, p1, p2, c) => {
      const u = p0.map((v, i) => v - p1[i]), w = p2.map((v, i) => v - p1[i]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      if (n.reduce((acc, v, i) => acc + v * (c[i] - p1[i]), 0) > 0) [p0, p2] = [p2, p0];
      return `( ${p0.join(' ')} ) ( ${p1.join(' ')} ) ( ${p2.join(' ')} ) stone 0 0 0 1 1`;
    };
    const box = (x0, y0, z0, x1, y1, z1) => {
      const c = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
      return '{\n' + [
        side([x0, y0, z1], [x1, y0, z1], [x0, y1, z1], c), side([x0, y0, z0], [x1, y0, z0], [x0, y1, z0], c),
        side([x0, y0, z0], [x0, y1, z0], [x0, y0, z1], c), side([x1, y0, z0], [x1, y1, z0], [x1, y0, z1], c),
        side([x0, y0, z0], [x1, y0, z0], [x0, y0, z1], c), side([x0, y1, z0], [x1, y1, z0], [x0, y1, z1], c),
      ].join('\n') + '\n}';
    };
    return `{
"classname" "worldspawn"
"textures" "stone"
${box(-32, -32, -32, 544, 544, 0)}
${hole ? box(-32, -32, 192, 256, 544, 224) + box(320, -32, 192, 544, 544, 224) : box(-32, -32, 192, 544, 544, 224)}
${box(-32, -32, 0, 0, 544, 192)}
${box(512, -32, 0, 544, 544, 192)}
${box(0, -32, 0, 512, 0, 192)}
${box(0, 512, 0, 512, 544, 192)}
}
{ "classname" "info_player_start" "origin" "256 256 64" }
{ "classname" "light" "origin" "256 256 160" "light" "300" }
`;
  };
  check('map: closed room', () => {
    const r = mapTool.compile(room(false));
    eq(r.warnings, []);
    if (r.info.zones < 1 || r.info.triangles < 12) throw new Error(JSON.stringify(r.info));
    // only the inner faces: floor + ceiling (16x16 cells of 1 m) and 4 walls of 16x6, at 2 triangles or more per cell
    if (r.info.triangles < 2 * (2 * 256 + 4 * 96)) throw new Error('missing faces: ' + r.info.triangles);
    if (r.info.triangles > 8 * (2 * 256 + 4 * 96)) throw new Error('too many faces (the outside was not discarded): ' + r.info.triangles);
  });
  check('map: warns about a leak', () => {
    const r = mapTool.compile(room(true));
    if (!r.warnings.some(a => /leak/.test(a))) throw new Error(JSON.stringify(r.warnings));
  });
  check('map: clear errors', () => {
    for (const [txt, re] of [['{ "classname" "worldspawn" }', /textures/], [room(false).replace(/\{ "classname" "info_player_start"[^}]*\}/, '').replace(/\{ "classname" "light"[^}]*\}/, ''), /info_player_start/]]) {
      try { mapTool.compile(txt); } catch (e) { if (re.test(e.message)) continue; throw e; }
      throw new Error('no error: ' + re);
    }
  });
  check('map: 09_fortress/map.lua is up to date with fortress.map', () => {
    const dir = path.join(exDir, '09_fortress');
    const atlas = decodePNG(fs.readFileSync(path.join(dir, 'textures.png')));
    const r = mapTool.compile(fs.readFileSync(path.join(dir, 'fortress.map'), 'utf8'), { atlas });
    const again = 'regenerate with: node tools/map.js examples/09_fortress/fortress.map';
    if (r.lua !== fs.readFileSync(path.join(dir, 'map.lua'), 'utf8')) throw new Error(again);
    // the halo image (the glow cell once per light color) and the light per vertex in the meshes
    eq([r.images.length, r.images[0].name, r.info.tints], [1, 'textures_glow', 4]);
    if (/levels =|tints =/.test(r.lua)) throw new Error('the light in levels is still there');
    for (const im of r.images) {
      const f = decodePNG(fs.readFileSync(path.join(dir, im.name + '.png')));
      if (f.w !== im.w || f.h !== im.h || !f.rgba.every((v, i) => v === im.rgba[i])) throw new Error(im.name + '.png: ' + again);
    }
  });
  check('map: colored and animated lights', () => {
    // an atlas of 2 cells: stone and a glow cell for the halos
    const atlas = { w: 2, h: 1, rgba: Uint8Array.from([200, 100, 50, 255, 100, 200, 250, 128]) };
    const lit = (extra) => room(false).replace('"light" "300"', '"light" "300" ' + extra);
    const withGlow = (t) => t.replace('"textures" "stone"', '"textures" "stone,glow"').replace('"classname" "worldspawn"', '"classname" "worldspawn" "cell" "1"');
    // the light of the vertices of the meshes: {r, g, b, ...} 9 per triangle, after the triangles and the uv
    const vertexLight = (lua) => {
      const out = [];
      for (const m of lua.matchAll(/\}, \{[^{}]*\}, \{([^{}]*)\} end/g)) if (m[1] !== undefined) out.push(...m[1].split(',').map(Number));
      return out;
    };
    // white light: the same on the 3 channels, brighter near the lamp; no halo image without a glow cell
    let r = mapTool.compile(lit(''), { atlas });
    eq([r.info.tints, r.info.styles, r.images.length], [1, 0, 0]);
    let L = vertexLight(r.lua);
    if (!L.length || L.length % 9) throw new Error('no light per vertex: ' + L.length);
    for (let i = 0; i < L.length; i += 3) if (L[i] !== L[i + 1] || L[i] !== L[i + 2]) throw new Error('white light with color');
    if (Math.max(...L) - Math.min(...L) < 0.2) throw new Error('the light does not change across the room');
    // red light: only the red channel grows (the minimum light of the map is white)
    r = mapTool.compile(lit('"_color" "255 0 0"'), { atlas });
    L = vertexLight(r.lua);
    if (!L.some((v, i) => i % 3 === 0 && v > L[i + 1] + 0.2)) throw new Error('the red light is not red');
    // the halos: the glow cell once per light color (white and red), alpha unchanged
    r = mapTool.compile(withGlow(lit('"_color" "255 0 0"')), { atlas });
    eq([r.info.tints, r.images[0].name, Array.from(r.images[0].rgba)], [2, 'textures_glow', [100, 200, 250, 128, 100, 0, 0, 128]]);
    if (!/glows = "textures_glow"/.test(r.lua) || !/tint = 2/.test(r.lua)) throw new Error('halo image or light tint missing');
    // without the atlas there is no halo image, with a warning
    r = mapTool.compile(withGlow(lit('')));
    if (r.images.length || !r.warnings.some(w => /halo/.test(w))) throw new Error(JSON.stringify(r.warnings));
    // style 2 and a custom pattern
    r = mapTool.compile(lit('"style" "2"'), { atlas });
    if (r.info.styles !== 1 || !/styles = \{\[2\] = "ghij/.test(r.lua) || !/style = 2\}/.test(r.lua)) throw new Error('style 2 missing');
    // its light goes apart, per vertex: the steady part is only the minimum light, the animated one changes
    const m2 = /\}, \{([^{}]*)\}, \{([^{}]*)\} end, style = 2/.exec(r.lua);
    if (!m2) throw new Error('no animated light table');
    const S = m2[1].split(',').map(Number), A = m2[2].split(',').map(Number);
    if (S.length !== A.length || Math.max(...S) - Math.min(...S) > 0.01) throw new Error('animated light in the steady part');
    if (Math.max(...A) - Math.min(...A) < 0.2) throw new Error('the animated light does not change across the room');
    r = mapTool.compile(lit('"pattern" "azaz"'), { atlas });
    if (!/\[32\] = "azaz"/.test(r.lua)) throw new Error('custom pattern missing');
    r = mapTool.compile(lit('"style" "9"'), { atlas });
    if (!r.warnings.some(w => /unknown style/.test(w))) throw new Error('no warning for style 9');
  });
  check('bsp: falling, standing, hitting a wall, tracing and drawing', () => {
    const data = mapTool.compile(room(false)).lua;
    const libs = { bsp: fs.readFileSync(path.join(__dirname, '..', 'lib', 'bsp.lua'), 'utf8'), map: data };
    const images = loadImageDir(path.join(exDir, '09_fortress'), R64);
    const src = `-- include: bsp
-- include: map
local w = bsp.load(map)
local c = w:body(8, 3, 8)
for i = 1, 90 do w:move(c, 0, 0) end
print(string.format("%.2f", c.y), c.onground, w:zone(8, 1, 8) > 0, w:zone(8, -5, 8))
for i = 1, 180 do w:move(c, 8, 0) end
print(string.format("%.2f", c.x))
local fr, nx, ny, nz = w:trace(8, 1, 8, 8, -3, 8)
print(string.format("%.3f %d %d %d", fr, nx, ny, nz), w:visible(2, 1, 2, 14, 5, 14), w:visible(8, 1, 8, 8, -3, 8))
glCam(8, 1.5, 8, 9, 1.5, 8)
local zones, meshes = w:draw(8, 1.5, 8, 9, 1.5, 8)
print(zones > 0, meshes > 0)
-- light probes: bright under the lamp (center of the room, high), the same white on all channels; 1,1,1 outside
local r, g, b = w:lightAt(8, 4, 8)
local r2 = w:lightAt(1, 0.5, 1)
print(r > 0.5 and r == g and g == b, r2 < r, w:lightAt(100, 100, 100))
print(w:zoneDrawn(w:zone(8, 1.5, 8)), w:zoneDrawn(999), w:style(7), #w:surfaces("*lava"))`;
    const logs = [];
    const rom = R64.decodeROM(R64.encodeROM(R64.compile(src, { libs, images })));
    const mq = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
    mq.load(rom);
    if (mq.error) throw mq.error;
    // floor at y = 0 and the body is 1.75 tall: its center ends up at 0.875; the wall is at x = 16 and the body is 1 wide
    eq(logs, ['0.88\ttrue\ttrue\t0', '15.50', '0.249 0 1 0\ttrue\tfalse', 'true\ttrue', 'true\ttrue\t1\t1\t1', 'true\tfalse\t1\t0']);
  });
}

// ---------- colors: 0xRRGGBBAA (cartridges v5 and v6) ----------
check('old palette cartridges (v2-v4) are rejected with a clear message', () => {
  const b = R64.encodeROM(R64.compile('print(1)'));
  for (const v of [2, 3, 4]) {
    b[4] = v;
    const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    let c = 0xffffffff;
    for (let i = 0; i < b.length - 4; i++) c = crcT[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    new DataView(b.buffer).setUint32(b.length - 4, (c ^ 0xffffffff) >>> 0, true);
    let msg = '';
    try { R64.decodeROM(b); } catch (e) { msg = e.message; }
    eq(msg, `old ROM version ${v} (palette colors): it is no longer supported; rebuild it from its .lua`);
  }
});
function rgbaRun(src, frames, images) {
  const logs = [];
  const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
  m.load(R64.decodeROM(R64.encodeROM(R64.compile(src, { images }))));
  if (!m.error && frames) m.runFrames(frames);
  if (m.error) throw m.error;
  return { m, logs };
}
const bl = (s, d, a) => { const t = s * a + d * (255 - a) + 128; return (t + (t >> 8)) >> 8; };
const hex = v => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');
check('rgba: rgb()', () => {
  eq(out('print(rgb(255, 128, 0), rgb(255, 128, 0, 64), rgb(-5, 300, 1.9, 0.5), rgb(), math.type(rgb(1, 2, 3)))'),
    `${0xFF8000FF}\t${0xFF800040}\t${0x00FF0100}\t255\tinteger`);
});
check('rgba: constants', () => {
  const K = R64.COLORS, idx = { BLACK: 0, DBLUE: 2, BLUE: 3, DGREEN: 8, TEAL: 10, SKY: 27, GREEN: 12, LIME: 44, CYAN: 15, DRED: 32,
    PURPLE: 34, BROWN: 36, GRAY: 21, LGRAY: 42, RED: 48, MAGENTA: 51, ORANGE: 56, PINK: 58, YELLOW: 60, CREAM: 62, WHITE: 63 };
  eq(Object.keys(K).sort(), Object.keys(idx).concat('TRANSPARENT').sort());
  for (const k of Object.keys(idx)) eq(hex(K[k]), hex(P(idx[k])), k);   // the colors of the 64-color palette
  eq([K.TRANSPARENT, R64.CONSTANTS.WHITE], [0, 0xFFFFFFFF]);
  eq(out('print(WHITE, BLACK, RED, TRANSPARENT, SKY, BTN_A)'), `${0xFFFFFFFF}\t255\t${0xFF0000FF}\t0\t${0x55AAFFFF}\t4`);
});
check('rgba: pget, cls ignores alpha, color wrap and negatives', () => {
  const { logs } = rgbaRun(`function draw()
  cls(0xFF000000)
  print(pget(0, 0), pget(-1, 0), pget(640, 0))
  pset(1, 0, -1) pset(2, 0, 0x100000000 + 0x00FF00FF) pset(3, 0, 0x0000FFFF + 0.9) pset(4, 0, -0.5) pset(5, 0, 2^40 + 0x123456FF)
  print(pget(1, 0) == WHITE, pget(2, 0) == GREEN, pget(3, 0) == BLUE, pget(4, 0) == WHITE, pget(5, 0) == 0x123456FF)
  pset(6, 0, "x") pset(7, 0, 0x12345600) print(pget(6, 0), pget(7, 0))
end`, 1);
  eq(logs, [`${0xFF0000FF}\t0\t0`, 'true\ttrue\ttrue\ttrue\ttrue', '255\t' + 0xFF0000FF]);
});
check('rgba: blending of 2D shapes and text (exact rounding)', () => {
  const { m } = rgbaRun(`function draw()
  cls(0x204060FF)
  rectf(0, 0, 10, 10, 0xFF800080) rectf(0, 10, 10, 10, 0xFFFFFF00) rectf(0, 20, 10, 10, 0x123456FF)
  rect(20, 0, 1, 1, 0xFFFFFF80) circf(50, 50, 6, 0xFFFFFF80) circ(80, 50, 6, 0xFFFFFF80) line(100, 0, 110, 0, 0x00FF0001)
  tri(200, 0, 220, 0, 200, 20, 0x0000FFC0)
  text("I", 300, 0, 0xFFFFFF40)
end`, 1);
  const g = m.gpu, px = (x, y) => hex(g.pget(x, y));
  const bg = [0x20, 0x40, 0x60], mix = (c, a) => hex(bl(c[0], bg[0], a) * 16777216 + bl(c[1], bg[1], a) * 65536 + bl(c[2], bg[2], a) * 256 + 255);
  eq([px(5, 5), px(5, 15), px(5, 25)], [mix([255, 128, 0], 128), hex(0x204060FF), hex(0x123456FF)]);
  const half = mix([255, 255, 255], 128);
  eq([px(20, 0), px(50, 50), px(44, 50), px(56, 50), px(50, 44), px(74, 50), px(80, 44), px(80, 56)], new Array(8).fill(half));   // blended once
  eq([px(105, 0), px(205, 2)], [mix([0, 255, 0], 1), mix([0, 0, 255], 192)]);
  const textPx = new Set();
  for (let y = 0; y < 12; y++) for (let x = 300; x < 310; x++) if (g.pget(x, y) !== 0x204060FF) textPx.add(px(x, y));
  eq([...textPx], [mix([255, 255, 255], 64)]);
});
check('rgba: images keep their alpha (blit, sprdef, custom font with tint)', () => {
  // 2x1 image: translucent red and a "transparent" pixel with garbage RGB (normalized to 0x00000000)
  const im = { name: 'g', w: 2, h: 1, rgba: Uint8Array.from([255, 0, 0, 100, 9, 9, 9, 0]) };
  const { m } = rgbaRun(`function draw()
  cls(0x000000FF)
  blit("g", 0, 0)
  sprdef(1, 2, "01", {0x00FF00C0, 0xFFFFFF00}) spr(1, 0, 5)
  sprdef(2, 2, "01", {0x0000FFFF, 0xFFFFFF00}) spr(2, 0, 7)
  font("g", 1, 1, 65, 0) text("A", 0, 10) text("A", 0, 11, 0xFFFFFF80) text("B", 0, 12, 0xFFFFFFFF) font()
end`, 1, [im]);
  const g = m.gpu, px = (x, y) => hex(g.pget(x, y));
  eq([px(0, 0), px(1, 0), px(0, 5), px(1, 5), px(0, 7), px(1, 7)],
    [hex(bl(255, 0, 100) * 16777216 + 255), hex(255), hex(bl(255, 0, 192) * 65536 + 255), hex(255), hex(0x0000FFFF), hex(255)]);
  const ta = (() => { const t = 100 * 128 + 128; return (t + (t >> 8)) >> 8; })();
  const w = bl(255, 0, ta);
  eq([px(0, 10), px(0, 11), px(0, 12)], [hex(bl(255, 0, 100) * 16777216 + 255), hex(w * 16777216 + w * 65536 + w * 256 + 255), hex(255)]);
  const r = R64.decodeROM(R64.encodeROM(R64.compile('print(1)', { images: [im] })));
  eq(Array.from(r.images[0].rgba), [255, 0, 0, 100, 0, 0, 0, 0]);
});
check('rgba: 3D blending, light and fog change only RGB, z is written', () => {
  const { m, logs } = rgbaRun(`function draw()
  cls(0x000000FF) glLit(false) glCam(0, 0, -3, 0, 0, 0)
  glCube(0xFF000080)
  print(pget(320, 240))
  glCube(0x00FF00FF)              -- same depth: the z-buffer already has the translucent cube
  print(pget(320, 240))
  cls(0x000000FF) glFog(0.5, 2.5, 0x0000FF00) glCube(0xFF000080) print(pget(320, 240))
  cls(0x000000FF) glFog(1, 2, -1) glCube(0xFF000000) print(pget(320, 240))
  glFog(1, 2, -0x1000) glCube(0xFFFFFFFF) print(pget(320, 240))
end`, 1);
  const red = bl(255, 0, 128);
  // fog at the depth of the cube front (z = 2.5 .. 3): fully fogged to blue, still with the cube's alpha
  eq(logs, [String(red * 16777216 + 255), String(red * 16777216 + 255), String(bl(255, 0, 128) * 256 + 255), '255', String(0xFFFFFFFF)]);
});
check('rgba: textures with alpha, light and fog per texel', () => {
  const tex = { name: 't', w: 2, h: 2, rgba: Uint8Array.from([200, 100, 50, 255, 200, 100, 50, 255, 200, 100, 50, 255, 200, 100, 50, 255]) };
  const { logs } = rgbaRun(`function draw()
  cls(0x000000FF) glCam(0, 0, -3, 0, 0, 0) glLight(0, 0, -1) glAmbient(0.5)
  glTexture("t") glCube() print(pget(320, 240))
  cls(0x000000FF) glLight(0, 1, 0) glCube() print(pget(320, 240))
end`, 1, [tex]);
  // lit straight on: unchanged; light from above: k = ambient 0.5 on the front face
  eq(logs, [String(0xC86432FF), String((100 * 16777216 + 50 * 65536 + 25 * 256 + 255))]);
});
check('rgba: VRAM accounting', () => {
  const im = { name: 'i', w: 10, h: 10, px: new Uint8Array(100) };
  const tri = 'glMkMesh({0,0,0, 1,0,0, 0,1,0, 1})';
  const a = rgbaRun(`a = ${tri} b = glMkMesh({0,0,0, 1,0,0, 0,1,0, 1}, {0,0, 1,0, 0,1})`, 0, [im]).m;
  eq([a.gpu.imageVram, a.gpu.vramUsed], [400, 400 + 40 + 64]);
});
check('rgba: v5 ROM round trip and "-- colors:" meta', () => {
  const im = { name: 'q', w: 300, h: 2, rgba: new Uint8Array(2400).map((_, i) => (i % 4 === 3 ? (i < 1200 ? 255 : 7) : (i >> 2) & 255)) };
  const rom = R64.compile('-- title: T\nprint(1)', { images: [im] });
  const bytes = R64.encodeROM(rom);
  eq(bytes[4], 5);
  const r = R64.decodeROM(bytes);
  eq([r.title, r.images[0].w, r.images[0].h], ['T', 300, 2]);
  eq(Array.from(r.images[0].rgba), Array.from(im.rgba));
  eq([R64.encodeROM(R64.compile('--colors:rgba\nprint(1)'))[4], R64.encodeROM(R64.compile('-- colors: rgba\nx = 1'))[4]], [5, 5]);   // accepted, changes nothing
  eq(compileErr('print(1)\n-- colors: 16bit\n', /invalid colors '16bit' \(only rgba is supported\)/).line, 2);
  eq(compileErr('-- colors: palette\nprint(1)', /palette colors are no longer supported \(remove the '-- colors:' line\)/).line, 1);
  eq(R64.ROM_MAX_BYTES, 16 * 1024 * 1024);
});
check('rgba: v6 (R64 ASM) cartridges use RGBA colors', () => {
  const m = new R64.Machine({ onLog: () => {}, onError: () => {} });
  m.load(new Uint8Array(fs.readFileSync(path.join(__dirname, 'r64', '01_hello.r64'))));
  if (m.error) throw m.error;
  eq([m.rom.r64 !== null, m.rt.G.get('WHITE'), m.rt.G.get('TRANSPARENT')], [true, 0xFFFFFFFF, 0]);
});
check('rgba: glFog(-1) turns fog off', () => {
  const { logs } = rgbaRun('function draw() cls(BLACK) glLit(false) glCam(0, 0, -3, 0, 0, 0) glFog(0.1, 0.2, BLUE) glFog(0, 1, -1) glCube(RED) print(pget(320, 240) == RED) end', 1);
  eq(logs, ['true']);
});
check('rgba: IDE image storage (palette images of old IDE versions and .glb atlases, and RGBA)', () => {
  const old = R64.imageToJSON(sheet());
  eq(Object.keys(old).sort(), ['h', 'name', 'rle', 'w']);
  eq(Array.from(R64.imageFromJSON(old).px), Array.from(sheet().px));
  eq(Array.from(R64.imageFor(R64.imageFromJSON(old)).rgba.slice(0, 8)), [0, 0, 0, 0, 255, 0, 0, 255]);   // converted to RGBA
  const im = { name: 'z', w: 3, h: 1, rgba: Uint8Array.from([1, 2, 3, 4, 1, 2, 3, 4, 250, 0, 0, 255]) };
  eq(Array.from(R64.imageFromJSON(JSON.parse(JSON.stringify(R64.imageToJSON(im)))).rgba), Array.from(im.rgba));
});
check('rgba: PNG import keeps RGBA', () => {
  const imgs = loadImageDir(path.join(exDir, '04_platforms'), R64);
  const hero = imgs.find(i => i.name === 'hero');
  const p = decodePNG(fs.readFileSync(path.join(exDir, '04_platforms', 'hero.png')));
  eq(Array.from(hero.rgba.slice(0, 64)), Array.from(p.rgba.slice(0, 64)));
});
function samePNG(m, file) {
  const p = decodePNG(fs.readFileSync(file)), px = m.gpu.pixels;
  if (p.w !== m.gpu.w || p.h !== m.gpu.h) throw new Error('different size');
  let bad = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i] !== p.rgba[i] || px[i + 1] !== p.rgba[i + 1] || px[i + 2] !== p.rgba[i + 2]) bad++;
  if (bad) throw new Error(`${bad} pixels differ from ${path.basename(file)}`);
}
check('rgba: test/alpha.lua matches test/alpha.png (shared with the native version)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'alpha.lua'), 'utf8');
  const images = loadImageDir(path.join(__dirname, 'alpha'), R64);
  const logs = [];
  const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
  m.load(R64.decodeROM(R64.encodeROM(R64.compile(src, { images }))));
  for (let i = 0; i < 30 && !m.error; i++) { m.step(); m.render(); }
  if (m.error) throw m.error;
  samePNG(m, path.join(__dirname, 'alpha.png'));
  eq(logs, [`${0xFF8000FF}\t${0xFF800040}\t${0x00FF0100}\ttrue`, `${0xFFFFFFFF}\t255\t${0xFF0000FF}\t0\t${0x55AAFFFF}`, '16744703\t2155823359\t0\t893802751']);
});

// ---------- smooth shading (glSmooth, Gouraud) ----------
// renders one frame of draw code (with the 8x8 checker as image "checker") and returns the screen
function smoothShot(body) {
  const images = loadImageDir(path.join(__dirname, 'smooth'), R64);
  const { m } = rgbaRun(`C = image("checker")\nfunction draw() cls(BLACK) glCam(0, 1, -4, 0, 0, 0) glLight(-0.6, 1, -0.5) ${body} end`, 1, images);
  return Buffer.from(m.gpu.pixels);
}
check('smooth: glSmooth is BIOS service 0x49 (5 cycles), off by default', () => {
  eq([R64.R64VM.BIOS_NUM.glSmooth, R64.R64VM.BIOS[0x49][1]], [0x49, 5]);
  eq(smoothShot('glSphere(RED)').equals(smoothShot('glSmooth(false) glSphere(RED)')), true);
});
check('smooth: spheres change, cubes (60° crease) and unlit shapes do not', () => {
  eq(smoothShot('glSmooth(true) glSphere(RED)').equals(smoothShot('glSphere(RED)')), false);
  eq(smoothShot('glSmooth(true) glTurn(0.4, 0.5, 0) glCube(ORANGE) glPyramid(SKY)').equals(smoothShot('glTurn(0.4, 0.5, 0) glCube(ORANGE) glPyramid(SKY)')), true);
  eq(smoothShot('glLit(false) glSmooth(true) glSphere(RED)').equals(smoothShot('glLit(false) glSphere(RED)')), true);
  eq(smoothShot('glSmooth(true) glTri(0, 0, 0, 1, 1, 0, 1, 0, 0, RED)').equals(smoothShot('glTri(0, 0, 0, 1, 1, 0, 1, 0, 0, RED)')), true);
});
check('smooth: vertex normals of a mesh (shared corners averaged, sharp edges kept)', () => {
  const g = new R64.GPU(64, 64);
  // two triangles folded 30° along a shared edge (smoothed) and one at 90° (kept flat)
  const t = Float32Array.of(0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, -1, 0, -0.5773503, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0);
  const v = g.vnormals(t), n = Array.from(v.n, x => Math.round(x * 1000) / 1000);
  eq(Array.from(v.flat), [0, 0, 1]);
  eq(n.slice(0, 3), n.slice(9, 12));        // corner (0,0,0) of the first two triangles: the same averaged normal
  eq(n.slice(18, 21), [-1, 0, 0]);          // the third one keeps its face normal
});
check('smooth: textured, translucent and near-clipped triangles', () => {
  const tex = smoothShot('glSmooth(true) glTexture(C) glCube() glTexture(nil)');
  eq(tex.equals(smoothShot('glSmooth(true) glCube()')), false);
  smoothShot('glSmooth(true) glCam(0, 0, 0, 0, 0, 1) glSize(3) glSphere(0xFF000080) glTexture(C) glSphere()');   // the camera is inside
});
check('smooth: test/smooth.lua matches test/smooth.png (shared with the native version)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smooth.lua'), 'utf8');
  const images = loadImageDir(path.join(__dirname, 'smooth'), R64);
  const m = new R64.Machine({ onLog: () => {}, onError: () => {} });
  m.load(R64.decodeROM(R64.encodeROM(R64.compile(src, { images }))));
  m.runFrames(1);
  if (m.error) throw m.error;
  samePNG(m, path.join(__dirname, 'smooth.png'));
});

// ---------- light per vertex (glMkMesh with a light table) ----------
// a quad facing the camera from (-1,-1) to (1,1) with the light of its 4 corners (lower-left, lower-right, upper-right,
// upper-left), as glMkMesh data + light, in Lua
const VL_QUAD = `local function Q(c, l1, l2, l3, l4)
  local d = {-1,-1,0, -1,1,0, 1,1,0, c, -1,-1,0, 1,1,0, 1,-1,0, c}
  local lt = {}
  for _, l in ipairs({l1, l4, l3, l1, l3, l2}) do for k = 1, 3 do lt[#lt + 1] = l[k] end end
  return d, lt
end
`;
function vlShot(init, body) {
  const images = loadImageDir(path.join(__dirname, 'vlight'), R64);
  const { m } = rgbaRun(`${VL_QUAD}C = image("checker")\n${init}\nfunction draw() cls(BLACK) glCam(0, 0, -4, 0, 0, 0) ${body} end`, 1, images);
  return m;
}
const vlPx = (m, x, y) => { const p = m.gpu.pixels, i = (y * m.gpu.w + x) * 4; return [p[i], p[i + 1], p[i + 2]]; };
check('vertex light: the light table and its VRAM', () => {
  const e = (() => { try { vlShot('local d, lt = Q(WHITE, {1,1,1}, {1,1,1}, {1,1,1}, {1,1,1}) table.remove(lt) M = glMkMesh(d, nil, lt)', ''); } catch (x) { return x; } })();
  eq(/the light table must have 9 numbers per triangle \(18\), it has 17/.test(String(e && e.message)), true);
  const g = new R64.GPU(64, 64), v0 = g.vramUsed;
  g.mkmesh([0, 0, 0, 0, 1, 0, 1, 0, 0, 0xFFFFFFFF], null, null);
  const v1 = g.vramUsed;
  g.mkmesh([0, 0, 0, 0, 1, 0, 1, 0, 0, 0xFFFFFFFF], [0, 0, 0, 1, 1, 0], [1, 1, 1, 1, 1, 1, 1, 1, 1]);
  eq([v1 - v0, g.vramUsed - v1], [40, 76]);
  // quantized on creation: q = floor(clamp(v, 0, 2) * 127.5 + 0.5)
  eq(Array.from(g.meshes[1].light), [128, 128, 128, 128, 128, 128, 128, 128, 128]);
  g.mkmesh([0, 0, 0, 0, 1, 0, 1, 0, 0, 0xFFFFFFFF], null, [-1, 0.5, 3, 'x', 1.999, 0.004, 0, 0, 0]);
  eq(Array.from(g.meshes[2].light), [0, 64, 255, 0, 255, 1, 0, 0, 0]);
});
check('vertex light: glLight, glAmbient, glLit and glSmooth do not apply; k scales; overbright clamps', () => {
  const init = 'local d, lt = Q(WHITE, {1,0.5,0.2}, {0.2,1,0.5}, {2,2,2}, {0.5,0.2,1}) M = glMkMesh(d, nil, lt)';
  const a = vlShot(init, 'glMesh(M)'), b = vlShot(init, 'glLight(1, -1, 0) glAmbient(0) glLit(false) glSmooth(true) glMesh(M)');
  eq(Buffer.from(a.gpu.pixels).equals(Buffer.from(b.gpu.pixels)), true);
  // k = 0: black; k = 2: brighter
  const z = vlShot(init, 'glMesh(M, nil, 0)');
  eq(vlPx(z, 320, 240), [0, 0, 0]);
  const red = vlShot('local d, lt = Q(WHITE, {1,0,0}, {1,0,0}, {1,0,0}, {1,0,0}) M = glMkMesh(d, nil, lt)', 'glMesh(M)');
  eq(vlPx(red, 320, 240), [255, 0, 0]);     // colored light tints a white triangle (q 128 / 127.5 > 1: clamped to 255)
  const half = vlShot('local d, lt = Q(WHITE, {0.5,0.5,0.5}, {0.5,0.5,0.5}, {0.5,0.5,0.5}, {0.5,0.5,0.5}) M = glMkMesh(d, nil, lt)', 'glMesh(M)');
  const hp = vlPx(half, 320, 240);
  eq(hp, [128, 128, 128]);                  // q 64: 255 * 64 / 127.5 = 128.0
  const dbl = vlShot('local d, lt = Q(WHITE, {0.5,0.5,0.5}, {0.5,0.5,0.5}, {0.5,0.5,0.5}, {0.5,0.5,0.5}) M = glMkMesh(d, nil, lt)', 'glMesh(M, nil, 4)');
  eq(vlPx(dbl, 320, 240), [255, 255, 255]); // 0.5 * 4 = 2: overbright, clamped
  // the brightness is ignored by meshes without light
  const plain = 'M = glMkMesh({-1,-1,0, -1,1,0, 1,1,0, WHITE, -1,-1,0, 1,1,0, 1,-1,0, WHITE})';
  eq(Buffer.from(vlShot(plain, 'glMesh(M, nil, 0)').gpu.pixels).equals(Buffer.from(vlShot(plain, 'glMesh(M)').gpu.pixels)), true);
});
check('vertex light: textured, fogged and near-clipped', () => {
  const init = 'local d, lt = Q(WHITE, {1,0.5,0.2}, {0.2,1,0.5}, {2,2,2}, {0.5,0.2,1}) M = glMkMesh(d, {0,0, 0,1, 1,1, 0,0, 1,1, 1,0}, lt)';
  const tx = vlShot(init, 'glTexture(C) glMesh(M) glTexture(nil)'), un = vlShot(init, 'glMesh(M)');
  eq(Buffer.from(tx.gpu.pixels).equals(Buffer.from(un.gpu.pixels)), false);
  const fog = vlShot(init, 'glFog(1, 5, rgb(0, 0, 255)) glMesh(M)');
  eq(Buffer.from(fog.gpu.pixels).equals(Buffer.from(un.gpu.pixels)), false);
  vlShot(init, 'glCam(0, 0, -0.5, 0, 0, 1) glSize(3) glMesh(M) glTexture(C) glMesh(M) glTexture(nil)');   // the camera is almost on it
  vlShot(init, 'glCam(0, 0, 0.01, 0, 0, 1) glCull(false) glTurn(0, 1.4, 0) glMesh(M) glTexture(C) glMesh(M, 0xFF000080, 2)');
});
check('vertex light: test/vlight.lua matches test/vlight.png (shared with the native version)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'vlight.lua'), 'utf8');
  const images = loadImageDir(path.join(__dirname, 'vlight'), R64);
  const m = new R64.Machine({ onLog: () => {}, onError: () => {} });
  m.load(R64.decodeROM(R64.encodeROM(R64.compile(src, { images }))));
  m.runFrames(1);
  if (m.error) throw m.error;
  samePNG(m, path.join(__dirname, 'vlight.png'));
});

// ---------- recorded sounds (.wav) ----------
const sndDir = path.join(__dirname, '..', 'native', 'tests', 'sound');
function wavBytes(rate, ch, bits, n, fmt) {
  const bps = bits / 8, b = Buffer.alloc(44 + n * ch * bps);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * ch * bps, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(fmt || 1, 20); b.writeUInt16LE(ch, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * ch * bps, 28);
  b.writeUInt16LE(ch * bps, 32); b.writeUInt16LE(bits, 34); b.write('data', 36); b.writeUInt32LE(n * ch * bps, 40);
  for (let i = 0; i < n * ch; i++) { if (bits === 16) b.writeInt16LE(i % 2 ? 16000 : -16000, 44 + i * 2); else if (bits === 8) b[44 + i] = i % 2 ? 200 : 56; }
  return new Uint8Array(b);
}
check('sounds: WAV import (8/16/24-bit, float, stereo to mono, over 48000 Hz resampled)', () => {
  const list = fs.readdirSync(sndDir).sort().map(f => R64.decodeWAV(fs.readFileSync(path.join(sndDir, f)), R64.imageName(f)));
  eq(list.map(s => [s.name, s.rate, s.bits, s.pcm.length]), [['coin', 11025, 8, 300], ['float', 44100, 16, 200], ['hi_rate', 48000, 16, 250], ['jump', 22050, 16, 600]]);
  const st = R64.decodeWAV(wavBytes(8000, 2, 16, 10), 'st');   // left and right cancel out
  eq(Array.from(st.pcm).every(v => v === 0), true);
});
check('sounds: round trip through the ROM (v5) and JSON, and cartridges without sounds do not change', () => {
  const sounds = fs.readdirSync(sndDir).sort().map(f => R64.decodeWAV(fs.readFileSync(path.join(sndDir, f)), R64.imageName(f)));
  const rom = R64.decodeROM(R64.encodeROM(R64.compile('print(1)', { sounds })));
  eq(rom.sounds.map(s => [s.name, s.rate, s.bits, Array.from(s.pcm).join()]), sounds.map(s => [s.name, s.rate, s.bits, Array.from(s.pcm).join()]));
  const j = R64.soundFromJSON(JSON.parse(JSON.stringify(R64.soundToJSON(sounds[0]))));
  eq(Array.from(j.pcm), Array.from(sounds[0].pcm));
  const plain = R64.encodeROM(R64.compile('print(1)', {}));
  eq(R64.encodeROM(R64.compile('print(1)', { sounds: [] })).length, plain.length);
});
check('sounds: invalid WAV files and limits', () => {
  const bad = (bytes, re) => { try { R64.decodeWAV(bytes, 'x'); } catch (e) { if (re.test(e.message)) return; throw e; } throw new Error('expected an error'); };
  bad(new Uint8Array(20), /not a WAV/);
  bad(wavBytes(2000, 1, 16, 10), /minimum is 4000/);
  const adpcm = wavBytes(8000, 1, 16, 10); adpcm[20] = 2;
  bad(adpcm, /unsupported WAV encoding/);
  const big = { name: 'big', rate: 8000, bits: 16, pcm: new Int16Array(R64.SND_MAX_BYTES / 2 + 1) };
  try { R64.checkSounds([big]); throw new Error('no error'); } catch (e) { if (!/maximum is 8 MB/.test(e.message)) throw e; }
});
check('sounds: sound, sfx and sfxstop (same output as the native version)', () => {
  const sounds = fs.readdirSync(sndDir).sort().map(f => R64.decodeWAV(fs.readFileSync(path.join(sndDir, f)), R64.imageName(f)));
  const logs = [];
  const m = new R64.Machine({ onLog: s => logs.push(s), onError: () => {} });
  m.load(R64.decodeROM(R64.encodeROM(R64.compile(fs.readFileSync(path.join(__dirname, '..', 'native', 'tests', 'sound.lua'), 'utf8'), { sounds }))));
  m.step();
  if (m.error) throw m.error;
  eq(logs.join('\n') + '\n', fs.readFileSync(path.join(__dirname, '..', 'native', 'tests', 'sound.expected'), 'utf8'));
  runtimeErr('sfx("boom")', /no such sound: 'boom'/);
});

// ---------- syntax of the web scripts ----------
for (const f of ['ide.js', 'player.js']) {
  check('syntax web/' + f, () => { new Function(fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8')); });
}

console.log(`\n${pass} ok, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
