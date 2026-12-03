# R64 CPU — specification

The Return64 CPU runs **R64 ASM**: its own machine code, generated from the bytecode of the official Lua 5.3 compiler.

```
game.lua ──► official Lua compiler ──► bytecode ──► translator + verifier ──► R64 ASM ──► v6 cartridge
                                                                                 │
                                                  r64n dump game.r64  ◄──────────┘  (disassembler)
```

Nothing changes from Lua: games are written the same way and use the same functions (`glPush`, `spr`, `beep`…).

## 1. General data

| | |
|---|---|
| Clock | **12 MHz**: 12,000,000 cycles per second, **200,000 per frame** at 60 fps |
| Architecture | **64-bit CPU with 32-bit instructions**, like ARM64 or RISC-V 64 |
| Data | **64-bit** registers: 64-bit integers, `double` floats, or references to tables, strings and functions |
| Registers | up to **250 per function** (r0…r249), in a stack window of each call |
| Constants | per function: numbers, strings, `true`/`false`/`nil` (written `k0`, `k1`…) |
| Memory | 16 MB for Lua data: tables, strings and closures, with a garbage collector |
| VRAM | 64 MB apart for the cartridge images (4 bytes per pixel) and the `glMkMesh` meshes (40 bytes per triangle, 24 more with UV, 12 more with vertex light) |
| GPU | **100,000 triangles per frame** (provisional value, see `SPEC.md`), with its own budget: the CPU does not pay per triangle |
| Slowdown | if a frame goes over 200,000 cycles, the CPU pauses and continues in the next frame; if it goes over 100,000 triangles, the frame lasts as long as the GPU takes |

## 2. Instruction format

The field order is its own: **it is not the same as Lua's**.

```
 31      26 25          18 17            9 8             0
┌──────────┬──────────────┬───────────────┬───────────────┐
│ op (6)   │    A (8)     │     B (9)     │     C (9)     │   ABC format
├──────────┼──────────────┼───────────────┴───────────────┤
│ op (6)   │    A (8)     │           Bx (18)             │   ABx format  (sBx = Bx − 131071)
├──────────┼──────────────┴───────────────────────────────┤
│ op (6)   │                 Ax (26)                      │   Ax format
├──────────┼──────────────┬───────────────┬───────┬───────┤
│ op (6)   │    A (8)     │ service (8)   │ B (5) │ C (5) │   S format (SYS only)
└──────────┴──────────────┴───────────────┴───────┴───────┘
```

- **RK operands:** in B and C, if bit 8 is 1 the operand is a **constant** (`k`), and if it is 0 it is a **register** (`r`). So `ADD r0, r0, k3` adds a constant without loading it first.
- **In SYS:** B is the number of arguments plus 1 and C the number of results plus 1. 0 means "variable" (up to the top of the stack).

## 3. Instructions

Cycles: the base cost of each instruction. The values are a proposal and get adjusted after measuring.

### Load and move
| Op | Mnemonic | Operands | What it does | Cycles |
|---|---|---|---|---|
| 00 | `MOV`  | rA, rB | rA := rB | 1 |
| 01 | `LDK`  | rA, kBx | rA := constant | 1 |
| 02 | `LDKX` | rA | rA := constant given in the following `EXT` | 1 |
| 03 | `LDB`  | rA, B, C | rA := boolean B; if C ≠ 0, skips the next one | 1 |
| 04 | `LDN`  | rA, B | rA … rA+B := nil | 1 |
| 05 | `LDU`  | rA, uB | rA := upvalue B | 1 |
| 06 | `STU`  | rA, uB | upvalue B := rA | 1 |

### Globals and tables
| Op | Mnemonic | Operands | What it does | Cycles |
|---|---|---|---|---|
| 07 | `LDG`  | rA, uB, RK(C) | rA := uB[C]. With uB = environment, reads a **global**: `LDG r0, "x"` | 3 |
| 08 | `STG`  | uA, RK(B), RK(C) | uA[B] := C. Writes a global: `STG "x", r0` | 3 |
| 09 | `LDT`  | rA, rB, RK(C) | rA := rB[C] | 3 |
| 0A | `STT`  | rA, RK(B), RK(C) | rA[B] := C | 3 |
| 0B | `NEWT` | rA, B, C | rA := new table (B and C: initial sizes) | 10 |
| 0C | `SELF` | rA, rB, RK(C) | rA+1 := rB; rA := rB[C] (prepares `obj:method()`) | 4 |
| 0D | `SETL` | rA, B, C | loads B values into table rA (constructors `{1,2,3}`) | 1 + 1 per value |

### Arithmetic
| Op | Mnemonic | What it does | Cycles |
|---|---|---|---|
| 0E | `ADD`  rA, RK, RK | addition | 1 |
| 0F | `SUB`  rA, RK, RK | subtraction | 1 |
| 10 | `MUL`  rA, RK, RK | multiplication | 1 |
| 11 | `DIV`  rA, RK, RK | division (`/`, gives a float) | 4 |
| 12 | `IDIV` rA, RK, RK | integer division (`//`) | 4 |
| 13 | `MOD`  rA, RK, RK | modulo (`%`) | 4 |
| 14 | `POW`  rA, RK, RK | power (`^`) | 20 |
| 15 | `NEG`  rA, rB | negation (`-x`) | 1 |

### Bits
| Op | Mnemonic | What it does | Cycles |
|---|---|---|---|
| 16 | `AND`  rA, RK, RK | `&` | 1 |
| 17 | `OR`   rA, RK, RK | `\|` | 1 |
| 18 | `XOR`  rA, RK, RK | `~` | 1 |
| 19 | `SHL`  rA, RK, RK | `<<` | 1 |
| 1A | `SHR`  rA, RK, RK | `>>` | 1 |
| 1B | `BNOT` rA, rB | `~x` | 1 |

### Logic, length and strings
| Op | Mnemonic | What it does | Cycles |
|---|---|---|---|
| 1C | `NOT` rA, rB | `not` | 1 |
| 1D | `LEN` rA, rB | `#` (length of a table or string) | 2 |
| 1E | `CAT` rA, rB, rC | concatenates rB … rC (`..`) | 5 + 1 per 16 bytes |

### Jumps and comparisons
Comparisons **skip the next instruction** depending on the result. The next one is almost always a `JMP`.

| Op | Mnemonic | Operands | What it does | Cycles |
|---|---|---|---|---|
| 1F | `JMP`  | sBx (A) | jumps; if A ≠ 0 closes the upvalues ≥ rA−1 | 1 |
| 20 | `CEQ`  | A, RK, RK | compares `==`; if the result ≠ A, skips the next one | 2 |
| 21 | `CLT`  | A, RK, RK | the same with `<` | 2 |
| 22 | `CLE`  | A, RK, RK | the same with `<=` | 2 |
| 23 | `TST`  | rA, C | if rA does not match C (true/false), skips the next one | 1 |
| 24 | `TSTS` | rA, rB, C | if rB matches C, rA := rB; otherwise skips the next one (`and` / `or`) | 1 |

### Functions
| Op | Mnemonic | Operands | What it does | Cycles |
|---|---|---|---|---|
| 25 | `CALL`  | rA, B, C | calls rA with B−1 arguments and expects C−1 results | 10 |
| 26 | `TCALL` | rA, B | tail call (`return f(x)`): reuses the stack window | 8 |
| 27 | `RET`   | rA, B | returns rA … rA+B−2 | 4 |
| 28 | `CLOS`  | rA, Bx | creates a function (closure) from prototype Bx | 15 |
| 29 | `VARG`  | rA, B | copies the `...` arguments | 2 + 1 per value |

### Loops
| Op | Mnemonic | Operands | What it does | Cycles |
|---|---|---|---|---|
| 2A | `FORP` | rA, sBx | prepares a `for i = a, b, step` | 2 |
| 2B | `FORL` | rA, sBx | advances the `for` and loops back if not finished | 2 |
| 2C | `TFC`  | rA, C | calls the iterator of a `for … in` (`pairs`, `ipairs`) | 10 |
| 2D | `TFL`  | rA, sBx | continues the `for … in` if the iterator returned something | 1 |

### Console (R64's own, they do not exist in Lua)
| Op | Mnemonic | Operands | What it does | Cycles |
|---|---|---|---|---|
| 2E | `BIOS` | rA, Bx | rA := BIOS function number Bx (for `local f = glCube`) | 1 |
| 2F | `SYS`  | rA, service, B, C | **calls the BIOS**: arguments in rA+1…, results from rA | 5 + cost of the service |

### Extension
| Op | Mnemonic | What it does | Cycles |
|---|---|---|---|
| 30 | `EXT` Ax | large argument for the previous instruction (`LDKX`, `SETL`) | 0 |
| 31–3F | — | **reserved** for the future | — |

**Extra costs** (the same for any instruction):
- Allocating new memory costs **1 cycle per 16 bytes** (tables, strings, closures).
- If the operation triggers a **metamethod** (`__index`, `__add`…), the instructions of that metamethod are charged.
- A BIOS function called from a variable (`local f = glCube; f()`) costs a `CALL` (10) plus the service.

## 4. BIOS services

They are the console functions, written in C. `SYS` calls them by number; the name does not stay in the cartridge.

The cost is **CPU only, just for issuing the command**. Triangles and pixels are processed by the GPU, which has its own budget: **100,000 triangles per frame**, counting all the ones sent to it (`glMesh`, primitives, `glTri`; a billboard counts 2 and a line 1). If a frame goes over, it lasts as many frames as the GPU needs (for example, 120,000 triangles: 2 frames).

| No. | Service | Cycles | | No. | Service | Cycles |
|---|---|---|---|---|---|---|
| **00** | `time` | 2 | | **47** | `glTexture` | 5 |
| 01 | `frame` | 2 | | 48 | `glTexRepeat` | 5 |
| | | | | 49 | `glSmooth` | 5 |
| 02 | `fps` | 2 | | **50** | `glIdent` | 5 |
| 03 | `print` | 10 + 1 per character | | 51 | `glPush` | 5 |
| 04 | `savedata` | 100 | | 52 | `glPop` | 5 |
| 05 | `loaddata` | 100 | | 53 | `glMove` | 5 |
| 06 | `load` | 100 + 1 per 16 bytes of code | | 54 | `glTurn` | 8 |
| 07 | `cpuuse` | 2 | | | | |
| 08 | `gpuuse` | 2 | | | | |
| **10** | `cls` | 5 | | 55 | `glSize` | 5 |
| 11 | `pset` | 3 | | **60** | `glCube` | 20 |
| 12 | `pget` | 3 | | 61 | `glPlane` | 20 |
| 13 | `line` | 10 | | 62 | `glPyramid` | 20 |
| 14 | `rect` | 10 | | 63 | `glSphere` | 20 |
| 15 | `rectf` | 10 | | 64 | `glCyl` | 20 |
| 16 | `circ` | 10 | | 65 | `glTri` | 15 |
| 17 | `circf` | 10 | | 66 | `glTriT` | 15 |
| 18 | `tri` | 10 | | 67 | `glLine` | 15 |
| 19 | `text` | 10 + 1 per character | | 68 | `glSpr` | 15 |
| 1A | `rgb` | 2 | | 69 | `glTile` | 15 |
| 1B | `font` | 10 | | | | |
| **20** | `sprdef` | 20 | | 6A | `glMkMesh` | 20 + 2 per vertex |
| 21 | `spr` | 10 | | 6B | `glMesh` | 20 |
| 22 | `image` | 10 | | 6C | `glProject` | 15 |
| 23 | `imgsize` | 2 | | **80** | `btn` | 2 |
| 24 | `grid` | 10 | | 81 | `btnp` | 2 |
| 25 | `blit` | 10 | | 82 | `key` | 2 |
| 26 | `tile` | 10 | | 83 | `keyp` | 2 |
| 27 | `sspr` | 10 | | 84 | `textin` | 5 |
| **40** | `glCam` | 10 | | 85 | `pads` | 2 |
| 41 | `glFov` | 5 | | **90** | `beep` | 10 |
| 42 | `glLight` | 5 | | 91 | `note` | 10 |
| 43 | `glAmbient` | 5 | | 92 | `sound` | 10 |
| | | | | 93 | `sfx` | 10 |
| | | | | 94 | `sfxstop` | 5 |
| 44 | `glLit` | 5 | | 6D | `glModel` | 20 + 2 per vertex of each frame |
| 45 | `glCull` | 5 | | | | |
| 46 | `glFog` | 5 | | | | |

**Groups:** 00 system · 10 2D drawing · 20 sprites and images · 40 3D state · 50 matrix · 60 3D drawing · 80 controls (4 players and keyboard) · 90 sound. The gaps stay free for new functions. A new service does not change the numbers of the existing ones, so old cartridges keep working.

**Old names:** services 07 and 08 were called `usocpu` and `usogpu` in v0.2. The translator still accepts those names and turns them into the same service numbers (`r64n dump` shows the current names), and they also exist as globals.

**Reserved names:** BIOS functions cannot be replaced (`glPop = 5` gives the error *"'glPop' is a console function: it cannot be replaced"*). That way `SYS` always calls what it says. None of the examples redefines any.

## 5. Example

```lua
function update()
  x = x + dx
  if x > 632 then
    dx = -dx
    beep(440, 2)
  end
end
```

```
r64n dump game.r64

; function 1   lines 1-7   params 0   registers 3   constants 6   upvalues 1
0000  LDG   r0, "x"               ; 3   line 2
0001  LDG   r1, "dx"              ; 3
0002  ADD   r0, r0, r1            ; 1
0003  STG   "x", r0               ; 3
0004  LDG   r0, "x"               ; 3   line 3
0005  CLT   0, k632, r0           ; 2   632 < x ?
0006  JMP   000D                  ; 1   if not, jump to the end
0007  LDG   r0, "dx"              ; 3   line 4
0008  NEG   r0, r0                ; 1
0009  STG   "dx", r0              ; 3
000A  LDK   r1, 440               ; 1   line 5
000B  LDK   r2, 2                 ; 1
000C  SYS   beep, r0, 2 arg       ; 5 + 10
000D  RET                         ; 4   line 7
```

`SYS` replaces the pair "read the global `beep`" + `CALL` that Lua generates: it is shorter and faster.

## 6. Verifier (when loading a cartridge)

The console **never** hands Lua a bytecode it did not build itself. It converts the R64 ASM to Lua bytecode and checks **all of it**; if something does not add up, it rejects the cartridge (*"invalid ROM: incorrect R64 code (function 3, instruction 18: jump outside the function)"*). It checks:
- that the opcodes, the registers (within the ones declared by the function), the constants, the upvalues, the functions and the BIOS services exist;
- that jumps land inside the function, and never in the middle of a call;
- the mandatory pairs: `LDKX`/`SETL` + `EXT`, `TFC` + `TFL`, `FORP` ↔ `FORL`, and comparisons followed by `JMP`;
- the ranges of `CALL`, `RET`, `VARG`, `CAT` and `LDN`, and that every "variable" result has a consumer right after it;
- with a **flow analysis** of the program, the types that Lua assumes without checking them:
  - `SETL` always works on a table freshly created with `NEWT`;
  - `FORL` uses a counter that only `FORP` touched;
  - `SELF` (`obj:method()`) receives a string name.

I tested it with 1.6 million randomly damaged cartridges, run under AddressSanitizer, and they did not break the console once.

**In the cartridge:** the instructions, the constants (strings are scrambled, so they cannot be read with an editor) and the line of each instruction, so errors say *"line 12"*. The source code, the comments and the names of local variables are not included.

**`SYS` with variable arguments** (`cls(rgb(1, 2, 3))`): the value of `rgb` arrives "up to the top" of the stack, and the load of `cls` goes right before the call, in a register below those values. It is the only case where something can go between the producer of the values and their consumer.

## 7. Status

- **Step 2 (done):** translator, v4 cartridge, verifier and `r64n dump`. The 5 examples give byte-for-byte identical images with and without R64 ASM.
- **Step 3 (done):** the console charges the cycles of this table, and every program goes through the R64 CPU, including v3 cartridges and `.lua` files. BIOS functions cannot be replaced: `glPop = 5`, `rawset(_G, "cls", 1)` and `setmetatable(_G, ...)` give an error.
- **Step 4 (done):** the web runs v4 cartridges with its R64 ASM interpreter (`src/r64vm.js`), with the same values and library as the rest of the web. The 5 examples look identical on the web with R64 ASM and with the source code.

CPU use measured with these costs (average frame / worst frame, of 200,000 cycles):

| Game | Average | Worst |
|---|---|---|
| Hello 3D | 0.7 % | 0.8 % |
| Star Tunnel | 1.7 % | 1.7 % |
| Platforms | 4.2 % | 4.4 % |
| Gem Forest | 15.9 % | 16.8 % |
| Dungeon 64 | 15.6 % | 21.0 % |

Charging cycle by cycle made the emulator only slightly slower: a dungeon frame went from 0.76 to 0.81 ms on a Mac.

**How it is charged (fast):** when loading, each function is split into *runs*: consecutive instructions that always execute together (up to a jump, a call or a return). The console charges the whole run when it starts and does not look again until the next one. The Lua interpreter has a single addition (`r64_run_hook` in `lua/lvm.c`): when a run starts it calls the console directly, instead of going through Lua's hook machinery; the hook is only used to pause when the frame's cycles run out. The cycles charged are exactly the same as instruction by instruction. With this and `-O3 -flto`, pure Lua runs 30 % faster than with Lua's hook per run.

## 8. Decisions made (2026-11-24)

1. **12 MHz clock**, 200,000 cycles per frame.
2. **Short English mnemonics**, as in classic asm.
3. **Reserved BIOS names:** a game cannot redefine them.
4. **The cartridge does not include the source code.**
5. **The cycle costs stay as they are**, and get adjusted after measuring on the Orange Pi.
