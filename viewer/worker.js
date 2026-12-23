// The candidate's realm: a module worker that lives for one program. It has no DOM, no
// network and no way back except one plain-data message, which stage.js treats as hostile.
import * as THREE from '__THREE__';

const post = self.postMessage.bind(self);
const problems = [];
const note = (...parts) => {
  if (problems.length < 5) problems.push(parts.map(String).join(' ').slice(0, 300));
};

// Same program, same scene: chance and time are fixed. Logging is dropped, errors are kept.
let state = 0x9e3779b9;
Math.random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
Date.now = () => 1700000000000;
performance.now = () => 0;
for (const key of Object.keys(console)) if (typeof console[key] === 'function') console[key] = () => {};
console.error = note;
for (const key of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'importScripts', 'Worker',
  'SharedWorker', 'BroadcastChannel', 'indexedDB', 'caches', 'close']) {
  try { Object.defineProperty(self, key, { value: undefined }); } catch { /* absent in this build */ }
}

const rgb = (c) => (c && c.isColor ? [c.r, c.g, c.b] : undefined);
const KINDS = [['Basic', 'basic'], ['Lambert', 'lambert'], ['Phong', 'phong'], ['Toon', 'toon'], ['Normal', 'normal'],
  ['Standard', 'standard']];
const LIGHTS = [['Ambient', 'ambient'], ['Hemisphere', 'hemisphere'], ['Directional', 'directional'], ['Point', 'point'],
  ['Spot', 'spot']];

function material(source) {
  const m = Array.isArray(source) ? source[0] : source;
  const kind = KINDS.find(([name]) => m && m[`isMesh${name}Material`]);
  if (!kind) throw new Error(`material ${m && m.type} is not supported; use a MeshStandardMaterial`);
  return {
    kind: kind[1], color: rgb(m.color), emissive: rgb(m.emissive), emissiveIntensity: m.emissiveIntensity,
    roughness: m.roughness, metalness: m.metalness, specular: rgb(m.specular), shininess: m.shininess,
    opacity: m.transparent ? m.opacity : 1, side: m.side, flatShading: !!m.flatShading, wireframe: !!m.wireframe,
    vertexColors: !!m.vertexColors, visible: m.visible !== false,
  };
}

function array(attribute, Type) {
  if (!attribute) return undefined;
  if (attribute.isInterleavedBufferAttribute) attribute = attribute.clone();
  if (attribute.count * attribute.itemSize > 1500000) throw new Error('a geometry has too many vertices');
  return Type.from(attribute.array.subarray(0, attribute.count * attribute.itemSize));
}

function pack(root) {
  const out = { nodes: [], geometries: [], materials: [], parts: [], lights: [], background: undefined };
  const seen = new Map();
  const once = (list, object, make) => {
    if (!seen.has(object)) { seen.set(object, list.length); list.push(make(object)); }
    return seen.get(object);
  };
  const stack = [[root, -1]];
  while (stack.length) {
    const [object, parent] = stack.pop();
    if (!object || !object.isObject3D) throw new Error('createScene must return a THREE.Scene or a THREE.Group');
    if (object.visible === false) continue;
    if (out.nodes.length >= 5000) throw new Error('the scene has more than 5000 objects');
    if (object.matrixAutoUpdate) object.updateMatrix();
    const node = out.nodes.length;
    out.nodes.push({ parent, matrix: object.matrix.toArray() });
    if (object.isMesh && object.geometry && object.material) {
      out.parts.push({
        node,
        geometry: once(out.geometries, object.geometry, (g) => ({
          position: array(g.attributes.position, Float32Array), normal: array(g.attributes.normal, Float32Array),
          color: g.attributes.color && g.attributes.color.itemSize === 3 ? array(g.attributes.color, Float32Array) : undefined,
          index: array(g.index, Uint32Array),
        })),
        material: once(out.materials, object.material, material),
        instances: object.isInstancedMesh ? Float32Array.from(object.instanceMatrix.array.subarray(0, object.count * 16)) : undefined,
      });
    } else if (object.isLight) {
      const kind = LIGHTS.find(([name]) => object[`is${name}Light`]);
      if (kind) {
        if (object.target) object.target.updateWorldMatrix(true, false);
        out.lights.push({
          node, kind: kind[1], color: rgb(object.color), ground: rgb(object.groundColor), intensity: object.intensity,
          distance: object.distance, decay: object.decay, angle: object.angle, penumbra: object.penumbra,
          target: object.target ? object.target.matrixWorld.toArray().slice(12, 15) : undefined,
        });
      }
    }
    for (let i = object.children.length - 1; i >= 0; i--) stack.push([object.children[i], node]);
  }
  out.background = rgb(root.background);
  return out;
}

self.onmessage = async ({ data }) => {
  try {
    const make = new Function('THREE', `${data}\n;return typeof createScene === 'function' ? createScene : undefined;`)(THREE);
    if (!make) throw new Error('the program must define function createScene(THREE)');
    const made = await make(THREE);
    post({ scene: pack(made && made.isObject3D ? made : made && made.scene), problems });
  } catch (error) {
    post({ error: String((error && error.name && `${error.name}: ${error.message}`) || error).slice(0, 400), problems });
  }
};
post({ ready: true });
