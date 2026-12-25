// SPDX-License-Identifier: GPL-3.0-or-later
// Opens 3D files and turns them into one clean surface that tattoos can walk on.
import { Box3, BufferAttribute, BufferGeometry, Group, LoadingManager, Matrix4, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBVH } from 'three-mesh-bvh';
import { Skin } from './wrap.js';

export const HEIGHT = 1.8; // every model is shown at this size
/** An error whose message is meant for the person using the page. */
export class Problem extends Error {}
const KINDS = ['glb', 'gltf', 'fbx', 'obj', 'stl'];
const extension = (name) => name.split('.').pop().toLowerCase();
export const isModel = (file) => KINDS.includes(extension(file.name));

async function gltfLoader(manager) {
  const [{ GLTFLoader }, { DRACOLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/loaders/DRACOLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ]);
  const draco = new DRACOLoader().setDecoderPath(new URL('draco/', document.baseURI).href);
  return new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
}

export async function openUrl(url) {
  return (await (await gltfLoader()).loadAsync(url)).scene;
}

/** Reads the first 3D file. The others (textures, .bin) are handed to it when it asks for them. */
export async function openFiles(files) {
  const main = files.find(isModel);
  if (!main) throw new Problem('Choose a GLB, GLTF, FBX, OBJ or STL file.');
  const urls = new Map(files.map((f) => [f.name.toLowerCase(), URL.createObjectURL(f)]));
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (/^(blob|data):/.test(url) && !url.startsWith('blob:' + location.origin + '/')) return url;
    const name = decodeURIComponent(url.split(/[\\/]/).pop()).toLowerCase();
    return urls.get(name) ?? url;
  });
  const url = urls.get(main.name.toLowerCase());
  const kind = extension(main.name);
  if (kind === 'glb' || kind === 'gltf') return (await (await gltfLoader(manager)).loadAsync(url)).scene;
  if (kind === 'fbx') {
    const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
    return new FBXLoader(manager).loadAsync(url);
  }
  if (kind === 'obj') {
    const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
    return new OBJLoader(manager).loadAsync(url);
  }
  const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
  const group = new Group().add(new Mesh(await new STLLoader(manager).loadAsync(url)));
  group.rotation.x = -Math.PI / 2; // STL files are nearly always Z up
  return group;
}

/** Stands the model on the floor at a fixed height and builds its surface. */
export function prepare(source, turn = new Matrix4()) {
  const root = new Group();
  const inner = new Group();
  inner.applyMatrix4(turn);
  inner.add(source);
  root.add(inner);
  root.updateMatrixWorld(true);

  const meshes = [];
  source.traverse((o) => { if (o.isMesh && o.geometry?.attributes.position) meshes.push(o); });
  let count = 0, corners = 0, textured = false;
  for (const m of meshes) {
    count += m.geometry.attributes.position.count;
    corners += m.geometry.index?.count ?? m.geometry.attributes.position.count;
    for (const mat of [m.material].flat()) if (mat?.map || mat?.vertexColors) textured = true;
  }
  if (corners < 3) throw new Problem('This file has no surface to put a tattoo on.');

  const position = new Float32Array(count * 3), index = new Uint32Array(corners);
  const p = new Vector3();
  let v = 0, i = 0;
  for (const m of meshes) {
    const n = m.geometry.attributes.position.count, idx = m.geometry.index;
    if (m.isSkinnedMesh) m.skeleton.update();
    for (let k = 0; k < n; k++) m.getVertexPosition(k, p).applyMatrix4(m.matrixWorld).toArray(position, (v + k) * 3);
    const flip = m.matrixWorld.determinant() < 0;
    const total = Math.floor((idx?.count ?? n) / 3) * 3;
    for (let k = 0; k < total; k += 3) {
      const [a, b, c] = [k, k + 1, k + 2].map((q) => v + (idx ? idx.getX(q) : q));
      index[i++] = a; index[i++] = flip ? c : b; index[i++] = flip ? b : c;
    }
    v += n;
  }

  const box = new Box3().setFromArray(position), size = box.getSize(new Vector3()), mid = box.getCenter(new Vector3());
  const longest = Math.max(size.x, size.y, size.z);
  if (!(longest > 0) || !Number.isFinite(longest)) throw new Problem('This file has no surface to put a tattoo on.');
  const scale = HEIGHT / longest;
  // Characters are modelled around their origin, so mirroring uses it when it is close to the middle.
  const middle = Math.abs(mid.x) < size.x * 0.1 ? 0 : mid.x;
  const fit = new Matrix4().makeScale(scale, scale, scale)
    .multiply(new Matrix4().makeTranslation(-middle, -box.min.y, -mid.z));
  root.applyMatrix4(fit);
  root.updateMatrixWorld(true);

  if (textured) for (const m of meshes) m.material = Array.isArray(m.material) ? m.material.map(matte) : matte(m.material);

  let geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setIndex(new BufferAttribute(index.subarray(0, i), 1));
  geometry.applyMatrix4(fit);
  geometry = mergeVertices(geometry, 1e-5);
  if (volume(geometry) < 0) for (let k = 0, a = geometry.index.array; k < a.length; k += 3) [a[k + 1], a[k + 2]] = [a[k + 2], a[k + 1]];
  geometry.computeVertexNormals();
  const bvh = new MeshBVH(geometry);
  const place = fit.clone().multiply(turn); // from the file's own space to the scene
  return { root, place, geometry, bvh, textured, skin: new Skin(geometry, bvh), box: new Box3().setFromBufferAttribute(geometry.attributes.position) };
}

/** Matte version of a material. Shiny and metal ones look black without a room to reflect. */
function matte(m) {
  if (!m) return m;
  return new MeshStandardMaterial({
    map: m.map ?? null, color: m.map ? '#ffffff' : m.color ?? '#ffffff', normalMap: m.normalMap ?? null, vertexColors: m.vertexColors,
    flatShading: !!m.flatShading, side: m.side, transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest, roughness: 0.65,
  });
}

/** Negative when the faces point inward. */
function volume(geometry) {
  const p = geometry.attributes.position, idx = geometry.index;
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  let sum = 0;
  for (let i = 0; i < idx.count; i += 3) {
    a.fromBufferAttribute(p, idx.getX(i)); b.fromBufferAttribute(p, idx.getX(i + 1)); c.fromBufferAttribute(p, idx.getX(i + 2));
    sum += a.dot(b.cross(c));
  }
  return sum;
}
