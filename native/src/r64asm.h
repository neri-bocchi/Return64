/* Return64 Native - R64 CPU (see CPU.md)
 *
 *   r64_compile  Lua code -> official Lua 5.3 compiler -> bytecode -> R64 ASM
 *   r64_save     R64 ASM -> bytes for the v4 cartridge      r64_load  the reverse, with limits
 *   r64_to_lua   R64 ASM -> VERIFIED Lua 5.3 bytecode (the only thing the console runs)
 *   r64_dump     disassembler
 */
#ifndef R64ASM_H
#define R64ASM_H
#include <stdio.h>
#include <stdint.h>
#include <stddef.h>

typedef struct R64Prog R64Prog;

int r64_compile(const char *src, size_t len, R64Prog **out, char *err, size_t errlen);
int r64_save(const R64Prog *p, uint8_t **out, size_t *len);
int r64_load(const uint8_t *data, size_t len, R64Prog **out, char *err, size_t errlen);
/* cycles of each instruction of the generated Lua bytecode (functions in bytecode order) */
typedef struct { int nfuncs; int *ncode; uint16_t **cost; } R64Costs;
int r64_to_lua(const R64Prog *p, uint8_t **chunk, size_t *len, R64Costs **costs, char *err, size_t errlen);
void r64_costs_free(R64Costs *c);
/* cycles of an untranslated Lua instruction (code loaded with load) */
int r64_lua_op_cost(int lua_op);
void r64_dump(const R64Prog *p, FILE *out);
void r64_info(const R64Prog *p, int *nfuncs, int *ninstr);
void r64_free(R64Prog *p);

/* BIOS services: name by number (NULL if it does not exist) */
const char *r64_bios_name(int n);
/* number and cycles of a service by name; -1 if it is not a BIOS service */
int r64_bios_lookup(const char *name, int *cyc);

#endif
