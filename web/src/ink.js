// SPDX-License-Identifier: GPL-3.0-or-later
// Images and the material that turns them into ink. Same formula as the add-on's shader.
import { Color, DataTexture, DoubleSide, LinearFilter, LinearMipmapLinearFilter, MeshStandardMaterial, SRGBColorSpace, Vector2 } from 'three';
import { Problem } from './model.js';

export async function openImage(file) {
  const blob = new Blob([await file.arrayBuffer()], { type: file.type }); // stays readable if the file is moved later
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    throw new Problem('This image can\'t be opened here. Try a PNG, JPG or WebP.');
  } finally {
    URL.revokeObjectURL(url);
  }
  const w = img.naturalWidth || 1024, h = img.naturalHeight || 1024;
  const scale = Math.min(1, 2048 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const textures = {};
  const small = document.createElement('canvas'), fit = 72 / Math.max(canvas.width, canvas.height);
  small.width = Math.max(1, Math.round(canvas.width * fit));
  small.height = Math.max(1, Math.round(canvas.height * fit));
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  return {
    /** The image as it was, for project files. Kinds that not every browser opens become PNG. */
    async file() {
      if (/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(blob.type)) return blob;
      const full = document.createElement('canvas');
      full.width = pixels.width;
      full.height = pixels.height;
      full.getContext('2d').putImageData(pixels, 0, 0);
      return new Promise((r) => full.toBlob(r, 'image/png'));
    },
    thumb: small.toDataURL(),
    aspect: canvas.width / canvas.height,
    background: background(pixels),
    /** The image with its paper made see-through, for one way of removing the background. */
    texture: (mode) => textures[mode] ??= inkTexture(pixels, mode),
  };
}

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => (i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4));

/** Done per pixel up front, so thin lines survive when the picture is shown small. */
function inkTexture({ data, width, height }, mode) {
  const out = new Uint8Array(data);
  if (mode !== 'keep') {
    const fade = Math.max(1, Math.min(width, height) * 0.02);
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i += 4) {
        // The palest channel decides, so yellow or pink ink isn't taken for paper.
        const v = LINEAR[mode === 'black' ? Math.max(out[i], out[i + 1], out[i + 2]) : Math.min(out[i], out[i + 1], out[i + 2])];
        const paper = Math.min(Math.max((v - 0.1) / 0.414, 0), 1);
        const edge = Math.min(1, Math.min(x + 1, y + 1, width - x, height - y) / fade);
        out[i + 3] *= (mode === 'black' ? paper : 1 - paper) * edge;
      }
    }
  }
  bleed(out, width, height);
  const map = new DataTexture(out, width, height);
  map.colorSpace = SRGBColorSpace;
  map.flipY = true;
  map.generateMipmaps = true;
  map.minFilter = LinearMipmapLinearFilter;
  map.magFilter = LinearFilter;
  map.anisotropy = 8;
  map.needsUpdate = true;
  return map;
}

/** Looks along the image border: see-through, dark or light. */
/** Gives see-through pixels the color of the ink around them, so edges get no pale halo. */
function bleed(px, width, height) {
  const cell = 12, w = Math.ceil(width / cell), h = Math.ceil(height / cell);
  const sums = new Float64Array(w * h * 4), all = [0, 0, 0, 1e-6];
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const a = px[i + 3], at = (Math.floor(y / cell) * w + Math.floor(x / cell)) * 4;
      if (!a) continue;
      for (let c = 0; c < 3; c++) { sums[at + c] += px[i + c] * a; all[c] += px[i + c] * a; }
      sums[at + 3] += a;
      all[3] += a;
    }
  }
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const own = Math.min(1, px[i + 3] / 100);
      if (own === 1) continue;
      const at = (Math.floor(y / cell) * w + Math.floor(x / cell)) * 4;
      const from = sums[at + 3] ? sums : all, k = sums[at + 3] ? at : 0;
      for (let c = 0; c < 3; c++) px[i + c] = px[i + c] * own + from[k + c] / from[k + 3] * (1 - own);
    }
  }
}

function background({ data, width: w, height: h }) {
  let clear = 0, light = 0, n = 0;
  for (let i = 0; i < 40; i++) {
    const t = i / 39;
    for (const [x, y] of [[t, 0], [t, 1], [0, t], [1, t]]) {
      const at = (Math.round(x * (w - 1)) + Math.round(y * (h - 1)) * w) * 4;
      const [r, g, b, a] = data.subarray(at, at + 4);
      if (a < 128) clear++;
      light += (r + g + b) / 765;
      n++;
    }
  }
  if (clear > n / 2) return 'keep';
  return light / n < 0.35 ? 'black' : 'white';
}

export function inkMaterial(map) {
  const uniforms = {
    uFlip: { value: new Vector2() }, uStrength: { value: 2.5 }, uOpacity: { value: 1 },
    uKeepColor: { value: 1 }, uInk: { value: new Color() }, uSelected: { value: 0 },
  };
  const material = new MeshStandardMaterial({
    map, transparent: true, depthWrite: false, side: DoubleSide, roughness: 0.55,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec2 uFlip; uniform float uStrength, uOpacity, uKeepColor, uSelected; uniform vec3 uInk;`)
      .replace('#include <map_fragment>', `
        vec2 artUv = mix(vMapUv, 1.0 - vMapUv, uFlip);
        vec4 art = texture2D(map, artUv);
        float ink = min(art.a * uStrength, 1.0);
        diffuseColor = vec4(mix(uInk, art.rgb, uKeepColor), ink * uOpacity);`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
        vec2 px = min(vMapUv, 1.0 - vMapUv) / max(fwidth(vMapUv), vec2(1e-6));
        if (uSelected > 0.5 && min(px.x, px.y) < 2.5 * uSelected) gl_FragColor = vec4(0.913, 0.191, 0.023, 1.0);`);
  };
  material.userData.uniforms = uniforms;
  return material;
}

export function applyLook(material, t, art) {
  material.map = art.texture(t.look.background);
  const u = material.userData.uniforms;
  u.uFlip.value.set(t.flipX ? 1 : 0, t.flipY ? 1 : 0);
  u.uStrength.value = t.look.background === 'keep' ? 1 : t.look.strength;
  u.uOpacity.value = t.look.opacity;
  u.uKeepColor.value = t.look.color ? 1 : 0;
  u.uInk.value.set(t.look.ink);
}
