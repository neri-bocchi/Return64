'use strict';
// Lua libraries for "-- include: name": they are searched, in order, in the game's folder (game/name.lua),
// in lib/ next to the game and in lib/ one level up (examples/../lib/name.lua).
const fs = require('fs');
const path = require('path');

// Backward compatibility: Spanish library names from v0.2 (do not use in new code).
// "-- include: fisica" loads physics.lua (the compiler still binds the local variable `fisica`).
const LIB_ALIASES = { fisica: 'physics' };

function findLib(luaFile, name) {
  const dir = path.dirname(luaFile);
  const find = (n) => {
    const places = [
      path.join(luaFile.replace(/\.lua$/, ''), n + '.lua'),
      path.join(dir, 'lib', n + '.lua'),
      path.join(dir, '..', 'lib', n + '.lua'),
    ];
    for (const f of places) if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
    return null;
  };
  const text = find(name);
  if (text == null && LIB_ALIASES[name]) return find(LIB_ALIASES[name]);
  return text;
}

// function name -> text, for R64.compile(src, { libs })
function libsFor(luaFile) { return (name) => findLib(luaFile, name); }

// all the libraries in a folder, e.g. lib/ (for the IDE)
function allLibs(dir) {
  const libs = {};
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.lua')).sort()) {
      libs[f.replace(/\.lua$/, '')] = fs.readFileSync(path.join(dir, f), 'utf8');
    }
  }
  return libs;
}

module.exports = { findLib, libsFor, allLibs };
