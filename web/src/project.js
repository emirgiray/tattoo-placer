// SPDX-License-Identifier: GPL-3.0-or-later
// Project files: a zip with project.json, the images and, when it isn't the base human, the model.
import { Problem } from './model.js';

const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };
const LIMIT = 1e9; // bytes, unpacked
export const isProject = (file) => /\.tattoo(\.zip)?$/i.test(file.name);
const zip = () => import('three/addons/libs/fflate.module.js');

/** images: id -> Blob. model: null for the base human, or { files, turn }. */
export async function pack({ tattoos, images, model, color }) {
  const { zipSync, strToU8 } = await zip();
  const out = {}, names = {};
  for (const [id, blob] of images) {
    const kind = Object.keys(TYPES).find((k) => TYPES[k] === blob.type) ?? 'png';
    names[id] = `images/${id}.${kind}`;
    out[names[id]] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }]; // already compressed
  }
  for (const f of model?.files ?? []) out[`model/${f.name}`] = [new Uint8Array(await f.arrayBuffer()), { level: 3 }];
  const info = { app: 'tattoo-placer', version: 1, model: model && { turn: model.turn }, color, images: names, tattoos };
  out['project.json'] = strToU8(JSON.stringify(info, null, 1));
  return new Blob([zipSync(out)], { type: 'application/octet-stream' });
}

/** The reverse of pack(). Everything in the file is checked, because it may come from someone else. */
export async function unpack(file) {
  const { unzipSync, strFromU8 } = await zip();
  let parts, info;
  try {
    let total = 0;
    parts = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (f) => {
      total += f.originalSize;
      if (total > LIMIT) throw new Problem('This project is too large to open.');
      return true;
    } });
    info = JSON.parse(strFromU8(parts['project.json']));
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem('This isn\'t a Tattoo Placer project, or the file is damaged.');
  }
  if (info?.app !== 'tattoo-placer' || !Array.isArray(info.tattoos)) throw new Problem('This isn\'t a Tattoo Placer project.');
  if (info.version > 1) throw new Problem('This project was made with a newer version. Reload this page and try again.');

  const images = new Map(), tattoos = [];
  for (const raw of info.tattoos) {
    const t = clean(raw);
    const path = Object.hasOwn(info.images ?? {}, t.art) ? info.images[t.art] : null;
    const bytes = typeof path === 'string' && Object.hasOwn(parts, path) ? parts[path] : null;
    if (!bytes) throw new Problem('An image is missing from this project.');
    if (!images.has(t.art)) images.set(t.art, new Blob([bytes], { type: TYPES[path.split('.').pop()] ?? 'image/png' }));
    tattoos.push(t);
  }
  let model = null;
  if (info.model) {
    const files = Object.keys(parts).filter((p) => p.startsWith('model/') && p.length > 6).map((p) => new File([parts[p]], p.slice(6)));
    const turn = numbers(info.model.turn, 16);
    if (!files.length || !turn) throw new Problem('The model is missing from this project.');
    model = { files, turn };
  }
  return { tattoos, images, model, color: hex(info.color, null) };
}

const numbers = (a, n) => (Array.isArray(a) && a.length === n && a.every(Number.isFinite) ? a.slice() : null);
const between = (x, low, high, other) => (Number.isFinite(x) ? Math.min(Math.max(x, low), high) : other);
const hex = (c, other) => (/^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : other);

function clean(t) {
  const point = numbers(t?.point, 3), up = numbers(t?.up, 3), l = t?.look ?? {};
  if (!point || !up) throw new Problem('This project is damaged.');
  const home = numbers(t.home?.point, 3) && numbers(t.home?.up, 3) ? { point: t.home.point, up: t.home.up } : null;
  return {
    art: String(t.art), name: String(t.name ?? 'Image').slice(0, 200), hidden: !!t.hidden, point, up,
    size: between(t.size, 0.02, 0.9, 0.16), rotation: between(t.rotation, -1000, 1000, 0),
    follow: !!t.follow, mirror: !!t.mirror, flipX: !!t.flipX, flipY: !!t.flipY,
    look: {
      background: ['white', 'black', 'keep'].includes(l.background) ? l.background : 'keep',
      strength: between(l.strength, 0.5, 8, 2.5), opacity: between(l.opacity, 0.1, 1, 1), color: l.color !== false, ink: hex(l.ink, '#15181c'),
    },
    ...(home && { home }),
  };
}
