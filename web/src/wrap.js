// SPDX-License-Identifier: GPL-3.0-or-later
// Wraps a flat image over a mesh the way the Blender add-on does: every point starts at the
// tattoo's centre and walks outward along the skin in small steps, so nothing can miss the body.
import { BufferAttribute, BufferGeometry, Vector3 } from 'three';

const clamp01 = (x) => Math.min(Math.max(x, 0), 1);
const ramp = (x, low, high) => {
  x = clamp01((x - low) / (high - low));
  return x * x * (3 - 2 * x);
};

/** Removes the part of v that points along the normal. Null when nothing is left. */
export function flatten(v, normal) {
  const out = v.clone().addScaledVector(normal, -v.dot(normal));
  return out.lengthSq() < 1e-8 ? null : out.normalize();
}

/** The body's surface: nearest points, smooth normals and the direction its limbs run. */
export class Skin {
  constructor(geometry, bvh) {
    this.bvh = bvh;
    this.pos = geometry.attributes.position.array;
    this.nor = geometry.attributes.normal.array;
    this.index = geometry.index.array;
    geometry.computeBoundingBox();
    const size = geometry.boundingBox.getSize(new Vector3());
    this.size = Math.max(size.x, size.y, size.z);
    this.hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
    const count = this.pos.length / 3;
    this.stride = Math.max(1, Math.floor(count / 40000)) * 3;
  }

  /** Moves p onto the skin and writes the smooth normal there into n. */
  snap(p, n) {
    this.bvh.closestPointToPoint(p, this.hit);
    p.copy(this.hit.point);
    if (n) this.normalAt(p, this.hit.faceIndex, n);
    return this.hit.distance;
  }

  normalAt(p, face, out) {
    const { pos, nor, index } = this;
    const a = index[face * 3] * 3, b = index[face * 3 + 1] * 3, c = index[face * 3 + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const ux = pos[b] - ax, uy = pos[b + 1] - ay, uz = pos[b + 2] - az;
    const vx = pos[c] - ax, vy = pos[c + 1] - ay, vz = pos[c + 2] - az;
    const wx = p.x - ax, wy = p.y - ay, wz = p.z - az;
    const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz;
    const vv = vx * vx + vy * vy + vz * vz;
    const wu = wx * ux + wy * uy + wz * uz, wv = wx * vx + wy * vy + wz * vz;
    const det = uu * vv - uv * uv;
    let s = 1 / 3, t = 1 / 3;
    if (det > 1e-20) {
      s = clamp01((vv * wu - uv * wv) / det);
      t = clamp01((uu * wv - uv * wu) / det);
    }
    const r = 1 - s - t;
    out.set(
      nor[a] * r + nor[b] * s + nor[c] * t,
      nor[a + 1] * r + nor[b + 1] * s + nor[c + 1] * t,
      nor[a + 2] * r + nor[b + 2] * s + nor[c + 2] * t,
    );
    return out.lengthSq() < 1e-12 ? out.set(0, 0, 1) : out.normalize();
  }

  /** Direction along the arm, leg or torso, and how clear it is (0 on flat or round areas). */
  limb(point, z) {
    // A single muscle looks like a limb up close, so a wider look has to agree.
    const near = this.fit(point, z, this.size * 0.06);
    if (!near) return null;
    let wide = 0;
    for (const radius of [0.15, 0.2]) {
      const other = this.fit(point, z, this.size * radius);
      if (other) wide = Math.max(wide, other.clear * ramp(Math.abs(near.axis.dot(other.axis)), 0.7, 0.9));
    }
    return { axis: near.axis, clear: ramp(Math.min(near.clear, wide), 0.25, 0.5) };
  }

  fit(point, z, radius) {
    const { pos, nor } = this;
    const u = new Vector3(Math.abs(z.x) < 0.7 ? 1 : 0, Math.abs(z.x) < 0.7 ? 0 : 1, 0).cross(z).normalize();
    const v = new Vector3().crossVectors(z, u);
    const r2 = radius * radius;
    let count = 0, uu = 0, uv = 0, vv = 0;
    for (let i = 0; i < pos.length; i += this.stride) {
      const dx = pos[i] - point.x, dy = pos[i + 1] - point.y, dz = pos[i + 2] - point.z;
      if (dx * dx + dy * dy + dz * dz >= r2) continue;
      const nx = nor[i], ny = nor[i + 1], nz = nor[i + 2];
      if (nx * z.x + ny * z.y + nz * z.z <= 0) continue; // this side only
      const a = nx * u.x + ny * u.y + nz * u.z, b = nx * v.x + ny * v.y + nz * v.z;
      uu += a * a; uv += a * b; vv += b * b;
      count++;
    }
    if (count < 12) return null;
    // Normals fan out around a limb and stay constant along it: take the calmest direction.
    const half = (uu + vv) / 2, spread = Math.hypot((uu - vv) / 2, uv);
    const angle = 0.5 * Math.atan2(2 * uv, uu - vv) + Math.PI / 2;
    const clear = clamp01((1 - (half - spread) / Math.max(half + spread, 1e-9) - 0.25) / 0.35);
    return { axis: u.multiplyScalar(Math.cos(angle)).addScaledVector(v, Math.sin(angle)).normalize(), clear };
  }
}

/**
 * Mesh made of rays that leave the centre and end on the image border. Points on one ray share
 * their walk, which makes this fast enough to follow a finger on a phone.
 */
export class WrapGeometry extends BufferGeometry {
  constructor(side, steps) {
    super();
    this.steps = steps;
    this.rays = side * 4;
    const { rays } = this;
    const count = 1 + rays * steps;
    this.border = [];
    for (let i = 0; i < rays; i++) {
      const edge = Math.floor(i / side), t = (i % side) / side * 2 - 1;
      this.border.push([[t, -1], [1, t], [-t, 1], [-1, -t]][edge]);
    }
    const uv = new Float32Array(count * 2).fill(0.5);
    const index = [];
    for (let i = 0; i < rays; i++) {
      const j = (i + 1) % rays;
      index.push(0, 1 + i, 1 + j);
      for (let k = 0; k < steps; k++) {
        const a = 1 + k * rays + i;
        uv[a * 2] = 0.5 + this.border[i][0] * 0.5 * (k + 1) / steps;
        uv[a * 2 + 1] = 0.5 + this.border[i][1] * 0.5 * (k + 1) / steps;
        if (k < steps - 1) {
          const b = 1 + k * rays + j;
          index.push(a, a + rays, b + rays, a, b + rays, b);
        }
      }
    }
    this.front = index;
    this.back = index.map((_, i) => index[i - (i % 3) + [0, 2, 1][i % 3]]);
    this.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3));
    this.setAttribute('normal', new BufferAttribute(new Float32Array(count * 3), 3));
    this.setAttribute('uv', new BufferAttribute(uv, 2));
    this.blur = new Float32Array(count * 3);
    this.setIndex(index.slice());
    this.hand = 1;
  }

  /** place: { point, normal, up, hand }, width and height in body units. */
  update(skin, place, width, height, rotation, smoothing = 4) {
    const { steps, rays, border } = this;
    const pos = this.attributes.position.array, nor = this.attributes.normal.array;
    const start = place.point.clone(), n0 = new Vector3();
    skin.snap(start, n0);
    const up = flatten(place.up, n0) ?? flatten(new Vector3(1, 0, 0), n0) ?? new Vector3(0, 1, 0);
    const right = new Vector3().crossVectors(up, n0).multiplyScalar(place.hand);
    const cos = Math.cos(rotation), sin = Math.sin(rotation);
    start.toArray(pos, 0);
    n0.toArray(nor, 0);
    const p = new Vector3(), n = new Vector3(), d = new Vector3();
    for (let i = 0; i < rays; i++) {
      const x = border[i][0] * width / 2, y = border[i][1] * height / 2;
      const step = Math.hypot(x, y) / steps;
      d.copy(right).multiplyScalar(x * cos - y * sin).addScaledVector(up, x * sin + y * cos).normalize();
      p.copy(start);
      for (let k = 0; k < steps; k++) {
        p.addScaledVector(d, step);
        skin.snap(p, n);
        d.addScaledVector(n, -d.dot(n)).normalize();
        const at = (1 + k * rays + i) * 3;
        p.toArray(pos, at);
        n.toArray(nor, at);
      }
    }
    if (smoothing) this.smooth(skin, pos, nor, smoothing);
    const lift = skin.size * 0.0004;
    for (let i = 0; i < pos.length; i++) pos[i] += nor[i] * lift;
    if (this.hand !== place.hand) {
      this.hand = place.hand;
      this.index.array.set(place.hand > 0 ? this.front : this.back);
      this.index.needsUpdate = true;
    }
    this.attributes.position.needsUpdate = true;
    this.attributes.normal.needsUpdate = true;
    this.computeBoundingSphere();
  }

  /** Evens out pinching in folds, then puts every point back on the skin. */
  smooth(skin, pos, nor, times) {
    const { steps, rays, blur } = this;
    for (let t = 0; t < times; t++) {
      blur.set(pos);
      for (let k = 0; k < steps - 1; k++) {
        for (let i = 0; i < rays; i++) {
          const at = (1 + k * rays + i) * 3;
          const inner = k ? at - rays * 3 : 0, outer = at + rays * 3;
          const prev = (1 + k * rays + (i + rays - 1) % rays) * 3, next = (1 + k * rays + (i + 1) % rays) * 3;
          for (let c = 0; c < 3; c++) {
            pos[at + c] = (blur[at + c] * 2 + blur[inner + c] + blur[outer + c] + blur[prev + c] + blur[next + c]) / 6;
          }
        }
      }
    }
    const p = new Vector3(), n = new Vector3();
    for (let i = 0; i < pos.length; i += 3) {
      skin.snap(p.fromArray(pos, i), n);
      p.toArray(pos, i);
      n.toArray(nor, i);
    }
  }
}
