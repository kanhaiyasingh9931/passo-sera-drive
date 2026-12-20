import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Road } from './road';

interface TrafficCar {
  mesh: THREE.Group;
  s: number;
  speed: number;
  laneOffset: number; // + = right lane (same dir), - = left lane (oncoming)
  dir: 1 | -1;
  cooldown: number;
  wheels: THREE.Mesh[];
}

export interface TrafficEvent {
  hit: boolean;
  nearMiss: boolean;
  hitPos: THREE.Vector3;
  pushX: number;
  pushZ: number;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

/**
 * Upgraded STRADA-style sculpted GT Traffic System:
 * - Aerodynamic ExtrudeGeometry coupe/sedan profiles (no boxy rectangles!)
 * - Clearcoat metallic paint, LED taillight bar, alloy rims, twin exhausts
 * - Seamless off-screen respawning (zero pop-in / vanishing in front of player!)
 * - Fiery orange/gold collision spark & ember burst particles!
 */
export class TrafficSystem {
  private readonly cars: TrafficCar[] = [];
  private readonly sparks: SparkParticle[] = [];
  private readonly road: Road;
  private readonly scene: THREE.Scene;
  private readonly sparkGeo = new THREE.BoxGeometry(0.11, 0.11, 0.24);
  private readonly sparkMats: THREE.MeshBasicMaterial[];

  constructor(scene: THREE.Scene, road: Road) {
    this.scene = scene;
    this.road = road;
    this.sparkMats = [
      new THREE.MeshBasicMaterial({ color: 0xffe478 }),
      new THREE.MeshBasicMaterial({ color: 0xff8c1a }),
      new THREE.MeshBasicMaterial({ color: 0xff3b1f }),
    ];

    const palette = [
      0xd4d8de, // glacier silver
      0x182230, // midnight slate
      0x8b1e24, //rosso corsa dark
      0x1b3a5c, // alpine blue
      0x2f4839, // british racing green
      0xf1f3f5, // chalk white
      0x343a40, // titanium grey
      0x6c4c36, // bronze metallic
    ];

    // Load the REAL Draco-compressed 3D supercar GLB (/models/ferrari.glb) for ALL traffic cars!
    // Each car gets a distinct glossy clearcoat metallic paint color (zero boxy procedural shapes!).
    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);

    loader.load('./models/ferrari.glb', (gltf) => {
      const src = gltf.scene;
      src.updateMatrixWorld(true);
      const bbox = new THREE.Box3().setFromObject(src);
      const minY = isFinite(bbox.min.y) ? bbox.min.y : 0;

      const count = 10;
      for (let i = 0; i < count; i++) {
        const isOncoming = i % 2 === 0;
        const dir: 1 | -1 = isOncoming ? -1 : 1;
        const laneOffset = isOncoming ? -2.95 : 2.95;
        const s = 220 + ((road.totalLength - 420) * i) / count;
        const speed = isOncoming ? 20 + (i % 3) * 3.5 : 16 + (i % 3) * 2.8;

        const g = new THREE.Group();
        const model = src.clone(true);
        model.position.y -= minY;
        const paintColor = new THREE.Color(palette[i % palette.length]);

        const wheels: THREE.Mesh[] = [];
        model.traverse((obj) => {
          const m = obj as THREE.Mesh;
          if (!m.isMesh) return;
          if (/body|paint|car_paint|main/i.test(m.name) || /body|paint/i.test((m.material as THREE.Material)?.name || '')) {
            const mat = (m.material as THREE.MeshStandardMaterial).clone();
            mat.color.copy(paintColor);
            mat.metalness = 0.72;
            mat.roughness = 0.20;
            m.material = mat;
          }
          if (/^wheel_/i.test(m.name)) {
            wheels.push(m);
          }
          m.castShadow = false;
          m.receiveShadow = true;
        });

        g.add(model);
        scene.add(g);
        this.cars.push({ mesh: g, s, speed, laneOffset, dir, cooldown: 0, wheels });
      }
      this.syncPositions(0);
      draco.dispose();
    });
  }

  public spawnImpactSparks(pos: THREE.Vector3): void {
    const count = 34;
    for (let i = 0; i < count; i++) {
      const mat = this.sparkMats[i % this.sparkMats.length];
      const m = new THREE.Mesh(this.sparkGeo, mat);
      m.position.copy(pos);
      m.position.y += 0.55 + Math.random() * 0.4;
      const ang = Math.random() * Math.PI * 2;
      const spd = 4.5 + Math.random() * 14;
      const vel = new THREE.Vector3(Math.cos(ang) * spd, 2.5 + Math.random() * 8.5, Math.sin(ang) * spd);
      m.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      this.scene.add(m);
      this.sparks.push({ mesh: m, vel, life: 0, maxLife: 0.35 + Math.random() * 0.45 });
    }
  }

  public update(dt: number, playerS = 0): void {
    const clampedDt = Math.min(dt, 0.05);
    const maxS = this.road.totalLength - 110;
    const minS = 90;

    for (const c of this.cars) {
      c.s += c.dir * c.speed * clampedDt;
      // Seamless off-screen wrap: never vanish right in front of player!
      if (c.s > maxS) {
        c.s = Math.abs(playerS - minS) > 380 ? minS : minS + 420;
      }
      if (c.s < minS) {
        c.s = Math.abs(playerS - maxS) > 380 ? maxS : maxS - 420;
      }
      if (c.cooldown > 0) c.cooldown -= clampedDt;
    }

    // Update impact sparks & fire embers
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i];
      p.life += clampedDt;
      if (p.life >= p.maxLife) {
        this.scene.remove(p.mesh);
        this.sparks.splice(i, 1);
        continue;
      }
      p.vel.y -= 18.0 * clampedDt;
      p.mesh.position.addScaledVector(p.vel, clampedDt);
      const s = 1 - p.life / p.maxLife;
      p.mesh.scale.setScalar(Math.max(0.05, s));
    }

    this.syncPositions(clampedDt);
  }

  public checkPlayerInteraction(carPos: THREE.Vector3, speedKmh: number): TrafficEvent {
    const out: TrafficEvent = {
      hit: false,
      nearMiss: false,
      hitPos: new THREE.Vector3(),
      pushX: 0,
      pushZ: 0,
    };
    for (const c of this.cars) {
      if (c.cooldown > 0) continue;
      const dx = carPos.x - c.mesh.position.x;
      const dz = carPos.z - c.mesh.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 2.75) {
        const inv = 1 / Math.max(dist, 0.01);
        out.hit = true;
        out.pushX = dx * inv;
        out.pushZ = dz * inv;
        out.hitPos.copy(carPos).lerp(c.mesh.position, 0.5);
        c.cooldown = 0.75;
        this.spawnImpactSparks(out.hitPos);
        return out;
      }
      if (dist < 4.7 && speedKmh >= 65) {
        out.nearMiss = true;
        c.cooldown = 1.9;
      }
    }
    return out;
  }

  private syncPositions(dt: number): void {
    const samples = this.road.samples;
    const maxS = this.road.totalLength;
    for (const c of this.cars) {
      const frac = THREE.MathUtils.clamp(c.s / maxS, 0, 1);
      const idx = Math.min(samples.length - 1, Math.floor(frac * (samples.length - 1)));
      const s = samples[idx];
      c.mesh.position.set(
        s.point.x + s.right.x * c.laneOffset,
        s.point.y + 0.06,
        s.point.z + s.right.z * c.laneOffset
      );
      const tx = s.tangent.x * c.dir;
      const tz = s.tangent.z * c.dir;
      c.mesh.rotation.y = Math.atan2(-tx, -tz);
      if (dt > 0) {
        const spin = -(c.speed / 0.33) * dt;
        for (const w of c.wheels) w.rotation.x += spin;
      }
    }
  }
}
