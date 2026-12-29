// The machine: every part of the shop is an object on the plate, every request is a marble.
import * as T from "./vendor/three.js";
import { PARTS, condition, shoppers } from "./shop.js";

const C = {
  studio: 0xdfe5e6, plate: 0x74a893, rim: 0x7fa596, base: 0x1d463b, shell: 0xf4f3ee, dark: 0x21322d, steel: 0xc9ced0, brass: 0xd9a83f,
  good: 0x35c48b, warn: 0xffb224, bad: 0xf04432, off: 0x3a4a45, post: 0xf7c531, card: 0xc79a63, awning: 0xe2543c, glass: 0xffe3a8, blue: 0x2d5fa8,
};
const MOOD = { working: C.good, restarting: C.warn, slow: C.warn, errors: C.bad, down: C.bad, crashed: C.bad };

// Where things stand: x to the right, z towards you.
const PLACES = {
  wide: { web: [-6.2, -0.3], catalog: [-2.6, -3.9], stock: [0.9, -2.1], orders: [-2.3, 1], basket: [-0.9, 4.5], payment: [2.7, 1.5], database: [6, -3], redis: [3.6, 4.7], mail: [7.1, 2.5] },
  tall: { web: [0, -6.6], catalog: [-3.1, -3], stock: [0, -2.6], orders: [0, 0.7], basket: [3.1, -2.6], payment: [-3.1, 1.6], database: [-1.6, 5.4], redis: [3.1, 2.2], mail: [2.4, 6] },
};
const DOOR = { wide: [-11.6, 1.2], tall: [-8.5, -5.8] };
const LINKS = ["door>web", "web>catalog", "web>stock", "web>orders", "web>basket", "orders>stock", "orders>payment", "catalog>database", "stock>database", "orders>database", "payment>database", "mail>database", "basket>redis", "orders>redis", "redis>mail"];
const MARBLES = 700, SIZE = 0.15, RAIL = 0.62;

export class Machine {
  constructor(canvas, { pick, still }) {
    this.canvas = canvas; this.pick = pick; this.still = still;
    this.renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = T.PCFShadowMap;
    this.renderer.toneMapping = T.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.96;
    this.scene = new T.Scene();
    const softbox = new T.PMREMGenerator(this.renderer);
    this.scene.environment = softbox.fromScene(new T.RoomEnvironment(), 0.03).texture;
    this.scene.environmentIntensity = 0.42;
    this.camera = new T.PerspectiveCamera(22, 1, 1, 120);
    this.turn = 0; this.turnTo = 0; this.tilt = 0;
    this.materials = {};
    this.lights();
    this.parts = {}; this.rails = {};
    this.stage = new T.Group();
    this.scene.add(this.stage);
    this.marbles = [];
    this.balls = new T.InstancedMesh(new T.SphereGeometry(SIZE, 20, 14), new T.MeshPhysicalMaterial({ roughness: 0.16, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08 }), MARBLES);
    this.balls.instanceMatrix.setUsage(T.DynamicDrawUsage);
    this.balls.castShadow = true; this.balls.frustumCulled = false; this.balls.count = 0;
    for (let i = 0; i < MARBLES; i++) this.balls.setColorAt(i, new T.Color(1, 1, 1));
    this.scene.add(this.balls);
    this.puffs = [];
    this.last = 0; this.clock = 0;
    this.listen();
  }

  material(color, options = {}) {
    const key = color + JSON.stringify(options);
    return (this.materials[key] ??= new T.MeshPhysicalMaterial({ color, roughness: 0.42, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.3, ...options }));
  }

  lights() {
    const sun = new T.DirectionalLight(0xfff0db, 2.9);
    sun.position.set(-8, 13, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.radius = 5; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
    Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 13, bottom: -13, near: 1, far: 45 });
    this.scene.add(sun, new T.HemisphereLight(0xffffff, 0x8fa89e, 0.4));
    const floor = new T.Mesh(new T.PlaneGeometry(160, 160), new T.ShadowMaterial({ opacity: 0.26, color: 0x1d3a33 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.95; floor.receiveShadow = true;
    this.scene.add(floor);
  }

  // Building

  layout(name) {
    if (this.shape === name) return;
    this.shape = name;
    this.stage.clear();
    this.marbles = [];
    const tall = name === "tall", [w, d] = tall ? [10.2, 17] : [18.6, 12.8];
    this.size = [w, d];
    const plate = this.box(w, 0.62, d, C.plate, 0.28, { roughness: 0.5, clearcoat: 0.5 });
    plate.position.y = -0.31;
    const foot = this.box(w - 0.9, 0.5, d - 0.9, C.base, 0.2);
    foot.position.y = -0.72;
    this.stage.add(plate, foot);
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      const screw = this.cylinder(0.14, 0.14, 0.05, C.steel, { metalness: 1, roughness: 0.25 });
      screw.position.set(x * (w / 2 - 0.5), 0.02, z * (d / 2 - 0.5));
      this.stage.add(screw);
    }
    for (const [part, [x, z]] of Object.entries(PLACES[name])) this.parts[part] = this.makePart(part, x, z);
    for (const link of LINKS) this.rails[link] = this.makeRail(link);
    if (this.frame) this.show(this.frame);
    this.resize();
  }

  box(w, h, d, color, radius = 0.06, options) {
    const mesh = new T.Mesh(new T.RoundedBoxGeometry(w, h, d, 4, Math.min(radius, w / 2.01, h / 2.01, d / 2.01)), this.material(color, options));
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
  cylinder(top, bottom, h, color, options, sides = 40) {
    const mesh = new T.Mesh(new T.CylinderGeometry(top, bottom, h, sides), this.material(color, options));
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
  at(mesh, x, y, z, rx = 0, ry = 0, rz = 0) { mesh.position.set(x, y, z); mesh.rotation.set(rx, ry, rz); return mesh; }

  /** Melt the pieces of a group into one mesh per material. Far less work for a phone. */
  melt(group, except) {
    group.updateMatrixWorld(true);
    const home = group.matrixWorld.clone().invert(), piles = new Map(), used = [];
    const collect = (node) => {
      if (node === except) return;
      if (node.isMesh) {
        const shape = (node.geometry.index ? node.geometry.toNonIndexed() : node.geometry.clone()).applyMatrix4(home.clone().multiply(node.matrixWorld));
        piles.set(node.material, [...(piles.get(node.material) || []), shape]);
        used.push(node.geometry);
      }
      node.children.forEach(collect);
    };
    collect(group);
    group.clear();
    for (const [material, shapes] of piles) {
      const mesh = new T.Mesh(T.mergeGeometries(shapes), material);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
      shapes.forEach((shape) => shape.dispose());
    }
    used.forEach((shape) => shape.dispose());
    if (except) group.add(except);
    return group;
  }

  makePart(name, x, z) {
    const group = new T.Group(), body = new T.Group();
    group.position.set(x, 0, z);
    const pad = this.box(2.1, 0.22, 1.9, C.base, 0.1, { roughness: 0.35, clearcoat: 0.8 });
    pad.position.y = 0.08;
    body.position.y = 0.19;
    body.add(...this[`build_${name}`]());
    const wheel = name === "redis" ? this.melt(this.wheel) : null;
    this.melt(body, wheel);
    // Its own materials, so that a broken part can lose its colour alone.
    const paints = new Map();
    body.traverse((mesh) => {
      mesh.userData.part = name;
      if (!mesh.material) return;
      if (!paints.has(mesh.material)) { const own = mesh.material.clone(); own.userData.color = own.color.clone(); paints.set(mesh.material, own); }
      mesh.material = paints.get(mesh.material);
    });
    pad.userData.part = name;
    const lamps = [];
    for (let i = 0; i < 6; i++) {
      const lamp = new T.Mesh(new T.SphereGeometry(0.085, 16, 12), new T.MeshStandardMaterial({ color: C.off, emissive: 0, roughness: 0.3 }));
      lamp.position.y = 0.2; lamp.visible = false;
      group.add(lamp); lamps.push(lamp);
    }
    const halo = new T.Mesh(new T.RingGeometry(1.5, 1.56, 64), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0 }));
    halo.rotation.x = -Math.PI / 2; halo.position.y = 0.012;
    group.add(pad, body, halo);
    this.stage.add(group);
    return { name, group, body, lamps, halo, paints: [...paints.values()], state: "working", dim: 0, sink: 0, jump: 0, up: 2, known: 2 };
  }

  build_web() {
    const out = [this.at(this.box(1.62, 1.1, 1.1, C.shell, 0.07), 0, 0.55, -0.08), this.at(this.box(1.74, 0.1, 1.22, C.dark, 0.04), 0, 1.13, -0.08)];
    out.push(this.at(this.box(0.78, 0.62, 0.05, C.glass, 0.02, { emissive: 0xffc566, emissiveIntensity: 0.75, roughness: 0.2 }), -0.3, 0.45, 0.47));
    out.push(this.at(this.box(0.38, 0.78, 0.05, C.blue, 0.02), 0.45, 0.4, 0.47), this.at(this.cylinder(0.025, 0.025, 0.12, C.brass, { metalness: 1, roughness: 0.2 }), 0.33, 0.4, 0.52));
    for (let i = 0; i < 7; i++) out.push(this.at(this.box(0.235, 0.035, 0.5, i % 2 ? C.shell : C.awning, 0.015), -0.705 + i * 0.235, 0.93, 0.66, 0.42));
    // The umbrella on the roof
    const umbrella = new T.Group();
    const points = []; for (let i = 0; i <= 14; i++) { const a = (i / 14) * 1.35; points.push(new T.Vector2(Math.sin(a) * 0.74 + 0.001, Math.cos(a) * 0.52)); }
    const cloth = new T.Mesh(new T.LatheGeometry(points, 8), this.material(C.awning, { side: T.DoubleSide, flatShading: true, roughness: 0.5 }));
    cloth.castShadow = true; cloth.position.y = 0.62;
    umbrella.add(cloth, this.at(this.cylinder(0.022, 0.022, 1.25, C.dark), 0, 0.56, 0), this.at(this.cylinder(0.006, 0.03, 0.14, C.brass, { metalness: 1, roughness: 0.2 }), 0, 1.2, 0));
    umbrella.position.set(0.25, 1.15, -0.1); umbrella.rotation.z = -0.16;
    return [...out, umbrella];
  }
  build_catalog() {
    const out = [this.at(this.box(1.5, 1.5, 0.95, C.blue, 0.06), 0, 0.75, -0.05)];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const open = r === 1 && c === 2 ? 0.2 : 0;
      out.push(this.at(this.box(0.42, 0.4, 0.08 + open, C.shell, 0.03), -0.47 + c * 0.47, 0.29 + r * 0.46, 0.44 + open / 2));
      out.push(this.at(this.box(0.14, 0.045, 0.06, C.brass, 0.02, { metalness: 1, roughness: 0.22 }), -0.47 + c * 0.47, 0.29 + r * 0.46, 0.51 + open));
    }
    return out;
  }
  build_stock() {
    const out = [], crate = (w, h, d, x, y, z, turn) => {
      const g = new T.Group();
      g.add(this.at(this.box(w, h, d, C.card, 0.03, { roughness: 0.8, clearcoat: 0 }), 0, h / 2, 0), this.at(this.box(w * 0.18, h + 0.012, d + 0.012, 0xe9cf9f, 0.03, { roughness: 0.35 }), 0, h / 2, 0));
      out.push(this.at(g, x, y, z, 0, turn, 0));
    };
    for (let i = 0; i < 4; i++) out.push(this.at(this.box(1.7, 0.06, 0.24, 0x9b7443, 0.02, { roughness: 0.8, clearcoat: 0 }), 0, 0.1, -0.5 + i * 0.34));
    crate(0.82, 0.66, 0.8, -0.4, 0.13, -0.1, 0.05); crate(0.68, 0.54, 0.7, 0.42, 0.13, 0, -0.12); crate(0.62, 0.48, 0.58, -0.2, 0.79, -0.12, 0.35);
    return out;
  }
  build_orders() {
    const metal = { metalness: 1, roughness: 0.18 };
    const bell = new T.Mesh(new T.SphereGeometry(0.27, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), this.material(C.brass, metal));
    bell.castShadow = true;
    const out = [this.at(this.box(1.65, 0.78, 0.95, C.awning, 0.07), 0, 0.39, -0.05), this.at(this.box(1.8, 0.1, 1.1, C.shell, 0.04), 0, 0.82, -0.05)];
    for (let i = 0; i < 5; i++) out.push(this.at(this.box(0.03, 0.62, 0.02, 0xb9402c, 0.01), -0.6 + i * 0.3, 0.38, 0.43));
    out.push(this.at(this.cylinder(0.31, 0.33, 0.06, C.dark), 0.42, 0.9, 0), this.at(bell, 0.42, 0.94, 0), this.at(this.cylinder(0.035, 0.035, 0.1, C.brass, metal), 0.42, 1.24, 0));
    for (let i = 0; i < 4; i++) out.push(this.at(this.box(0.56, 0.02, 0.7, i === 3 ? 0xffffff : 0xe6e3d8, 0.008, { clearcoat: 0 }), -0.42, 0.885 + i * 0.022, -0.02, 0, 0.1 - i * 0.07));
    for (let i = 0; i < 3; i++) out.push(this.at(this.box(0.36, 0.008, 0.035, C.dark, 0.003), -0.42, 0.965, -0.17 + i * 0.13, 0, -0.11));
    return out;
  }
  build_basket() {
    const wire = { metalness: 0.9, roughness: 0.25 }, out = [];
    const ring = (y, w, d) => { for (const s of [-1, 1]) out.push(this.at(this.box(w, 0.055, 0.055, C.steel, 0.02, wire), 0, y, s * d / 2), this.at(this.box(0.055, 0.055, d, C.steel, 0.02, wire), s * w / 2, y, 0)); };
    for (let i = 0; i < 5; i++) ring(0.08 + i * 0.17, 1.12 + i * 0.09, 0.72 + i * 0.07);
    for (let i = -3; i <= 3; i++) for (const s of [-1, 1]) out.push(this.at(this.box(0.03, 0.72, 0.03, C.steel, 0.01, wire), i * 0.21, 0.42, s * 0.5, s * 0.19));
    for (let i = -1; i <= 1; i++) for (const s of [-1, 1]) out.push(this.at(this.box(0.03, 0.72, 0.03, C.steel, 0.01, wire), s * 0.66, 0.42, i * 0.24, 0, 0, -s * 0.24));
    out.push(this.at(this.box(1.05, 0.04, 0.66, C.steel, 0.02, wire), 0, 0.06, 0));
    const handle = new T.Mesh(new T.TorusGeometry(0.56, 0.05, 12, 36, Math.PI), this.material(C.awning)); handle.castShadow = true;
    out.push(this.at(handle, 0, 0.76, 0));
    // Two folded umbrellas inside
    for (const [x, color, lean] of [[-0.25, 0x3c5fa8, 0.32], [0.18, 0xe0a526, -0.22]]) out.push(this.at(this.cylinder(0.1, 0.03, 1.05, color, {}, 8), x, 0.68, 0, 0, 0, lean));
    return out;
  }
  build_payment() {
    const lid = new T.Group();
    lid.add(this.at(this.box(1.05, 0.34, 1.5, C.dark, 0.12, { roughness: 0.3 }), 0, 0, 0), this.at(this.box(0.8, 0.03, 0.42, 0xa8e6c9, 0.015, { emissive: 0x4fd39c, emissiveIntensity: 0.55, roughness: 0.15 }), 0, 0.172, -0.42));
    for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) lid.add(this.at(this.box(0.2, 0.05, 0.13, r === 3 ? [C.bad, C.warn, C.good][c] : C.shell, 0.02), -0.26 + c * 0.26, 0.18, 0 + r * 0.18));
    lid.position.set(0, 0.62, 0); lid.rotation.x = 0.36;
    const card = new T.Group();
    card.add(this.at(this.box(0.82, 0.035, 0.62, C.blue, 0.015, { roughness: 0.2, clearcoat: 1 }), 0, 0, 0), this.at(this.box(0.13, 0.038, 0.1, C.brass, 0.01, { metalness: 1, roughness: 0.2 }), -0.24, 0.002, 0.04));
    card.position.set(0, 0.28, 0.82); card.rotation.x = 0.36;
    return [this.at(this.box(0.75, 0.5, 0.75, C.shell, 0.1), 0, 0.24, -0.2), lid, card];
  }
  build_mail() {
    const top = new T.Mesh(new T.CylinderGeometry(0.62, 0.62, 0.95, 40, 1, false, 0, Math.PI), this.material(C.post)); top.castShadow = true;
    top.rotation.set(0, 0, Math.PI / 2); top.rotation.order = "ZXY";
    const barrel = this.at(this.cylinder(0.61, 0.61, 0.96, C.post), 0, 0.98, -0.05, Math.PI / 2);
    return [this.at(this.box(1.22, 0.98, 0.96, C.post, 0.05), 0, 0.5, -0.05), barrel,
      this.at(this.box(0.78, 0.1, 0.05, C.dark, 0.02), 0, 1.12, 0.43), this.at(this.box(0.9, 0.04, 0.12, 0xdcae1f, 0.02), 0, 1.2, 0.46, 0.4),
      this.at(this.box(0.66, 0.46, 0.03, C.shell, 0.01), 0, 0.52, 0.44), this.at(this.box(0.4, 0.3, 0.02, C.blue, 0.01), 0, 0.52, 0.46),
      this.at(this.box(0.46, 0.02, 0.32, 0xffffff, 0.008), 0.05, 1.13, 0.55, 0.12, 0.1)];
  }
  build_database() {
    const out = [];
    for (let i = 0; i < 3; i++) {
      out.push(this.at(this.cylinder(0.84, 0.84, 0.46, C.shell, { roughness: 0.25, clearcoat: 1 }, 64), 0, 0.27 + i * 0.56, 0));
      out.push(this.at(this.cylinder(0.79, 0.79, 0.12, C.steel, { metalness: 1, roughness: 0.2 }, 64), 0, 0.54 + i * 0.56, 0));
      for (let k = 0; k < 5; k++) out.push(this.at(this.cylinder(0.035, 0.035, 0.03, k ? 0x86a89b : C.good, k ? {} : { emissive: C.good, emissiveIntensity: 1 }, 12), Math.sin(-0.3 + k * 0.15) * 0.845, 0.27 + i * 0.56, Math.cos(-0.3 + k * 0.15) * 0.845, Math.PI / 2, 0, 0));
    }
    out.push(this.at(this.cylinder(0.7, 0.78, 0.07, C.shell, { roughness: 0.3, clearcoat: 1 }, 64), 0, 1.75, 0));
    return out;
  }
  build_redis() {
    // A turntable with little trays: the queue goes round
    const wheel = new T.Group();
    wheel.add(this.at(this.cylinder(0.92, 0.92, 0.14, C.shell, { clearcoat: 1 }, 64), 0, 0, 0));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2, tray = this.box(0.32, 0.34, 0.1, [C.awning, C.post, C.blue, C.card][i % 4], 0.03);
      wheel.add(this.at(tray, Math.sin(a) * 0.62, 0.24, Math.cos(a) * 0.62, 0, a));
    }
    wheel.add(this.at(this.cylinder(0.1, 0.16, 0.6, C.steel, { metalness: 1, roughness: 0.2 }), 0, 0.3, 0), this.at(new T.Mesh(new T.SphereGeometry(0.14, 24, 16), this.material(C.awning)), 0, 0.68, 0));
    wheel.position.y = 0.46;
    this.wheel = wheel;
    return [this.at(this.cylinder(0.55, 0.8, 0.4, C.dark), 0, 0.2, 0), wheel];
  }

  spot(name) { const [x, z] = name === "door" ? DOOR[this.shape] : PLACES[this.shape][name]; return new T.Vector3(x, RAIL, z); }

  makeRail(link) {
    const [from, to] = link.split(">"), a = this.spot(from), b = this.spot(to), way = b.clone().sub(a), side = new T.Vector3(-way.z, 0, way.x).normalize();
    const bend = { "orders>database": 0.5, "web>stock": -0.35, "catalog>database": -0.8, "mail>database": 0.5, "payment>database": 0.35, "web>catalog": -0.8, "web>basket": 1, "orders>redis": 0.1, "orders>stock": -0.2 }[link] || 0;
    const middle = a.clone().lerp(b, 0.5).addScaledVector(side, bend);
    middle.y += 0.18;
    const curve = new T.CatmullRomCurve3([a, a.clone().lerp(middle, 0.5).addScaledVector(side, bend * 0.25), middle, middle.clone().lerp(b, 0.5).addScaledVector(side, bend * 0.25), b]);
    const steel = this.material(C.steel, { metalness: 1, roughness: 0.2, clearcoat: 0 }), group = new T.Group();
    for (const s of [-1, 1]) {
      const points = curve.getSpacedPoints(24).map((point, i) => { const t = curve.getTangentAt(i / 24); return point.clone().add(new T.Vector3(-t.z, 0, t.x).normalize().multiplyScalar(s * 0.105)).setY(point.y - 0.1); });
      const rail = new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3(points), 48, 0.036, 8), steel);
      rail.castShadow = true;
      group.add(rail);
    }
    const length = curve.getLength(), posts = Math.floor(length / 1.7);
    for (let i = 1; i <= posts; i++) {
      const at = i / (posts + 1), p = curve.getPointAt(at), t = curve.getTangentAt(at);
      if (Math.abs(p.x) > this.size[0] / 2 - 0.2 || Math.abs(p.z) > this.size[1] / 2 - 0.2) continue;
      const post = this.cylinder(0.025, 0.04, p.y - 0.12, C.steel, { metalness: 1, roughness: 0.25 }, 10), tie = this.box(0.27, 0.03, 0.05, C.steel, 0.01, { metalness: 1, roughness: 0.25 });
      group.add(this.at(post, p.x, (p.y - 0.12) / 2, p.z), this.at(tie, p.x, p.y - 0.13, p.z, 0, Math.atan2(t.x, t.z)));
    }
    this.melt(group);
    // The breaker: a gate that drops across the rail
    const gate = new T.Group(), g = Math.min(0.42, 1.5 / length), p = curve.getPointAt(g), t = curve.getTangentAt(g);
    const arm = this.box(0.6, 0.5, 0.34, C.warn, 0.06, { emissive: 0xffa000, emissiveIntensity: 0.35 });
    gate.add(arm, this.at(this.box(0.615, 0.15, 0.355, C.dark, 0.02), 0, 0.01, 0));
    gate.position.copy(p); gate.rotation.y = Math.atan2(t.x, t.z); gate.scale.setScalar(0.001);
    group.add(gate);
    this.stage.add(group);
    return { link, from, to, curve, length, gate, gateAt: g, shut: 0, open: false, debt: Math.random(), rate: 0, bad: 0, skipped: 0, stand: 0 };
  }

  // Following the shop

  show(frame) {
    this.frame = frame;
    const seen = shoppers(frame);
    for (const [link, rail] of Object.entries(this.rails)) {
      let data = frame.links[link];
      if (link === "door>web") data = { rate: seen.all, bad: seen.failed, skipped: 0, stand: seen.stand_in };
      if (link === "redis>mail") data = { rate: frame.services.mail?.rate || 0, bad: frame.services.mail?.bad || 0, skipped: 0 };
      if (link === "mail>database" && data) data = { ...data, rate: Math.min(data.rate, frame.services.mail?.rate || 0) };
      Object.assign(rail, { rate: 0, bad: 0, skipped: 0, stand: 0, open: false }, data);
      rail.shut = rail.open ? 1 : 0;
    }
    for (const [name, part] of Object.entries(this.parts)) {
      const state = condition(frame, name), copies = frame.services[name]?.copies || [{ up: true }];
      const up = copies.filter((copy) => copy.up).length;
      if (up < part.up && copies.length >= part.known) this.burst(part);
      part.state = state; part.up = up; part.known = copies.length;
      const across = Math.min(copies.length, part.lamps.length);
      part.lamps.forEach((lamp, i) => {
        lamp.visible = i < across;
        lamp.position.x = (i - (across - 1) / 2) * 0.26; lamp.position.z = 0.82;
        const color = !copies[i]?.up ? C.bad : MOOD[state === "restarting" ? "working" : state];
        lamp.material.color.setHex(color); lamp.material.emissive.setHex(color); lamp.material.emissiveIntensity = 0.9;
      });
    }
  }

  burst(part) {
    part.jump = 1;
    if (this.still) return;
    for (let i = 0; i < 14; i++) {
      const puff = new T.Mesh(new T.SphereGeometry(0.16 + Math.random() * 0.16, 14, 10), new T.MeshStandardMaterial({ color: 0xffffff, roughness: 1, transparent: true, opacity: 0.9 }));
      puff.position.copy(part.group.position).add(new T.Vector3((Math.random() - 0.5) * 1.2, 0.5 + Math.random() * 0.8, (Math.random() - 0.5) * 1.2));
      puff.userData = { v: new T.Vector3((Math.random() - 0.5) * 3, 1.4 + Math.random() * 2, (Math.random() - 0.5) * 3), life: 1 };
      this.scene.add(puff); this.puffs.push(puff);
    }
  }

  spawn(dt) {
    for (const rail of Object.values(this.rails)) {
      const busy = Math.min(9, rail.rate * 0.34);
      rail.debt += busy * dt;
      while (rail.debt > 1) {
        rail.debt -= 1;
        if (this.marbles.length >= MARBLES) break;
        const dice = Math.random() * Math.max(rail.rate, 0.001);
        const fate = dice < rail.skipped ? "back" : dice < rail.skipped + rail.bad ? "fall" : dice < rail.skipped + rail.bad + rail.stand ? "stand" : "ok";
        this.marbles.push({ rail, t: 0, fate, speed: 3.1 + Math.random() * 0.7, until: fate === "back" ? rail.gateAt - 0.02 : fate === "fall" ? 0.55 + Math.random() * 0.3 : 1, size: 1, pos: new T.Vector3(), v: null, spin: 0 });
      }
    }
  }

  roll(dt) {
    const m = new T.Matrix4(), q = new T.Quaternion(), s = new T.Vector3(), color = new T.Color(), [w, d] = this.size;
    const paint = { ok: 0xffffff, stand: C.warn, back: C.warn, fall: C.bad };
    this.marbles = this.marbles.filter((ball) => {
      if (!ball.v) {
        const step = (ball.speed * dt) / ball.rail.length;
        ball.t += ball.returning ? -step * 0.8 : step;
        if (ball.returning && ball.t <= 0) return false;
        if (ball.t >= ball.until) {
          if (ball.fate === "back") { ball.returning = true; ball.t = ball.until; }
          else if (ball.fate === "fall") {
            const t = ball.rail.curve.getTangentAt(ball.t), way = Math.random() < 0.5 ? -1 : 1;
            ball.v = new T.Vector3(t.x * 1.6 - t.z * way * 1.4, 1.5 + Math.random(), t.z * 1.6 + t.x * way * 1.4);
            ball.life = 3.2;
          } else return false;
        }
        if (!ball.v) ball.rail.curve.getPointAt(Math.min(1, Math.max(0, ball.t)), ball.pos);
      } else {
        ball.v.y -= 12 * dt;
        ball.pos.addScaledVector(ball.v, dt);
        const on = Math.abs(ball.pos.x) < w / 2 && Math.abs(ball.pos.z) < d / 2, ground = (on ? 0 : -0.95) + SIZE;
        if (ball.pos.y < ground && (on ? ball.pos.y > -0.3 : true)) { ball.pos.y = ground; ball.v.y = Math.abs(ball.v.y) > 0.6 ? Math.abs(ball.v.y) * 0.46 : 0; ball.v.x *= 0.86; ball.v.z *= 0.86; }
        ball.life -= dt;
        if (ball.life < 0) return false;
        ball.size = Math.min(1, ball.life * 2);
      }
      return true;
    });
    this.marbles.forEach((ball, i) => {
      m.compose(ball.pos, q, s.setScalar(ball.size));
      this.balls.setMatrixAt(i, m);
      const turned = ball.fate === "ok" || ball.fate === "stand" ? paint[ball.fate] : ball.v || ball.returning || ball.t > ball.until - 0.3 ? paint[ball.fate] : 0xffffff;
      this.balls.setColorAt(i, color.setHex(turned));
    });
    this.balls.count = this.marbles.length;
    this.balls.instanceMatrix.needsUpdate = true;
    this.balls.instanceColor.needsUpdate = true;
  }

  move(dt) {
    const ease = 1 - Math.exp(-dt * 7), grey = new T.Color(0x6f7d78), t = this.clock;
    for (const part of Object.values(this.parts)) {
      const down = part.state === "down" || part.state === "crashed", chosen = this.chosen === part.name;
      part.dim += ((down ? 0.78 : 0) - part.dim) * ease;
      part.sink += ((down ? 1 : 0) - part.sink) * ease;
      part.jump = Math.max(0, part.jump - dt * 1.6);
      const hop = Math.sin(part.jump * Math.PI) * 0.7;
      part.body.position.set(0, 0.19 - part.sink * 0.2 + hop, 0);
      part.body.rotation.set(0, 0, part.sink * 0.13 + part.jump * Math.sin(part.jump * 20) * 0.16);
      if (!this.still) {
        if (part.state === "errors") part.body.position.x = Math.sin(t * 47) * 0.028 * (Math.sin(t * 5) > 0 ? 1 : 0);
        if (part.state === "slow") part.body.rotation.z = Math.sin(t * 1.6) * 0.05;
      }
      for (const paint of part.paints) { paint.color.copy(paint.userData.color).lerp(grey, part.dim); if (paint.emissiveIntensity) paint.emissiveIntensity = (paint.userData.glow ??= paint.emissiveIntensity) * (1 - part.dim); }
      part.halo.material.opacity += ((chosen ? 0.95 : 0) - part.halo.material.opacity) * ease;
      if (part.state === "slow" || part.state === "errors") part.lamps.forEach((lamp) => (lamp.material.emissiveIntensity = 0.5 + 0.6 * Math.abs(Math.sin(t * 4))));
    }
    if (this.wheel && !this.still) this.wheel.rotation.y += dt * (this.parts.redis.state === "down" ? 0 : this.parts.redis.state === "slow" ? 0.08 : 0.55);
    for (const rail of Object.values(this.rails)) {
      const now = rail.gate.scale.x, next = now + (Math.max(0.001, rail.shut) - now) * ease;
      rail.gate.scale.setScalar(next);
      rail.gate.visible = next > 0.02;
    }
    this.puffs = this.puffs.filter((puff) => {
      puff.position.addScaledVector(puff.userData.v, dt); puff.userData.v.multiplyScalar(1 - dt * 2.4);
      puff.scale.multiplyScalar(1 + dt * 1.2); puff.userData.life -= dt * 1.1; puff.material.opacity = puff.userData.life * 0.85;
      if (puff.userData.life > 0) return true;
      this.scene.remove(puff); puff.geometry.dispose(); puff.material.dispose();
      return false;
    });
    this.turn += (this.turnTo - this.turn) * ease;
    this.aim();
  }

  // Looking

  aim() {
    const tall = this.shape === "tall", wide = this.camera.aspect;
    const height = tall ? 1.02 : 0.72, angle = this.turn + (tall ? 0 : -0.1);
    const fit = tall ? Math.max(35 / Math.min(1, wide * 1.25), 46) : Math.max(56.5 / wide, 32);
    this.camera.position.set(Math.sin(angle) * Math.cos(height) * fit, Math.sin(height) * fit, Math.cos(angle) * Math.cos(height) * fit);
    const [x, y, z] = tall ? [0, 0, -1.7] : [-0.05, 0, -0.8];
    this.camera.position.x += x; this.camera.position.z += z;
    this.camera.lookAt(x, y, z);
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h || !this.renderer) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.layout(w / h < 0.95 ? "tall" : "wide");
  }

  /** Where on the screen a part's name belongs, in pixels. */
  labels() {
    const { clientWidth: w, clientHeight: h } = this.canvas, out = {};
    for (const [name, part] of Object.entries(this.parts)) {
      const p = part.group.position.clone(); p.y = 0; p.z += 1.22;
      p.project(this.camera);
      out[name] = [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h];
    }
    return out;
  }

  find(event) {
    const box = this.canvas.getBoundingClientRect(), ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2), this.camera);
    return ray.intersectObjects(Object.values(this.parts).map((part) => part.group), true).find((hit) => hit.object.userData.part)?.object.userData.part;
  }

  listen() {
    let from = null, moved = 0;
    this.canvas.addEventListener("pointerdown", (event) => { from = { x: event.clientX, turn: this.turnTo }; moved = 0; });
    addEventListener("pointermove", (event) => {
      if (!from) { if (event.target === this.canvas && event.pointerType === "mouse") this.canvas.style.cursor = this.find(event) ? "pointer" : "grab"; return; }
      moved = Math.max(moved, Math.abs(event.clientX - from.x));
      this.turnTo = T.MathUtils.clamp(from.turn - (event.clientX - from.x) * 0.004, -0.75, 0.75);
    });
    addEventListener("pointerup", (event) => { if (from && moved < 6 && event.target === this.canvas) { const name = this.find(event); if (name) this.pick(name); } from = null; });
    addEventListener("pointercancel", () => (from = null));
  }

  /** Draw one moment. */
  draw(now) {
    const dt = Math.min(0.05, (now - this.last) / 1000 || 0);
    this.last = now; this.clock += dt;
    this.spawn(dt * (this.still ? 0.4 : 1)); this.roll(dt * (this.still ? 0.5 : 1)); this.move(dt);
    this.renderer.render(this.scene, this.camera);
  }
}
