// Draws the forecast on the map. This runs on the graphics chip (WebGL2): the small program below,
// written in GLSL (looks a lot like C), is run for every pixel on the screen, every time it moves.
//
// For each screen pixel it looks at the 16 model points around it and blends their strengths with
// a smooth curve. Blending the strength first and picking the color afterwards is what makes
// it smooth: blending colors would give muddy edges.

import { GRID } from './hrrr.js';

/** Colors per type, from light to heavy: [dBZ, color]. Nothing under 10 dBZ is drawn: that rarely reaches the ground. */
export const COLORS = [
  { name: 'Rain', stops: [[10, '#a5e6a0'], [20, '#4fc653'], [30, '#179a2b'], [38, '#0b6b1e'], [41, '#ffe200'], [46, '#ffa000'], [50, '#f03a17'], [55, '#a80000']] },
  { name: 'Snow', stops: [[10, '#b5dcfa'], [20, '#6db4f2'], [30, '#2f7fe0'], [40, '#164bb0'], [55, '#0a2266']] },
  { name: 'Freezing rain', stops: [[10, '#dcb8f2'], [20, '#b877e0'], [30, '#9340c9'], [40, '#6c1ca3'], [55, '#430a6b']] },
  { name: 'Sleet', stops: [[10, '#fcc3dc'], [20, '#f78bbb'], [30, '#ea4c93'], [40, '#c01c6a'], [55, '#7d0a42']] },
];
const MAX_DBZ = 60;
const KEEP = 20; // pictures kept ready on the graphics chip (4 MB each)

const VERTEX = `#version 300 es
in vec2 corner;
uniform mat4 matrix;
out vec2 merc;
void main() { merc = corner; gl_Position = matrix * vec4(corner, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp usampler2D;
in vec2 merc;
uniform usampler2D codes;
uniform sampler2D colors;
uniform vec4 grid;      // west, north, step, unused
uniform ivec2 size;
uniform float smoothing;
uniform float opacity;
out vec4 result;
const float PI = 3.14159265;

// strength in dBZ, and which of the 4 types
void read(ivec2 p, out float dbz, out vec4 type) {
  uint code = texelFetch(codes, clamp(p, ivec2(0), size - 1), 0).r;
  dbz = 0.0; type = vec4(0.0);
  if (code == 0u || code > 88u) return;
  uint k = code - 1u;
  dbz = float(k % 22u) * 2.5 + 1.25;
  type[int(k / 22u)] = 1.0;
}
vec4 curve(float t) { // cubic B-spline: how much each of 4 neighbors in a row counts
  float s = 1.0 - t;
  return vec4(s * s * s, 3.0 * t * t * t - 6.0 * t * t + 4.0, 3.0 * s * s * s - 6.0 * s * s + 4.0, t * t * t) / 6.0;
}
void main() {
  float lon = merc.x * 360.0 - 180.0;
  float lat = degrees(atan(sinh(PI * (1.0 - 2.0 * merc.y))));
  vec2 at = vec2(lon - grid.x, grid.y - lat) / grid.z;
  float dbz = 0.0; vec4 types = vec4(0.0);
  if (smoothing > 0.5) {
    ivec2 base = ivec2(floor(at));
    vec4 wx = curve(fract(at.x)), wy = curve(fract(at.y));
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
      float d; vec4 t;
      read(base + ivec2(i - 1, j - 1), d, t);
      float w = wx[i] * wy[j];
      dbz += w * d; types += w * d * t;
    }
  } else {
    read(ivec2(floor(at + 0.5)), dbz, types);
    types *= dbz;
  }
  float all = types.x + types.y + types.z + types.w;
  float cover = smoothing > 0.5 ? smoothstep(8.0, 12.0, dbz) : step(10.0, dbz);
  if (all <= 0.0 || cover <= 0.0) { result = vec4(0.0); return; }
  vec3 c = vec3(0.0);
  for (int n = 0; n < 4; n++) c += types[n] / all * texture(colors, vec2(dbz / ${MAX_DBZ}.0, (float(n) + 0.5) / 4.0)).rgb;
  result = vec4(c, 1.0) * cover * opacity;
}`;

const mercX = (lon) => (lon + 180) / 360;
const mercY = (lat) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function colorTable() {
  const table = new Uint8Array(256 * 4 * 4);
  COLORS.forEach(({ stops }, row) => {
    for (let x = 0; x < 256; x++) {
      const dbz = ((x + 0.5) / 256) * MAX_DBZ;
      const next = stops.findIndex(([d]) => d > dbz);
      const hi = next < 0 ? stops.at(-1) : stops[next];
      const lo = next < 1 ? hi : stops[next - 1];
      const t = hi === lo ? 0 : (dbz - lo[0]) / (hi[0] - lo[0]);
      const a = rgb(lo[1]), b = rgb(hi[1]);
      for (let c = 0; c < 3; c++) table[(row * 256 + x) * 4 + c] = Math.round(a[c] + (b[c] - a[c]) * t);
      table[(row * 256 + x) * 4 + 3] = 255;
    }
  });
  return table;
}

/** A map layer showing one forecast picture at a time. Use setCodes(key, codes), then show(key). */
export function forecastLayer() {
  let map, gl, program, shape, palette, at = {};
  const textures = new Map(); // key → texture, oldest first
  const waiting = new Map(); // key → codes, uploaded at the next draw
  let shown = null;

  function texture(unitSetup) {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
    unitSetup();
    return t;
  }
  const filter = (how) => { for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, how); };

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  }

  return {
    id: 'forecast', type: 'custom', renderingMode: '2d',
    smooth: true, opacity: 0.78,

    onAdd(m, context) {
      map = m; gl = context;
      textures.clear(); // after a graphics hiccup the old ones are gone
      program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
      gl.linkProgram(program);
      for (const name of ['matrix', 'codes', 'colors', 'grid', 'size', 'smoothing', 'opacity']) at[name] = gl.getUniformLocation(program, name);
      const w = mercX(GRID.west), e = mercX(GRID.west + GRID.width * GRID.step);
      const n = mercY(GRID.north), s = mercY(GRID.north - GRID.height * GRID.step);
      shape = gl.createVertexArray();
      gl.bindVertexArray(shape);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([w, n, e, n, w, s, e, s]), gl.STATIC_DRAW);
      const corner = gl.getAttribLocation(program, 'corner');
      gl.enableVertexAttribArray(corner);
      gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      palette = texture(() => {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, colorTable());
        filter(gl.LINEAR);
      });
    },

    onRemove() { map = null; },

    has: (key) => textures.has(key) || waiting.has(key),
    setCodes(key, codes) { waiting.set(key, codes); map?.triggerRepaint(); },
    show(key) { shown = key; map?.triggerRepaint(); },
    clear() { for (const t of textures.values()) gl.deleteTexture(t); textures.clear(); waiting.clear(); shown = null; map?.triggerRepaint(); },

    render(_, { defaultProjectionData }) {
      for (const [key, codes] of waiting) {
        textures.set(key, texture(() => {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, GRID.width, GRID.height, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, codes);
          filter(gl.NEAREST);
        }));
      }
      waiting.clear();
      for (const key of textures.keys()) {
        if (textures.size <= KEEP) break;
        if (key !== shown) { gl.deleteTexture(textures.get(key)); textures.delete(key); }
      }
      const codes = textures.get(shown);
      if (!codes) return;
      textures.delete(shown); textures.set(shown, codes); // most recently used goes last
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, palette);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, codes);
      gl.uniform1i(at.codes, 0);
      gl.uniform1i(at.colors, 1);
      gl.uniformMatrix4fv(at.matrix, false, defaultProjectionData.mainMatrix);
      gl.uniform4f(at.grid, GRID.west, GRID.north, GRID.step, 0);
      gl.uniform2i(at.size, GRID.width, GRID.height);
      gl.uniform1f(at.smoothing, this.smooth ? 1 : 0);
      gl.uniform1f(at.opacity, this.opacity);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(shape);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
    },
  };
}
