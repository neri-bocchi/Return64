// Return64 - shared definitions: console API, constants, palette and errors.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});

  R64.VERSION = '0.2.0';
  R64.SCREEN_W = 640;   // default resolution
  R64.SCREEN_H = 480;
  R64.MAX_W = 640;      // maximum allowed with "-- res: WxH"
  R64.MAX_H = 480;

  // Console API (on top of the Lua standard library).
  // [name, signature, description, category]
  R64.API = [
    // System
    ['time', '()', 'Seconds of game time elapsed (frame / fps)', 'system'],
    ['frame', '()', 'Current frame number', 'system'],
    ['fps', '()', 'Actual measured FPS', 'system'],
    ['cpuuse', '()', 'Share of the CPU frame used so far (1 = the 200,000 cycles; more than 1 = the frame overran)', 'system'],
    ['gpuuse', '()', 'Share of the GPU budget used in this frame (1 = 100,000 triangles)', 'system'],
    ['savedata', '(key, value)', 'Saves a persistent value (number, string, boolean or table)', 'system'],
    ['loaddata', '(key)', 'Reads a saved value (or nil)', 'system'],
    // 2D graphics
    ['cls', '([c])', 'Clears the screen and the z-buffer', '2d'],
    ['pset', '(x, y, c)', 'Draws a pixel', '2d'],
    ['pget', '(x, y)', 'Color of a pixel as 0xRRGGBBFF (palette cartridges: approximate palette index)', '2d'],
    ['line', '(x1, y1, x2, y2, c)', 'Line', '2d'],
    ['rect', '(x, y, w, h, c)', 'Rectangle (outline)', '2d'],
    ['rectf', '(x, y, w, h, c)', 'Filled rectangle', '2d'],
    ['circ', '(x, y, r, c)', 'Circle (outline)', '2d'],
    ['circf', '(x, y, r, c)', 'Filled circle', '2d'],
    ['tri', '(x1, y1, x2, y2, x3, y3, c)', 'Filled 2D triangle', '2d'],
    ['text', '(s, x, y, [c], [scale])', 'Draws text (3x5 font; scale 2 by default at 640x480). Returns the width. With a custom font and no color it uses the colors of the image', '2d'],
    ['font', '(img, width, height, [first], [spacing], [fixed])', 'Uses an image as the font: a grid of width x height letters starting at character first (32 = space). font() goes back to the console font', '2d'],
    ['rgb', '(r, g, b, [a])', 'Color 0xRRGGBBAA from 0-255 components (a = 255 by default). Palette cartridges: palette index from 0-3 components', '2d'],
    ['sprdef', '(id, width, data, palette)', 'Defines a sprite: each character 0-9/a-f picks a color (0xRRGGBBAA, alpha allowed) from the palette table ("0" = the first one), "." is transparent', '2d'],
    ['spr', '(id, x, y, [scale], [flip])', 'Draws a sprite', '2d'],
    // PNG images
    ['image', '(name)', 'Id of an image in the cartridge ("hero" for hero.png), or nil', 'img'],
    ['imgsize', '(img)', 'Width and height of the image', 'img'],
    ['blit', '(img, x, y, [scale], [flip])', 'Draws the whole image. img can be the id or the name', 'img'],
    ['grid', '(img, width, [height])', 'Splits the image into cells (sprite sheet)', 'img'],
    ['tile', '(img, n, x, y, [scale], [flip])', 'Draws cell n (from 1, left to right and top to bottom)', 'img'],
    ['sspr', '(img, sx, sy, sw, sh, x, y, [w], [h], [flip])', 'Draws a region of the image, stretched to w x h if given', 'img'],
    ['glTile', '(img, n, x, y, z, size)', 'Cell n as a 3D billboard (always faces the camera)', 'img'],
    ['glTexture', '(img, [cell])', 'Texture for the following primitives and meshes (one grid cell if given). glTexture(nil) goes back to flat color', 'img'],
    ['glTexRepeat', '(u, [v])', 'Repeats the texture u x v times on each face (e.g. large floors)', 'img'],
    ['glTriT', '(x1,y1,z1,u1,v1, x2,y2,z2,u2,v2, x3,y3,z3,u3,v3)', 'Textured 3D triangle (u, v from 0 to 1)', 'img'],
    // 3D graphics
    ['glCam', '(ex, ey, ez, tx, ty, tz)', 'Camera: position and the point it looks at', '3d'],
    ['glFov', '(degrees)', 'Vertical field of view', '3d'],
    ['glLight', '(dx, dy, dz)', 'Direction towards the light', '3d'],
    ['glAmbient', '(a)', 'Ambient light 0..1', '3d'],
    ['glLit', '(on)', 'Turns lighting on/off', '3d'],
    ['glCull', '(on)', 'Turns back-face culling on/off', '3d'],
    ['glFog', '(near, far, c)', 'Linear fog (c = -1 turns it off)', '3d'],
    ['glIdent', '()', 'Resets the model transform', '3d'],
    ['glPush', '()', 'Saves the current transform', '3d'],
    ['glPop', '()', 'Restores the saved transform', '3d'],
    ['glMove', '(x, y, z)', 'Translates', '3d'],
    ['glTurn', '(ax, ay, az)', 'Rotates (radians)', '3d'],
    ['glSize', '(sx, [sy], [sz])', 'Scales', '3d'],
    ['glCube', '(c)', 'Unit cube', '3d'],
    ['glPlane', '(c)', 'Unit horizontal plane (XZ)', '3d'],
    ['glPyramid', '(c)', 'Unit pyramid', '3d'],
    ['glSphere', '(c)', 'Unit sphere (low poly)', '3d'],
    ['glCyl', '(c)', 'Unit cylinder', '3d'],
    ['glTri', '(x1,y1,z1, x2,y2,z2, x3,y3,z3, c)', '3D triangle', '3d'],
    ['glLine', '(x1,y1,z1, x2,y2,z2, c)', '3D line', '3d'],
    ['glSpr', '(id, x, y, z, size)', 'Billboard sprite in 3D', '3d'],
    ['glMkMesh', '(data, [uv])', 'Creates a mesh from {x1,y1,z1, x2,y2,z2, x3,y3,z3, c, ...}; optional uv: {u1,v1, u2,v2, u3,v3, ...} per triangle. Up to 20000 triangles per mesh and 512 meshes; uses VRAM (40 bytes per triangle, 64 with UV, out of 64 MB; 37/61 in palette cartridges). Returns its id', '3d'],
    ['glMesh', '(id, [c])', 'Draws a mesh (glModel meshes with a texture use it on their own)', '3d'],
    ['glModel', '(name, [{height=, scale=, rotate=}])', 'Builds the mesh of a .glb model in the cartridge (game/name.glb), standing on y = 0 and centered; height in meters or scale, rotate in degrees. If it is animated it returns a list with one id per frame (16); otherwise, the id for glMesh', '3d'],
    ['glProject', '(x, y, z)', 'Projects to the screen: returns sx, sy, z (or nil if it is behind)', '3d'],
    // Input
    ['btn', '(button, [player])', 'true while the button is held. player: 1 to 4 (1 by default; the keyboard is player 1)', 'input'],
    ['btnp', '(button, [player])', 'true only on the frame the button is pressed', 'input'],
    ['pads', '()', 'Number of connected gamepads (each one is a player, up to 4)', 'input'],
    ['key', '(key)', 'true while the key is held: "a".."z", "0".."9", "space", "enter", "tab", "backspace", "delete", "up", "down", "left", "right", "shift", "ctrl", "alt", "f1".."f12", ",", ".", "-"', 'input'],
    ['keyp', '(key)', 'true only on the frame the key is pressed', 'input'],
    ['textin', '()', 'Text typed on the keyboard in this frame (with accents and other non-ASCII letters); "" if nothing was typed', 'input'],
    // Sound
    ['beep', '(freq, dur, [wave], [vol])', 'Tone. wave: 0 square 1 triangle 2 sawtooth 3 sine 4 noise', 'sound'],
    ['note', '(note, dur, [wave], [vol])', 'Plays a note like "C4", "F#3"', 'sound'],
    ['sound', '(name)', 'Id of a recorded sound in the cartridge ("jump" for jump.wav), or nil', 'sound'],
    ['sfx', '(snd, [vol], [speed], [loop])', 'Plays a recorded sound (id or name). vol 0..1 (1 by default), speed 1 = normal (2 = an octave higher), loop = true repeats it until sfxstop. Uses one of the 8 voices. Returns a handle for sfxstop', 'sound'],
    ['sfxstop', '([handle])', 'Stops a sound started with sfx; with no handle, all of them', 'sound'],
  ];

  // Backward compatibility: Spanish names from v0.2 (do not use in new code).
  // Old name -> current name. They are the same console functions (same BIOS service number).
  R64.API_ALIASES = { usocpu: 'cpuuse', usogpu: 'gpuuse' };

  R64.NATIVE_NAMES = new Set(R64.API.map(a => a[0]).concat(Object.keys(R64.API_ALIASES)));

  // Available Lua standard library (for the IDE reference)
  R64.LUA_STDLIB = {
    base: ['assert', 'error', 'getmetatable', 'ipairs', 'load', 'next', 'pairs', 'pcall', 'print', 'rawequal', 'rawget',
      'rawlen', 'rawset', 'select', 'setmetatable', 'tonumber', 'tostring', 'type', 'unpack', 'xpcall', '_G', '_VERSION'],
    string: ['byte', 'char', 'find', 'format', 'gmatch', 'gsub', 'len', 'lower', 'match', 'rep', 'reverse', 'sub', 'upper'],
    table: ['concat', 'insert', 'pack', 'remove', 'sort', 'unpack'],
    math: ['abs', 'acos', 'asin', 'atan', 'ceil', 'cos', 'deg', 'exp', 'floor', 'fmod', 'huge', 'log', 'max', 'maxinteger',
      'min', 'mininteger', 'modf', 'pi', 'rad', 'random', 'randomseed', 'sin', 'sqrt', 'tan', 'tointeger', 'type', 'ult'],
    os: ['clock', 'time'],
  };

  // Global constants (SW and SH depend on the cartridge resolution)
  R64.CONSTANTS = {
    LEFT: 0, RIGHT: 1, UP: 2, DOWN: 3, BTN_A: 4, BTN_B: 5, BTN_X: 6, BTN_Y: 7, START: 8,
    BLACK: 0, DBLUE: 2, BLUE: 3, DGREEN: 8, TEAL: 10, SKY: 27, GREEN: 12, LIME: 44,
    CYAN: 15, DRED: 32, PURPLE: 34, BROWN: 36, GRAY: 21, LGRAY: 42, RED: 48,
    MAGENTA: 51, ORANGE: 56, PINK: 58, YELLOW: 60, CREAM: 62, WHITE: 63,
  };

  // Colors of RGBA cartridges (version 5/6): 0xRRGGBBAA, same RGB as the palette constants, plus TRANSPARENT.
  // Palette cartridges (version 2-4, or a source with "-- colors: palette") keep the indices above.
  R64.COLOR_CONSTANTS_RGBA = {
    BLACK: 0x000000FF, DBLUE: 0x0000AAFF, BLUE: 0x0000FFFF, DGREEN: 0x00AA00FF, TEAL: 0x00AAAAFF, GREEN: 0x00FF00FF,
    CYAN: 0x00FFFFFF, GRAY: 0x555555FF, SKY: 0x55AAFFFF, DRED: 0xAA0000FF, PURPLE: 0xAA00AAFF, BROWN: 0xAA5500FF,
    LGRAY: 0xAAAAAAFF, LIME: 0xAAFF00FF, RED: 0xFF0000FF, MAGENTA: 0xFF00FFFF, ORANGE: 0xFFAA00FF, PINK: 0xFFAAAAFF,
    YELLOW: 0xFFFF00FF, CREAM: 0xFFFFAAFF, WHITE: 0xFFFFFFFF, TRANSPARENT: 0x00000000,
  };
  // Global constants of a cartridge in the given color mode ('palette' or 'rgba')
  R64.constantsFor = function (colors) {
    return colors === 'rgba' ? Object.assign({}, R64.CONSTANTS, R64.COLOR_CONSTANTS_RGBA) : R64.CONSTANTS;
  };

  // Palette: 64 colors = 4 levels per channel (index = r*16 + g*4 + b)
  R64.makePalette = function () {
    const rgb = new Uint8Array(64 * 3);
    for (let i = 0; i < 64; i++) {
      rgb[i * 3] = ((i >> 4) & 3) * 85;
      rgb[i * 3 + 1] = ((i >> 2) & 3) * 85;
      rgb[i * 3 + 2] = (i & 3) * 85;
    }
    return rgb;
  };

  R64.CompileError = class CompileError extends Error {
    constructor(msg, line, col) {
      super(msg);
      this.name = 'CompileError';
      this.line = line; this.col = col;
    }
    toString() { return `Compile error (line ${this.line}): ${this.message}`; }
  };

  R64.RuntimeError = class RuntimeError extends Error {
    constructor(msg, line) {
      super(msg);
      this.name = 'RuntimeError';
      this.line = line;
    }
    toString() { return `Runtime error (line ${this.line}): ${this.message}`; }
  };
})();
