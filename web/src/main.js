// SPDX-License-Identifier: GPL-3.0-or-later
import {
  Color, DirectionalLight, HemisphereLight, MathUtils, Matrix4, Mesh, MeshStandardMaterial, NeutralToneMapping,
  PerspectiveCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { WrapGeometry, flatten } from './wrap.js';
import { HEIGHT, Problem, isModel, openFiles, openUrl, prepare } from './model.js';
import { isProject, pack, unpack } from './project.js';
import { applyLook, inkMaterial, openImage } from './ink.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const FINE = [32, 40], QUICK = [14, 18]; // points per side, steps to the border
const SIZE = { min: 0.02, max: 0.9 };

// ------------------------------------------------------------------ scene
let renderer;
try {
  renderer = new WebGLRenderer({ canvas, antialias: true });
} catch (e) {
  $('loading').textContent = 'This browser can\'t show 3D. Turn on hardware acceleration or try another browser.';
  throw e;
}
renderer.toneMapping = NeutralToneMapping;
const scene = new Scene();
scene.background = new Color('#3a3a3a');
const camera = new PerspectiveCamera(30, 1, 0.02, 60);
scene.add(camera, new HemisphereLight('#ffffff', '#8d8580', 1.7));
// The lights travel with the camera, so the side being worked on is never in the dark.
for (const [x, y, z, power, color] of [[-1.6, 1.8, 1, 2.1, '#fff1e2'], [2.5, 0.6, -1.5, 0.9, '#dfe8ff']]) {
  const light = new DirectionalLight(color, power);
  light.position.set(x, y, z);
  light.target.position.set(0, 0, -4);
  camera.add(light, light.target);
}
const skinMaterial = new MeshStandardMaterial({ color: '#c99b80', roughness: 0.62 });

let model = null; // what prepare() returns, plus the mesh on screen
let source = null, turn = new Matrix4();
let modelFiles = null; // the uploaded files, or null for the base human
let bodyColor = null, projectName = 'my-tattoo', inFile = '[]'; // inFile: the tattoos as last saved or opened
const arts = new Map(); // image id -> what openImage() returns
let tattoos = []; // plain data, so undo can copy it
const views = new Map(); // tattoo id -> { material, meshes, fine }
let selected = null, tool = 'move', nextId = 1, dirty = true;

const current = () => tattoos.find((t) => t.id === selected);

// ------------------------------------------------------------------ tattoos on the skin
function placeOf(t, mirrored) {
  const s = mirrored ? -1 : 1;
  const v = (a) => new Vector3(a[0] * s, a[1], a[2]);
  return { point: v(t.point), up: v(t.up), hand: s };
}

function draw(t, quick = false) {
  let view = views.get(t.id);
  if (!view) views.set(t.id, view = { material: inkMaterial(arts.get(t.art).texture(t.look.background)), meshes: [] });
  const wanted = t.mirror ? 2 : 1;
  while (view.meshes.length > wanted) {
    const m = view.meshes.pop();
    scene.remove(m);
    m.userData.shapes.forEach((g) => g.dispose());
  }
  while (view.meshes.length < wanted) {
    const m = new Mesh(undefined, view.material);
    m.userData = { id: t.id, mirrored: view.meshes.length === 1, shapes: [new WrapGeometry(...QUICK), new WrapGeometry(...FINE)] };
    scene.add(m);
    view.meshes.push(m);
  }
  const { aspect } = arts.get(t.art), long = t.size * HEIGHT;
  const w = aspect >= 1 ? long : long * aspect, h = aspect >= 1 ? long / aspect : long;
  for (const m of view.meshes) {
    m.geometry = m.userData.shapes[quick ? 0 : 1];
    m.geometry.update(model.skin, placeOf(t, m.userData.mirrored), w, h, t.rotation, quick ? 1 : 4);
  }
  view.quick = quick;
  applyLook(view.material, t, arts.get(t.art));
  dirty = true;
}

function drop(id) {
  const view = views.get(id);
  view.meshes.forEach((m) => { scene.remove(m); m.userData.shapes.forEach((g) => g.dispose()); });
  view.material.dispose();
  views.delete(id);
}

function drawAll() {
  for (const id of [...views.keys()]) if (!tattoos.some((t) => t.id === id)) drop(id);
  tattoos.forEach((t) => draw(t));
  refresh();
}

/** Puts a tattoo at a point of the skin and turns it to run along the limb there. */
function settle(t, point, normal) {
  t.point = point.toArray();
  delete t.home;
  const last = new Vector3(...t.up);
  let up = flatten(t.follow ? new Vector3(0, 1, 0) : last, normal) ?? flatten(last, normal) ?? last;
  if (t.follow) {
    const limb = model.skin.limb(point, normal);
    if (limb) {
      if (limb.axis.dot(up) < 0) limb.axis.negate();
      up = flatten(up.multiplyScalar(1 - limb.clear).addScaledVector(limb.axis, limb.clear), normal) ?? limb.axis;
    }
  }
  t.up = up.toArray();
}

// ------------------------------------------------------------------ undo
const past = [], future = [];
let saved = '[]';
function commit() {
  const now = JSON.stringify(tattoos);
  if (now === saved) return;
  past.push(saved);
  if (past.length > 100) past.shift();
  future.length = 0;
  saved = now;
  refresh();
}
function travel(from, to) {
  if (!from.length) return;
  to.push(saved);
  saved = from.pop();
  tattoos = JSON.parse(saved);
  if (!current()) selected = null;
  drawAll();
}
const undo = () => travel(past, future), redo = () => travel(future, past);

// ------------------------------------------------------------------ picking
const caster = new Raycaster();
function aim(x, y) {
  const r = canvas.getBoundingClientRect();
  camera.updateMatrixWorld(); // it may have moved since the last picture was drawn
  caster.setFromCamera(new Vector2((x - r.left) / r.width * 2 - 1, 1 - (y - r.top) / r.height * 2), camera);
  return caster;
}
function skinAt(x, y) {
  const hit = model.bvh.raycastFirst(aim(x, y).ray, 0);
  if (!hit) return null;
  return { point: hit.point, distance: hit.distance, normal: model.skin.normalAt(hit.point, hit.faceIndex, new Vector3()) };
}
function tattooAt(x, y, only) {
  const body = skinAt(x, y);
  const meshes = [...views].filter(([id]) => !only || id === only).flatMap(([, v]) => v.meshes).filter((m) => m.visible);
  const hits = caster.intersectObjects(meshes, false).filter((h) => h.distance < (body?.distance ?? Infinity) + 0.01);
  return hits.sort((a, b) => b.object.renderOrder - a.object.renderOrder)[0]?.object ?? null;
}
function onScreen(v) {
  const r = canvas.getBoundingClientRect(), p = v.clone().project(camera);
  return new Vector2(r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height);
}

// ------------------------------------------------------------------ pointer: tattoo first, camera otherwise
const fingers = new Map();
let drag = null, tap = null;

canvas.addEventListener('pointerdown', (e) => {
  if (!model) return;
  if (drag) {
    // A second finger on a tattoo sizes and turns it.
    e.stopImmediatePropagation();
    if (fingers.size > 1) return;
    fingers.set(e.pointerId, new Vector2(e.clientX, e.clientY));
    canvas.setPointerCapture(e.pointerId);
    startDrag(drag.mirrored);
    return;
  }
  tap = tap || e.button ? null : { x: e.clientX, y: e.clientY, id: e.pointerId };
  if (e.button || !e.isPrimary || !selected) return;
  const near = e.pointerType === 'touch' ? [[0, 0], [14, 0], [-14, 0], [0, 14], [0, -14]] : [[0, 0]];
  const mesh = near.map(([x, y]) => tattooAt(e.clientX + x, e.clientY + y, selected)).find(Boolean);
  if (!mesh) return;
  e.stopImmediatePropagation();
  canvas.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, new Vector2(e.clientX, e.clientY));
  startDrag(mesh.userData.mirrored);
}, true);

function startDrag(mirrored) {
  const t = current(), place = placeOf(t, mirrored), [a, b] = [...fingers.values()];
  const centre = onScreen(place.point), at = b ? a.clone().add(b).multiplyScalar(0.5) : a.clone();
  drag = { mirrored, centre, offset: centre.clone().sub(at), size: t.size, rotation: t.rotation, moved: false };
  // Grabbing close to the centre works as if it was grabbed further out, so it never jumps.
  drag.shift = new Vector2();
  const arm = a.clone().sub(centre), least = 60;
  if (arm.length() < least) drag.shift.copy(arm.length() > 1 ? arm : new Vector2(0, -1)).setLength(least).sub(arm);
  Object.assign(drag, { reach: 0, angle: 0 }, spread());
}

/** Distance and angle between two fingers, or from the tattoo's centre to one. */
function spread() {
  const [a, b] = fingers.values();
  const v = b ? b.clone().sub(a) : a.clone().add(drag.shift).sub(drag.centre);
  return { reach: Math.max(v.length(), 8), angle: Math.atan2(v.y, v.x) };
}

canvas.addEventListener('pointermove', (e) => {
  if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6) tap = null;
  if (!drag) {
    if (e.pointerType === 'mouse' && !e.buttons && model) hover = [e.clientX, e.clientY];
    return;
  }
  e.stopImmediatePropagation();
  if (!fingers.has(e.pointerId)) return;
  fingers.get(e.pointerId).set(e.clientX, e.clientY);
  if (!tap) drag.moved = true;
}, true);

let hover = null;

function followDrag() {
  if (!drag?.moved) return;
  drag.moved = false;
  const t = current(), [a, b] = [...fingers.values()], now = spread();
  const at = b ? a.clone().add(b).multiplyScalar(0.5) : a;
  if (b || tool === 'move') {
    const hit = skinAt(at.x + drag.offset.x, at.y + drag.offset.y);
    if (hit) {
      if (drag.mirrored) { hit.point.x *= -1; hit.normal.x *= -1; }
      settle(t, hit.point, hit.normal);
    }
  }
  if (b || tool === 'size') t.size = MathUtils.clamp(drag.size * now.reach / drag.reach, SIZE.min, SIZE.max);
  if (b || tool === 'rotate') {
    t.rotation = wrapAngle(drag.rotation - (now.angle - drag.angle) * (drag.mirrored ? -1 : 1));
  }
  draw(t, true);
  syncSliders(t);
}
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function release(e) {
  if (drag) {
    e.stopImmediatePropagation();
    if (!fingers.has(e.pointerId)) return;
    followDrag();
    fingers.delete(e.pointerId);
    if (fingers.size) return startDrag(drag.mirrored);
    drag = null;
    draw(current());
    commit();
  }
  if (tap && tap.id === e.pointerId && e.type === 'pointerup' && model) select(tattooAt(e.clientX, e.clientY)?.userData.id ?? null);
  tap = null;
}
canvas.addEventListener('pointerup', release, true);
canvas.addEventListener('pointercancel', release, true);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.minDistance = 0.25;
controls.maxDistance = 9;
controls.zoomToCursor = true;
controls.addEventListener('change', () => { dirty = true; });

/** Shows the whole model. side: 1 from the front, -1 from the back. */
function look(side) {
  const size = model.box.getSize(new Vector3()), mid = model.box.getCenter(new Vector3());
  const slope = Math.tan(MathUtils.degToRad(camera.fov / 2));
  const far = Math.max(size.y / 2 / slope, size.x / 2 / slope / camera.aspect) * 1.12 + size.z / 2;
  controls.target.copy(mid);
  camera.position.set(mid.x + far * 0.18 * side, mid.y + far * 0.04, mid.z + far * side);
  controls.update();
}

// ------------------------------------------------------------------ interface
const range = { size: $('size'), rotation: $('rotation') };
const toSlider = (s) => Math.log(s / SIZE.min) / Math.log(SIZE.max / SIZE.min) * 100;
const fromSlider = (v) => SIZE.min * (SIZE.max / SIZE.min) ** (v / 100);

function syncSliders(t) {
  const degrees = Math.round(MathUtils.radToDeg(t.rotation));
  range.size.value = toSlider(t.size);
  range.rotation.value = degrees;
  $('sizeOut').textContent = `${Math.round(t.size * 100)}%`;
  $('rotationOut').textContent = `${degrees}°`;
  fill(range.size);
  fill(range.rotation);
}

/** Fills a slider up to its value. */
function fill(el) {
  el.parentElement.style.setProperty('--at', `${(el.value - el.min) / (el.max - el.min) * 100}%`);
}

function syncLook({ look: l }) {
  $('strength').value = l.strength;
  $('opacity').value = l.opacity;
  $('strengthOut').textContent = l.strength.toFixed(1);
  $('opacityOut').textContent = `${Math.round(l.opacity * 100)}%`;
  fill($('strength'));
  fill($('opacity'));
}

const rows = new Map(); // tattoo id -> its row in the layer list
/** Brings the layer list and the drawing order in line with the tattoos. The last one is in front. */
function syncLayers() {
  const list = $('layerList');
  for (const [id, row] of rows) if (!tattoos.some((t) => t.id === id)) { row.remove(); rows.delete(id); }
  tattoos.forEach((t, i) => {
    for (const m of views.get(t.id)?.meshes ?? []) {
      m.renderOrder = 1 + i;
      m.visible = !t.hidden;
    }
    const isNew = !rows.has(t.id);
    if (isNew) rows.set(t.id, makeRow(t));
    const row = rows.get(t.id), place = tattoos.length - 1 - i;
    const show = `${t.hidden ? 'Show' : 'Hide'} ${t.name}`;
    const was = row.classList.contains('on'), on = t.id === selected;
    row.classList.toggle('on', on);
    row.classList.toggle('off', !!t.hidden);
    row.querySelector('.layer').setAttribute('aria-pressed', on);
    row.querySelector('.eye').title = show;
    row.querySelector('.eye').setAttribute('aria-label', show);
    row.querySelector('.eye use').setAttribute('href', t.hidden ? '#i-hidden' : '#i-shown');
    row.dataset.place = place;
    if (on && !was) requestAnimationFrame(() => {
      const top = row.offsetTop - list.offsetTop;
      if (top < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top - list.clientHeight / 2 + row.offsetHeight / 2;
    });
  });
  const wanted = [...tattoos].reverse().map((t) => rows.get(t.id));
  if (wanted.some((row, i) => list.children[i] !== row)) list.append(...wanted);
  $('layers').hidden = $('layersOpen').hidden = !tattoos.length;
  if (!tattoos.length) document.body.classList.remove('layering');
}

function makeRow({ id, name, art }) {
  const row = $('layerRow').content.firstElementChild.cloneNode(true);
  const { thumb, background } = arts.get(art);
  row.querySelector('img').src = thumb;
  row.querySelector('img').classList.toggle('clear', background === 'keep');
  row.querySelector('span').textContent = name;
  row.querySelector('.layer').title = name;
  row.querySelector('.layer').onclick = () => select(id);
  row.querySelector('.eye').onclick = () => {
    const t = tattoos.find((o) => o.id === id);
    t.hidden = !t.hidden;
    refresh();
    commit();
  };
  const grip = row.querySelector('.grip');
  grip.setAttribute('aria-label', `Move ${name}. Use the up and down keys`);
  grip.onkeydown = (e) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    if (shift(row, step)) commit();
  };
  grip.onpointerdown = (e) => {
    if (e.button) return;
    row.classList.add('moving');
    const move = (m) => {
      if (m.pointerId !== e.pointerId) return;
      for (const step of [-1, 1]) {
        for (;;) {
          const next = step < 0 ? row.previousElementSibling : row.nextElementSibling;
          if (!next) break;
          const r = next.getBoundingClientRect(), middle = r.top + r.height / 2;
          if (step < 0 ? m.clientY >= middle : m.clientY <= middle) break;
          shift(row, step);
        }
      }
    };
    const stop = (m) => {
      if (m.pointerId !== e.pointerId) return;
      row.classList.remove('moving');
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', stop);
      removeEventListener('pointercancel', stop);
      commit();
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', stop);
    addEventListener('pointercancel', stop);
  };
  return row;
}

/** Moves a row one place up (-1) or down (1). Its neighbour is what moves on the page, so a finger keeps its hold on the row. */
function shift(row, step) {
  const next = step < 0 ? row.previousElementSibling : row.nextElementSibling;
  if (!next) return false;
  if (step < 0) row.after(next); else row.before(next);
  const at = tattoos.length - 1 - row.dataset.place, to = at - step;
  [tattoos[at], tattoos[to]] = [tattoos[to], tattoos[at]];
  refresh();
  return true;
}

function refresh() {
  const t = current();
  syncLayers();
  document.body.classList.toggle('editing', !!t);
  if (!t) document.body.classList.remove('looking');
  $('undo').disabled = !past.length;
  $('redo').disabled = !future.length;
  for (const [id, view] of views) if (view.material.userData.uniforms) view.material.userData.uniforms.uSelected.value = id === selected ? Math.min(devicePixelRatio, 2) / 1.5 : 0;
  document.body.dataset.tool = tool;
  document.querySelectorAll('[data-pick]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.pick === tool));
  if (t) {
    syncSliders(t);
    $('follow').checked = t.follow;
    $('mirror').setAttribute('aria-pressed', t.mirror);
    $('flipX').setAttribute('aria-pressed', t.flipX);
    $('flipY').setAttribute('aria-pressed', t.flipY);
    document.querySelectorAll('[name=background]').forEach((r) => { r.checked = r.value === t.look.background; });
    syncLook(t);
    $('strength').disabled = t.look.background === 'keep';
    $('color').checked = t.look.color;
    $('ink').value = t.look.ink;
    $('inkRow').hidden = t.look.color;
  }
  dirty = true;
}

function select(id) {
  document.body.classList.remove('layering');
  selected = id;
  refresh();
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}

async function busy(text, work) {
  $('loading').textContent = text;
  $('loading').hidden = false;
  await new Promise((r) => setTimeout(r, 30)); // lets the message appear first
  try {
    return await work();
  } catch (e) {
    console.error(e);
    toast(e instanceof Problem ? e.message : 'That file can\'t be opened. It may be damaged or incomplete.');
  } finally {
    $('loading').hidden = true;
  }
}

async function addTattoo(blob, name) {
  if (!model) return;
  const art = await openImage(blob);
  const id = nextId++;
  arts.set(id, art);
  // Lands in the middle of what is on screen, or on the closest skin.
  const r = canvas.getBoundingClientRect();
  let hit = null;
  for (const dy of [-0.18, -0.08, 0, 0.1, 0.2, -0.28]) hit ??= skinAt(r.left + r.width / 2, r.top + r.height * (0.5 + dy));
  if (!hit) {
    hit = { point: controls.target.clone(), normal: new Vector3() };
    model.skin.snap(hit.point, hit.normal);
  }
  const t = {
    id: nextId++, art: id, name, hidden: false, point: [0, 0, 0], up: [0, 1, 0], size: 0.16, rotation: 0,
    follow: true, mirror: false, flipX: false, flipY: false,
    look: { background: art.background, strength: 2.5, opacity: 1, color: true, ink: '#15181c' },
  };
  settle(t, hit.point, hit.normal);
  tattoos.push(t);
  tool = 'move';
  draw(t);
  select(t.id);
  commit();
}

/** Gives the body one color. null brings back the model's own colors and textures. */
function paint(color) {
  if (!model) return;
  bodyColor = color;
  if (color) skinMaterial.color.set(color);
  if (model.shown) scene.remove(model.shown);
  model.shown = color ? model.plain : model.root;
  scene.add(model.shown);
  let preset = !color;
  document.querySelectorAll('[data-skin]').forEach((b) => {
    b.setAttribute('aria-pressed', b.dataset.skin === color);
    preset ||= b.dataset.skin === color;
  });
  $('original').setAttribute('aria-pressed', !color);
  $('anyColor').parentElement.classList.toggle('on', !preset);
  dirty = true;
}

function show(next, turned = false) {
  const moved = turned && next.place.clone().multiply(model.place.clone().invert());
  if (model) {
    scene.remove(model.shown);
    model.geometry.dispose();
  }
  model = next;
  model.plain = new Mesh(model.geometry, skinMaterial);
  $('original').hidden = !model.textured;
  paint(model.textured ? null : `#${skinMaterial.color.getHexString()}`);
  const n = new Vector3();
  for (const t of tattoos) {
    if (moved && !t.home) { // put on this very model, so it turns with it
      t.point = new Vector3(...t.point).applyMatrix4(moved).toArray();
      t.up = new Vector3(...t.up).transformDirection(moved).toArray();
      continue;
    }
    // Every model has the same height, so a tattoo from another one goes to about the same place.
    // That place is kept until the tattoo is moved: the new model may still need turning.
    const home = t.home ?? { point: t.point, up: t.up };
    const p = new Vector3(...home.point);
    t.up = home.up;
    model.skin.snap(p, n);
    settle(t, p, n);
    t.home = home;
  }
  past.length = future.length = 0;
  saved = JSON.stringify(tattoos);
  drawAll();
  look(1);
}

async function useModel(open, files = null) {
  $('models').close();
  await busy('Opening model', async () => {
    const opened = await open();
    const next = prepare(opened);
    const same = opened === source;
    source = opened;
    turn = new Matrix4();
    modelFiles = files;
    show(next, same);
  });
}

function turnModel(axis) {
  busy('Turning model', () => {
    turn = new Matrix4()[axis === 'x' ? 'makeRotationX' : 'makeRotationY'](Math.PI / 2).multiply(turn);
    show(prepare(source, turn), true);
  });
}

/** Copies files into memory, so they can still be saved after they are moved or changed. */
const keep = (files) => Promise.all(files.map(async (f) => new File([await f.arrayBuffer()], f.name)));
async function takeModel(files) {
  try {
    files = await keep(files);
  } catch {
    return toast('That file can\'t be read. Try choosing it again.');
  }
  return useModel(() => openFiles(files), files);
}

async function takeFiles(files) {
  files = [...files];
  if (!files.length) return;
  if (files.some(isProject)) return openProject(files.find(isProject));
  if (files.some(isModel)) return takeModel(files);
  for (const f of files) await busy('Adding tattoo', () => addTattoo(f, f.name.replace(/\.[^.]+$/, '') || 'Image'));
}

function edit(change) {
  const t = current();
  if (!t) return;
  change(t);
  draw(t);
  refresh();
}
const act = (id, change) => $(id).addEventListener('click', () => { edit(change); commit(); });

$('add').onclick = $('addMore').onclick = () => $('image').click();
$('image').onchange = (e) => { takeFiles(e.target.files); e.target.value = ''; };
$('file').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) f.some(isProject) ? takeFiles(f) : takeModel(f); };
document.querySelectorAll('[data-art]').forEach((b) => b.addEventListener('click', () => busy('Adding tattoo', async () => {
  const answer = await fetch(`art/${b.dataset.art}.webp`);
  if (!answer.ok) throw new Problem('The design didn\'t load. Check your connection.');
  await addTattoo(await answer.blob(), b.getAttribute('aria-label'));
})));
document.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => { tool = b.dataset.pick; document.body.classList.remove('looking'); refresh(); }));
act('mirror', (t) => { t.mirror = !t.mirror; });
act('flipX', (t) => { t.flipX = !t.flipX; });
act('flipY', (t) => { t.flipY = !t.flipY; });
$('follow').onchange = (e) => {
  edit((t) => {
    t.follow = e.target.checked;
    const p = new Vector3(...t.point), n = new Vector3();
    model.skin.snap(p, n);
    settle(t, p, n);
  });
  commit();
};
function remove() {
  tattoos = tattoos.filter((t) => t.id !== selected);
  selected = null;
  drawAll();
  commit();
}
function copy() {
  const t = structuredClone(current()), n = new Vector3();
  t.id = nextId++;
  t.hidden = false;
  const p = new Vector3(...t.point).addScaledVector(new Vector3(...t.up), -t.size * HEIGHT * 0.5);
  model.skin.snap(p, n);
  settle(t, p, n);
  tattoos.push(t);
  draw(t);
  select(t.id);
  commit();
}
$('remove').onclick = remove;
$('copy').onclick = copy;
$('done').onclick = () => select(null);
$('layersOpen').onclick = () => { document.body.classList.remove('looking'); document.body.classList.toggle('layering'); };
$('layersClose').onclick = () => document.body.classList.remove('layering');
$('lookOpen').onclick = () => document.body.classList.add('looking');
$('lookClose').onclick = () => document.body.classList.remove('looking');

let slow = 0;
const slide = (el, change) => {
  el.addEventListener('input', () => {
    const t = current();
    change(t, +el.value);
    draw(t, true);
    syncSliders(t);
    clearTimeout(slow);
    slow = setTimeout(settleDrawing, 150);
  });
  el.addEventListener('change', () => { settleDrawing(); commit(); });
};
function settleDrawing() {
  clearTimeout(slow);
  for (const t of tattoos) if (views.get(t.id)?.quick) draw(t);
}
slide(range.size, (t, v) => { t.size = fromSlider(v); });
slide(range.rotation, (t, v) => { t.rotation = MathUtils.degToRad(v); });

const lookInput = (el, change) => {
  el.addEventListener('input', () => { const t = current(); change(t.look, el); applyLook(views.get(t.id).material, t, arts.get(t.art)); syncLook(t); dirty = true; });
  el.addEventListener('change', () => { refresh(); commit(); });
};
document.querySelectorAll('[name=background]').forEach((r) => lookInput(r, (l) => { l.background = r.value; }));
lookInput($('strength'), (l, el) => { l.strength = +el.value; });
lookInput($('opacity'), (l, el) => { l.opacity = +el.value; });
lookInput($('color'), (l, el) => { l.color = el.checked; });
lookInput($('ink'), (l, el) => { l.ink = el.value; });

$('undo').onclick = undo;
$('redo').onclick = redo;
$('front').onclick = () => look(1);
$('back').onclick = () => look(-1);
$('model').onclick = () => $('models').showModal();
$('models').addEventListener('click', (e) => { if (e.target === $('models')) $('models').close(); });
$('choose').onclick = () => $('file').click();
let human;
const openHuman = () => useModel(async () => (human ??= await openUrl('human.glb')));
$('human').onclick = openHuman;
$('tilt').onclick = () => turnModel('x');
$('spin').onclick = () => turnModel('y');
document.querySelectorAll('[data-skin]').forEach((b) => {
  b.style.background = b.dataset.skin;
  b.onclick = () => paint(b.dataset.skin);
});
$('anyColor').oninput = (e) => paint(e.target.value);
$('original').onclick = () => paint(null);
canvas.addEventListener('pointerdown', () => { $('help').hidden = true; }, { once: true });

// ------------------------------------------------------------------ project files
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function saveProject() {
  if (!model) return;
  $('projects').close();
  return busy('Saving project', async () => {
    const state = JSON.stringify(tattoos), images = new Map();
    for (const { art } of tattoos) if (!images.has(art)) images.set(art, await arts.get(art).file());
    const blob = await pack({ tattoos: JSON.parse(state), images, color: bodyColor, model: modelFiles && { files: modelFiles, turn: turn.toArray() } });
    download(blob, `${projectName}.tattoo`);
    inFile = state;
  });
}

async function openProject(file) {
  $('projects').close();
  $('models').close();
  if (tattoos.length && JSON.stringify(tattoos) !== inFile && !confirm('Open this project? The tattoos you have now will be replaced, and they aren\'t saved.')) return;
  await busy('Opening project', async () => {
    // Everything is read first, so a bad file leaves the current work alone.
    const project = await unpack(file);
    const opened = new Map();
    for (const [id, blob] of project.images) opened.set(id, await openImage(blob));
    const root = project.model ? await openFiles(project.model.files) : human ??= await openUrl('human.glb');
    const turned = new Matrix4();
    if (project.model) turned.fromArray(project.model.turn);
    const next = prepare(root, turned);

    selected = null;
    tattoos = [];
    drawAll();
    source = root;
    turn = turned;
    modelFiles = project.model?.files ?? null;
    show(next);
    if (project.color || next.textured) paint(project.color);
    const ids = new Map([...opened].map(([id, art]) => { arts.set(nextId, art); return [id, nextId++]; }));
    tattoos = project.tattoos.map((t) => ({ id: nextId++, ...t, art: ids.get(t.art) }));
    saved = inFile = JSON.stringify(tattoos);
    projectName = file.name.replace(/\.zip$/i, '').replace(/\.tattoo$/i, '').replace(/ ?\(\d+\)$/, '') || projectName;
    drawAll();
  });
}
$('project').onclick = () => $('projects').showModal();
$('projects').addEventListener('click', (e) => { if (e.target === $('projects')) $('projects').close(); });
$('saveProject').onclick = saveProject;
$('openProject').onclick = () => $('projectFile').click();
$('projectFile').onchange = (e) => { const [f] = e.target.files; e.target.value = ''; if (f) openProject(f); };

$('save').onclick = () => {
  $('projects').close();
  const was = selected;
  select(null);
  renderer.render(scene, camera);
  canvas.toBlob((blob) => download(blob, `${projectName}.png`));
  select(was);
};

addEventListener('keydown', (e) => {
  if ($('models').open || $('projects').open || e.target.matches('input[type=color]')) return;
  const key = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    if (key === 'y') { e.preventDefault(); redo(); }
    if (key === 's') { e.preventDefault(); saveProject(); }
    if (key === 'o') { e.preventDefault(); $('projectFile').click(); }
    if (key === 'd' && current()) { e.preventDefault(); copy(); }
    return;
  }
  if (!current() || drag) return;
  if (key === 'delete' || key === 'backspace') remove();
  if (key === 'escape') select(null);
  const pick = { g: 'move', r: 'rotate', s: 'size' }[key];
  if (pick) { tool = pick; refresh(); }
});
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); takeFiles(e.dataTransfer.files); });
addEventListener('paste', (e) => takeFiles([...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))));

// ------------------------------------------------------------------ loop
new ResizeObserver(([entry]) => {
  const { width, height } = entry.contentRect;
  if (!width || !height) return;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
}).observe(canvas);

renderer.setAnimationLoop(() => {
  controls.update();
  followDrag();
  if (hover) {
    const mesh = tattooAt(...hover);
    canvas.style.cursor = !mesh ? '' : mesh.userData.id !== selected ? 'pointer' : 'move';
    hover = null;
  }
  if (!dirty) return;
  dirty = false;
  renderer.render(scene, camera);
});

refresh();
openHuman();
