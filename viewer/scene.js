// Runs a program in a throwaway worker and rebuilds its scene from the plain data it sends
// back. The verifier's stage and the studio's live view both load this file, so a program is
// held in the same way in each. Nothing the candidate wrote runs on the page itself.
import * as THREE from './three.js';

const LIMITS = { vertices: 400000, parts: 1500, lights: 12 };
const STAGE = [0.011, 0.014, 0.018];
const read = async (name) => (await fetch(new URL(name, import.meta.url))).text();
const threeUrl = URL.createObjectURL(new Blob([await read('./three.js')], { type: 'text/javascript' }));
const source = (await read('./worker.js')).replace('__THREE__', threeUrl);
const workerUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));

// ------------------------------------------------------------------ the candidate's worker

function spawn() {
  const worker = new Worker(workerUrl, { type: 'module' });
  const ready = new Promise((resolve, reject) => {
    worker.addEventListener('message', resolve, { once: true });
    worker.addEventListener('error', () => reject(new Error('the scene worker did not start')), { once: true });
  });
  ready.catch(() => {});
  return { worker, ready };
}
let spare = spawn();

async function build(code, timeout) {
  const { worker, ready } = spare;
  spare = spawn(); // loads Three.js while this program runs, so the next one starts warm
  await ready;
  let timer;
  try {
    return await new Promise((resolve) => {
      timer = setTimeout(() => resolve({ error: `no scene after ${timeout / 1000} s; the program may loop forever` }), timeout);
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = (event) => { event.preventDefault(); resolve({ error: String(event.message).slice(0, 400) }); };
      worker.onmessageerror = () => resolve({ error: 'the scene could not be read' });
      worker.postMessage(code);
    });
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}

// -------------------------------------------------------------------- plain data to objects

class Refused extends Error {}
const need = (ok, message) => { if (!ok) throw new Refused(message); };
const list = (value, name) => { need(Array.isArray(value), `the scene has no ${name}`); return value; };
const num = (value, low, high, fallback) => {
  if (value === undefined || value === null) return fallback;
  need(typeof value === 'number' && Number.isFinite(value), 'a light or material has a value that is not a finite number');
  return Math.min(high, Math.max(low, value));
};
const colour = (value, fallback) => {
  const c = new THREE.Color();
  if (!Array.isArray(value)) return c.setRGB(...fallback);
  return c.setRGB(...[0, 1, 2].map((i) => num(value[i], 0, 1, 0)));
};
const floats = (value, Type, name) => {
  need(value instanceof Type, `a geometry has no usable ${name}`);
  if (Type === Float32Array) for (let i = 0; i < value.length; i++) need(Number.isFinite(value[i]), `a geometry ${name} is NaN or infinite`);
  return value;
};
const matrix = (value) => {
  need(value && value.length === 16, 'an object has no transform');
  for (let i = 0; i < 16; i++) need(Number.isFinite(value[i]) && Math.abs(value[i]) < 1e6, 'an object has a transform that is NaN, infinite or enormous');
  return new THREE.Matrix4().fromArray(value);
};

const MATERIALS = { basic: THREE.MeshBasicMaterial, lambert: THREE.MeshLambertMaterial, phong: THREE.MeshPhongMaterial,
  toon: THREE.MeshToonMaterial, normal: THREE.MeshNormalMaterial, standard: THREE.MeshStandardMaterial };

function makeMaterial(m) {
  need(m && Object.hasOwn(MATERIALS, m.kind), 'a material type is not supported');
  const opacity = num(m.opacity, 0, 1, 1);
  const options = { side: [0, 1, 2].includes(m.side) ? m.side : 0, wireframe: !!m.wireframe, opacity, transparent: opacity < 1 };
  if (m.kind !== 'normal') Object.assign(options, { color: colour(m.color, [1, 1, 1]), vertexColors: !!m.vertexColors });
  if (m.kind !== 'basic' && m.kind !== 'toon') options.flatShading = !!m.flatShading;
  if (!['basic', 'normal'].includes(m.kind)) {
    options.emissive = colour(m.emissive, [0, 0, 0]);
    options.emissiveIntensity = num(m.emissiveIntensity, 0, 10, 1);
  }
  if (m.kind === 'standard') Object.assign(options, { roughness: num(m.roughness, 0, 1, 1), metalness: num(m.metalness, 0, 1, 0) });
  if (m.kind === 'phong') Object.assign(options, { specular: colour(m.specular, [0.005, 0.005, 0.005]), shininess: num(m.shininess, 0, 1000, 30) });
  return new MATERIALS[m.kind](options);
}

function makeGeometry(g) {
  const geometry = new THREE.BufferGeometry();
  const position = floats(g && g.position, Float32Array, 'positions');
  const count = position.length / 3;
  need(Number.isInteger(count) && count >= 3, 'a geometry is empty');
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  if (g.index !== undefined) {
    const index = floats(g.index, Uint32Array, 'index');
    for (let i = 0; i < index.length; i++) need(index[i] < count, 'a geometry index points past its vertices');
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
  }
  if (g.normal instanceof Float32Array && g.normal.length === position.length) {
    geometry.setAttribute('normal', new THREE.BufferAttribute(floats(g.normal, Float32Array, 'normals'), 3));
  } else geometry.computeVertexNormals();
  if (g.color instanceof Float32Array && g.color.length === position.length) {
    geometry.setAttribute('color', new THREE.BufferAttribute(floats(g.color, Float32Array, 'colours'), 3));
  }
  return geometry;
}

// A shape's class comes from its own triangles: how much of its bounding box it fills and how
// much surface it has. Scaling a box gives a box, and no type name is trusted.
function shapeOf(geometry) {
  const p = geometry.attributes.position.array;
  const index = geometry.index ? geometry.index.array : null;
  geometry.computeBoundingBox();
  const size = geometry.boundingBox.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z);
  if (!(Math.min(size.x, size.y, size.z) > longest * 1e-3)) return 'flat';
  const at = (i) => { const k = 3 * (index ? index[i] : i); return [p[k] / size.x, p[k + 1] / size.y, p[k + 2] / size.z]; };
  let volume = 0, area = 0;
  for (let i = 0, n = index ? index.length : p.length / 3; i + 2 < n; i += 3) {
    const [a, b, c] = [at(i), at(i + 1), at(i + 2)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    area += Math.hypot(...n3) / 2;
    volume += (a[0] * n3[0] + a[1] * n3[1] + a[2] * n3[2]) / 6;
  }
  return `${Math.round(Math.abs(volume) * 10)}/${Math.round(area)}`;
}

function rebuild(data) {
  const worlds = [], locals = [];
  const nodes = list(data.nodes, 'objects');
  nodes.forEach((node, i) => {
    need(Number.isInteger(node.parent) && node.parent < i && node.parent >= -1, 'the object tree is broken');
    locals.push(matrix(node.matrix));
    worlds.push(node.parent < 0 ? locals[i].clone() : new THREE.Matrix4().multiplyMatrices(worlds[node.parent], locals[i]));
  });
  const geometries = list(data.geometries, 'geometries').map(makeGeometry);
  const shapes = geometries.map(shapeOf);
  const materials = list(data.materials, 'materials').map(makeMaterial);
  const scene = new THREE.Scene();
  const parts = [];
  let vertices = 0;
  for (const part of list(data.parts, 'meshes')) {
    const geometry = geometries[part.geometry], look = materials[part.material];
    need(geometry && look && worlds[part.node], 'a mesh is incomplete');
    if (data.materials[part.material].visible === false) continue;
    const copies = part.instances === undefined ? 1 : floats(part.instances, Float32Array, 'instances').length / 16;
    for (let i = 0; i < copies; i++) {
      need(parts.length < LIMITS.parts, `more than ${LIMITS.parts} meshes`);
      vertices += geometry.attributes.position.count;
      need(vertices <= LIMITS.vertices, `more than ${LIMITS.vertices} vertices in total`);
      const mesh = new THREE.Mesh(geometry, look);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(worlds[part.node]);
      if (part.instances) mesh.matrix.multiply(matrix(part.instances.slice(i * 16, i * 16 + 16)));
      scene.add(mesh);
      parts.push({ mesh, node: part.node, shape: shapes[part.geometry], box: new THREE.Box3(), pixels: 0 });
    }
  }
  const lights = list(data.lights, 'lights');
  need(lights.length <= LIMITS.lights, `more than ${LIMITS.lights} lights`);
  for (const l of lights) {
    const c = colour(l.color, [1, 1, 1]), power = num(l.intensity, 0, 1e4, 1);
    const range = [num(l.distance, 0, 1e6, 0)], decay = num(l.decay, 0, 4, 2);
    const light = l.kind === 'ambient' ? new THREE.AmbientLight(c, power)
      : l.kind === 'hemisphere' ? new THREE.HemisphereLight(c, colour(l.ground, [1, 1, 1]), power)
        : l.kind === 'directional' ? new THREE.DirectionalLight(c, power)
          : l.kind === 'point' ? new THREE.PointLight(c, power, ...range, decay)
            : l.kind === 'spot' ? new THREE.SpotLight(c, power, ...range, num(l.angle, 0, 1.57, 1), num(l.penumbra, 0, 1, 0), decay) : null;
    need(light && worlds[l.node], 'a light is not supported');
    light.position.setFromMatrixPosition(worlds[l.node]);
    if (light.target) {
      light.target.position.fromArray((l.target || [0, 0, 0]).map((v) => num(v, -1e6, 1e6, 0)));
      scene.add(light.target);
    }
    scene.add(light);
  }
  scene.background = colour(data.background, STAGE);
  return { scene, parts, nodes, locals, geometries, materials };
}

export { THREE, Refused, need, build, rebuild };
