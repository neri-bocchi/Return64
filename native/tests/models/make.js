// Generates the glModel test .glb files: node native/tests/models/make.js
//  cube.glb: 1 m cube, 4 faces with a 2x2 PNG texture (red, blue, yellow, white) and 2 in plain green
//  wave.glb: a plane of 2 triangles with a morph target that raises it 1 m, animated from 0 to 1 in 1 second
const fs = require('fs');
const path = require('path');
const { encodePNG } = require('../../../cli/png.js');

function glb(gltf, bin) {
  while (bin.length % 4) bin = Buffer.concat([bin, Buffer.from([0])]);
  gltf.buffers = [{ byteLength: bin.length }];
  let json = Buffer.from(JSON.stringify(gltf));
  while (json.length % 4) json = Buffer.concat([json, Buffer.from(' ')]);
  const h = Buffer.alloc(12), hj = Buffer.alloc(8), hb = Buffer.alloc(8);
  h.writeUInt32LE(0x46546C67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  hj.writeUInt32LE(json.length, 0); hj.writeUInt32LE(0x4E4F534A, 4);
  hb.writeUInt32LE(bin.length, 0); hb.writeUInt32LE(0x004E4942, 4);
  return Buffer.concat([h, hj, json, hb, bin]);
}
// builds the binary and the bufferViews/accessors
function build() {
  const parts = [], views = [], accs = [];
  let off = 0;
  const put = (buf) => { while (off % 4) { parts.push(Buffer.from([0])); off++; } parts.push(buf); views.push({ buffer: 0, byteOffset: off, byteLength: buf.length }); off += buf.length; return views.length - 1; };
  const f32 = (arr, type, extra) => { const b = Buffer.alloc(arr.length * 4); arr.forEach((v, i) => b.writeFloatLE(v, i * 4)); accs.push(Object.assign({ bufferView: put(b), componentType: 5126, count: arr.length / { SCALAR: 1, VEC2: 2, VEC3: 3 }[type], type }, extra || {})); return accs.length - 1; };
  const u16 = (arr) => { const b = Buffer.alloc(arr.length * 2); arr.forEach((v, i) => b.writeUInt16LE(v, i * 2)); accs.push({ bufferView: put(b), componentType: 5123, count: arr.length, type: 'SCALAR' }); return accs.length - 1; };
  return { parts, views, accs, put, f32, u16, bin: () => Buffer.concat(parts) };
}

// ---- cube ----
{
  const A = build();
  // faces: +z, -z, +x, -x textured; +y, -y green
  const faces = [
    [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]],
    [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]],
    [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]],
    [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]],
    [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]],
    [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]],
  ];
  const pt = [], uv = [], it = [], pl = [], il = [];
  faces.forEach((c, k) => {
    const tex = k < 4, P = tex ? pt : pl, I = tex ? it : il, b = P.length / 3;
    c.forEach(v => P.push(...v));
    if (tex) uv.push(0, 1, 1, 1, 1, 0, 0, 0);
    I.push(b, b + 1, b + 2, b, b + 2, b + 3);   // counterclockwise seen from outside, as glTF requires
  });
  const rgba = Buffer.from([255, 0, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255, 255, 255, 255, 255]);
  const png = encodePNG(2, 2, rgba);
  const img = A.put(png);
  const gltf = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, translation: [0, 0.5, 0] }],
    images: [{ bufferView: img, mimeType: 'image/png' }], textures: [{ source: 0 }],
    materials: [{ name: 'die', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, { name: 'green', pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 1] } }],
    meshes: [{ primitives: [
      { attributes: { POSITION: A.f32(pt, 'VEC3', { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }), TEXCOORD_0: A.f32(uv, 'VEC2') }, indices: A.u16(it), material: 0 },
      { attributes: { POSITION: A.f32(pl, 'VEC3', { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }) }, indices: A.u16(il), material: 1 },
    ] }],
  };
  gltf.bufferViews = A.views; gltf.accessors = A.accs;
  fs.writeFileSync(path.join(__dirname, 'cube.glb'), glb(gltf, A.bin()));
}

// ---- wave ----
{
  const A = build();
  const pos = [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], delta = [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0];
  const gltf = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] } }],
    meshes: [{ weights: [0], primitives: [{ attributes: { POSITION: A.f32(pos, 'VEC3', { min: [-1, 0, -1], max: [1, 0, 1] }) },
      targets: [{ POSITION: A.f32(delta, 'VEC3', { min: [0, 0, 0], max: [0, 1, 0] }) }], indices: A.u16([0, 2, 1, 0, 3, 2]), material: 0 }] }],
  };
  const times = A.f32([0, 1], 'SCALAR', { min: [0], max: [1] }), weights = A.f32([0, 1], 'SCALAR');
  gltf.animations = [{ channels: [{ sampler: 0, target: { node: 0, path: 'weights' } }], samplers: [{ input: times, output: weights, interpolation: 'LINEAR' }] }];
  gltf.bufferViews = A.views; gltf.accessors = A.accs;
  fs.writeFileSync(path.join(__dirname, 'wave.glb'), glb(gltf, A.bin()));
}
console.log('OK  cube.glb, wave.glb');
