// The live 3D view. It runs the program again in the sandboxed worker the verifier uses, then
// draws the rebuilt scene. Frames are drawn only when something changes.
import { THREE, build, rebuild } from './viewer/scene.js';

const HOME = { turn: 0.72, tilt: 0.4 };

export function createViewer(failed) {
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 1000);
  const pose = { ...HOME }, centre = new THREE.Vector3();
  let world = null, radius = 1, wanted = null, shown = null, busy = false;

  function draw() {
    if (!world || !canvas.clientWidth) return;
    const { clientWidth: w, clientHeight: h } = canvas;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const far = (radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * Math.max(1, h / w) * 0.94;
    camera.position.set(Math.sin(pose.turn) * Math.cos(pose.tilt), Math.sin(pose.tilt), Math.cos(pose.turn) * Math.cos(pose.tilt)).multiplyScalar(far).add(centre);
    camera.lookAt(centre);
    camera.near = far * 0.05;
    camera.far = far * 4;
    camera.updateProjectionMatrix();
    renderer.render(world.scene, camera);
  }

  function swap(next) {
    const box = new THREE.Box3();
    next.scene.updateMatrixWorld(true);
    for (const part of next.parts) box.expandByObject(part.mesh);
    for (const thing of world ? [...world.geometries, ...world.materials] : []) thing.dispose();
    world = next;
    box.getCenter(centre);
    radius = box.getSize(new THREE.Vector3()).length() / 2 || 1;
  }

  /** Shows a program. While one is loading only the newest request is kept, so scrubbing stays quick. */
  async function show(code) {
    wanted = code;
    if (busy) return;
    busy = true;
    while (shown !== wanted) {
      const mine = wanted;
      try {
        const reply = await build(mine, 4000);
        if (!reply?.scene) throw new Error(String(reply?.error || 'no scene came back').slice(0, 200));
        swap(rebuild(reply.scene));
        canvas.dataset.ready = world.parts.length;
      } catch (error) {
        if (mine === wanted) failed(error.message);
      }
      shown = mine;
    }
    busy = false;
    draw();
  }

  const turn = (x, y) => {
    pose.turn -= x;
    pose.tilt = Math.min(1.45, Math.max(-0.5, pose.tilt + y));
    canvas.dataset.turned = '';
    draw();
  };
  canvas.addEventListener('pointerdown', (event) => canvas.setPointerCapture(event.pointerId));
  canvas.addEventListener('pointermove', (event) => {
    if (canvas.hasPointerCapture(event.pointerId)) turn((event.movementX / canvas.clientWidth) * 4, (event.movementY / canvas.clientHeight) * 3);
  });
  canvas.addEventListener('dblclick', () => { Object.assign(pose, HOME); draw(); });
  canvas.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: [0.15, 0], ArrowRight: [-0.15, 0], ArrowUp: [0, 0.12], ArrowDown: [0, -0.12] }[event.key];
    if (step) { event.preventDefault(); turn(...step); }
  });
  new ResizeObserver(draw).observe(canvas);
  return { canvas, show };
}
