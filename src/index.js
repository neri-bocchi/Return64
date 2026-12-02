// Return64 - loader for Node.js (CLI and tests)
for (const f of ['api', 'parser', 'runtime', 'compiler', 'r64vm', 'rom', 'model', 'sound', 'font', 'gpu', 'glr', 'io', 'machine']) require('./' + f + '.js');
module.exports = globalThis.R64;
