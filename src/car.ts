import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ControlInput } from './controls';
import { Road, RoadSample } from './road';

export interface CarTelemetry {
  speedKmh: number;
  speedKmhFloat: number;
  rpm: number;
  gear: string;
  slipIntensity: number;
  roadProgressMeters: number;
  roadSample: RoadSample;
  splashed?: boolean;
}

const GEAR_MAX_SPEEDS = [0, 48, 86, 126, 166, 202, 238]; // km/h per gear 1..6

interface SpinWheel {
  obj: THREE.Object3D;
  baseRx: number;
}

export class Car {
  public readonly group = new THREE.Group();
  public readonly ready: Promise<void>;
  private resolveReady!: () => void;
  private readonly bodyGroup = new THREE.Group();
  private readonly placeholderGroup = new THREE.Group();
  private readonly frontSteerPivots: THREE.Group[] = [];
  private readonly spinWheels: SpinWheel[] = [];
  private readonly tailLightMat: THREE.MeshStandardMaterial;
  private readonly headlights: THREE.SpotLight[] = [];

  // Physics state
  public readonly position = new THREE.Vector3();
  public heading = 0; // radians; 0 = facing -Z
  private velX = 0;
  private velZ = 0;
  private roadHintIndex = 0;
  private currentPitch = 0;
  private currentRoll = 0;
  private wheelSpin = 0;
  private smoothRpm = 900;
  private currentGear = 1;

  constructor() {
    this.tailLightMat = new THREE.MeshStandardMaterial({
      color: 0xcc1622,
      emissive: 0xff1424,
      emissiveIntensity: 0.9,
      roughness: 0.18,
      metalness: 0.1,
    });

    // Minimal hidden placeholder until async GLB finishes loading
    const placeholderBox = new THREE.Mesh(
      new THREE.BoxGeometry(1.9, 0.7, 4.4),
      new THREE.MeshStandardMaterial({ color: 0x6f7782 })
    );
    placeholderBox.position.y = 0.55;
    this.placeholderGroup.add(placeholderBox);
    this.placeholderGroup.visible = false;
    this.bodyGroup.add(this.placeholderGroup);

    // Soft grounded contact shadow decal under the chassis (STRADA-style heavy planted look)
    const shCanvas = document.createElement('canvas');
    shCanvas.width = 128;
    shCanvas.height = 256;
    const sctx = shCanvas.getContext('2d')!;
    const sgrad = sctx.createRadialGradient(64, 128, 12, 64, 128, 118);
    sgrad.addColorStop(0.0, 'rgba(0, 0, 0, 0.88)');
    sgrad.addColorStop(0.48, 'rgba(0, 0, 0, 0.56)');
    sgrad.addColorStop(0.80, 'rgba(0, 0, 0, 0.14)');
    sgrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    sctx.fillStyle = sgrad;
    sctx.fillRect(0, 0, 128, 256);
    const shTex = new THREE.CanvasTexture(shCanvas);
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.55, 5.25),
      new THREE.MeshBasicMaterial({
        map: shTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.03;
    this.group.add(shadowPlane);

    // Twin front headlight beams (auto-brighten in Sunset, Dusk & inside tunnels!)
    for (const sx of [-0.68, 0.68]) {
      const spot = new THREE.SpotLight(0xfff1d0, 0, 62, Math.PI * 0.19, 0.55, 1.25);
      spot.position.set(sx, 0.66, -2.05);
      spot.target.position.set(sx * 1.4, 0.1, -24);
      this.bodyGroup.add(spot);
      this.bodyGroup.add(spot.target);
      this.headlights.push(spot);
    }

    this.group.add(this.bodyGroup);
    this.ready = new Promise<void>((resolve) => {
      this.resolveReady = resolve;
    });
    this.loadFerrariModel();
  }

  private loadFerrariModel(): void {
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('./draco/');

    const gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(dracoLoader);

    gltfLoader.load(
      './models/ferrari.glb',
      (gltf) => {
        const model = gltf.scene;

        const bodyMat = new THREE.MeshPhysicalMaterial({
          color: 0x6f7782,
          metalness: 0.85,
          roughness: 0.16,
          clearcoat: 1.0,
          clearcoatRoughness: 0.05,
          envMapIntensity: 2.0,
        });

        const darkTrimMat = new THREE.MeshStandardMaterial({
          color: 0x1b1f26,
          metalness: 0.88,
          roughness: 0.24,
          envMapIntensity: 1.6,
        });

        const glassMat = new THREE.MeshPhysicalMaterial({
          color: 0x0b111b,
          transmission: 0.3,
          opacity: 0.82,
          transparent: true,
          roughness: 0.05,
          metalness: 0.1,
          clearcoat: 1.0,
          clearcoatRoughness: 0.03,
          envMapIntensity: 2.0,
        });

        model.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;

          mesh.castShadow = true;
          mesh.receiveShadow = true;

          const name = mesh.name;
          if (name === 'body') {
            mesh.material = bodyMat;
          } else if (name === 'trim' || name.startsWith('rim_')) {
            mesh.material = darkTrimMat;
          } else if (name === 'glass') {
            mesh.material = glassMat;
          } else if (name === 'lights_red') {
            mesh.material = this.tailLightMat;
          }
        });

        // Verify orientation using front vs rear wheel Z positions:
        // Front must face -Z and rear taillights must face +Z toward the chase camera.
        const wheelFL = model.getObjectByName('wheel_fl');
        const wheelFR = model.getObjectByName('wheel_fr');
        const wheelRL = model.getObjectByName('wheel_rl');
        const wheelRR = model.getObjectByName('wheel_rr');

        model.updateMatrixWorld(true);
        if (wheelFL && wheelRL) {
          const frontPos = new THREE.Vector3();
          const rearPos = new THREE.Vector3();
          wheelFL.getWorldPosition(frontPos);
          wheelRL.getWorldPosition(rearPos);
          if (frontPos.z > rearPos.z) {
            model.rotation.y += Math.PI;
          }
        }

        // Ground cleanly so tires sit on y = 0
        model.updateMatrixWorld(true);
        const bbox = new THREE.Box3().setFromObject(model);
        if (isFinite(bbox.min.y)) {
          model.position.y -= bbox.min.y;
        }

        // Wire wheel spin and front-axle steering pivots.
        // In ferrari.glb, wheel_* nodes carry a -PI/2 X rotation, so wrapping front wheels
        // in a parent pivot with identity rotation ensures steering rotates around world +Y.
        const frontWheels = [wheelFL, wheelFR].filter((w): w is THREE.Object3D => Boolean(w));
        for (const fw of frontWheels) {
          const parent = fw.parent;
          if (parent) {
            const steerPivot = new THREE.Group();
            steerPivot.position.copy(fw.position);
            parent.add(steerPivot);
            steerPivot.add(fw);
            fw.position.set(0, 0, 0);
            this.frontSteerPivots.push(steerPivot);
          }
        }

        const allWheels = [wheelFL, wheelFR, wheelRL, wheelRR].filter(
          (w): w is THREE.Object3D => Boolean(w)
        );
        for (const w of allWheels) {
          this.spinWheels.push({ obj: w, baseRx: w.rotation.x });
        }

        // Keep ferrari.glb's own sculpted circular taillights (remove boxy placeholder strips)
        this.bodyGroup.remove(this.placeholderGroup);
        this.bodyGroup.add(model);
        dracoLoader.dispose();
        this.resolveReady();
      },
      undefined,
      (err) => {
        console.error('Failed to load /models/ferrari.glb:', err);
        this.placeholderGroup.visible = true;
        this.resolveReady();
      }
    );
  }

  public resetToRoad(road: Road, sampleIndex = 6): void {
    const s = road.samples[Math.min(sampleIndex, road.samples.length - 1)];
    this.position.copy(s.point);
    this.position.y += 0.08;
    this.heading = Math.atan2(-s.tangent.x, -s.tangent.z);
    this.velX = 0;
    this.velZ = 0;
    this.roadHintIndex = sampleIndex;
    this.currentPitch = Math.asin(THREE.MathUtils.clamp(s.tangent.y, -0.5, 0.5));
    this.currentRoll = 0;
    this.currentGear = 1;
    this.smoothRpm = 900;
    this.syncTransform();
  }

  public update(
    dt: number,
    input: ControlInput,
    road: Road,
    freeRoam = false,
    getTerrainY?: (x: number, z: number) => number
  ): CarTelemetry {
    const clampedDt = Math.min(dt, 0.05);

    const fwdX = -Math.sin(this.heading);
    const fwdZ = -Math.cos(this.heading);
    const rightX = Math.cos(this.heading);
    const rightZ = -Math.sin(this.heading);

    // Decompose velocity into car-local forward and lateral components
    let forwardSpeed = this.velX * fwdX + this.velZ * fwdZ;
    let lateralSpeed = this.velX * rightX + this.velZ * rightZ;

    const speedMs = Math.hypot(this.velX, this.velZ);
    const speedKmh = speedMs * 3.6;

    // Acceleration, braking, and reverse
    const maxSpeedMs = 64.5; // ~232 km/h
    const maxReverseMs = -12.0;

    if (input.throttle > 0.01) {
      const powerScale = 1.0 - Math.pow(Math.max(0, forwardSpeed) / maxSpeedMs, 1.6);
      const accel = 24.5 * Math.max(0.08, powerScale) * input.throttle;
      forwardSpeed += accel * clampedDt;
    }

    if (input.brake > 0.01) {
      if (forwardSpeed > 1.2) {
        forwardSpeed -= 34.0 * input.brake * clampedDt;
      } else {
        forwardSpeed -= 13.5 * input.brake * clampedDt;
        forwardSpeed = Math.max(maxReverseMs, forwardSpeed);
      }
    }

    if (input.handbrake) {
      // Gentle drift drag instead of killing momentum so hairpins slide cleanly!
      const decel = 6.2 * clampedDt;
      if (Math.abs(forwardSpeed) <= decel) {
        forwardSpeed = 0;
      } else {
        forwardSpeed -= Math.sign(forwardSpeed) * decel;
      }
      if (input.throttle > 0.1) {
        forwardSpeed += 7.5 * input.throttle * clampedDt;
      }
    }

    // Smooth natural coasting: low rolling resistance so releasing W glides naturally instead of braking
    if (input.throttle < 0.05 && input.brake < 0.05) {
      forwardSpeed *= Math.exp(-0.18 * clampedDt);
    }
    forwardSpeed -= forwardSpeed * Math.abs(forwardSpeed) * 0.00085 * clampedDt;

    // Speed-sensitive steering curve
    const moveDir = forwardSpeed >= -0.2 ? 1 : -1;
    const lowSpeedRamp = THREE.MathUtils.clamp(Math.abs(forwardSpeed) / 5.5, 0, 1);
    const highSpeedDamp = 1.0 / (1.0 + 0.019 * speedKmh);
    const driftYawBoost = input.handbrake ? 1.65 : 1.0;
    const yawRate = input.steer * 2.65 * lowSpeedRamp * highSpeedDamp * driftYawBoost * moveDir;
    this.heading += yawRate * clampedDt;

    const newFwdX = -Math.sin(this.heading);
    const newFwdZ = -Math.cos(this.heading);
    const newRightX = Math.cos(this.heading);
    const newRightZ = -Math.sin(this.heading);

    // Juicy rear slip-angle drift when holding Space (handbrake)
    const lateralGrip = input.handbrake ? 1.45 : 9.8;
    lateralSpeed *= Math.exp(-lateralGrip * clampedDt);

    this.velX = newFwdX * forwardSpeed + newRightX * lateralSpeed;
    this.velZ = newFwdZ * forwardSpeed + newRightZ * lateralSpeed;

    this.position.x += this.velX * clampedDt;
    this.position.z += this.velZ * clampedDt;

    // Road surface tracking & REAL off-road 4-corner terrain physics + water splash reset!
    const query = road.findClosestSample(this.position, this.roadHintIndex);
    this.roadHintIndex = query.index;

    let offRoadPitch = 0;
    let offRoadRoll = 0;
    let isOffRoad = false;
    let splashed = false;

    const maxHalfW = road.roadWidth * 0.5 - 0.55;
    const inTunnelWall =
      (query.sample.s >= 896 && query.sample.s <= 994) ||
      (query.sample.s >= 2096 && query.sample.s <= 2204);
    // Guardrails clamp when ROAM is OFF, AND concrete tunnel walls ALWAYS clamp so you NEVER clip into tunnels!
    if (!freeRoam || inTunnelWall) {
      this.position.y = query.heightAtCar;
      if (Math.abs(query.lateralOffset) > maxHalfW) {
        const sign = Math.sign(query.lateralOffset);
        const excess = Math.abs(query.lateralOffset) - maxHalfW;
        this.position.x -= query.sample.right.x * sign * excess;
        this.position.z -= query.sample.right.z * sign * excess;

        const outwardVel = this.velX * query.sample.right.x * sign + this.velZ * query.sample.right.z * sign;
        if (outwardVel > 0) {
          this.velX -= query.sample.right.x * sign * outwardVel * 1.15;
          this.velZ -= query.sample.right.z * sign * outwardVel * 1.15;
          this.velX *= 0.96;
          this.velZ *= 0.96;
        }
      }
    } else if (Math.abs(query.lateralOffset) <= maxHalfW + 1.8) {
      this.position.y = query.heightAtCar;
    } else if (getTerrainY) {
      isOffRoad = true;
      const gCenter = getTerrainY(this.position.x, this.position.z);

      // Water detection: Ocean (y < -1.1) or Lago di Sera alpine lake basin (x < -30, z in [-920..120], y < lakeY)
      const lakeY = road.samples[0].point.y - 12.2;
      const inLakeBasin =
        this.position.x < -30 && this.position.z < 120 && this.position.z > -920 && gCenter < lakeY;
      if (gCenter < -1.1 || inLakeBasin) {
        splashed = true;
        this.resetToRoad(road, Math.max(6, query.index));
      } else {
        // 4-corner terrain normal sampling for REAL hill pitch, roll & gravity!
        const gF = getTerrainY(this.position.x + newFwdX * 1.8, this.position.z + newFwdZ * 1.8);
        const gB = getTerrainY(this.position.x - newFwdX * 1.8, this.position.z - newFwdZ * 1.8);
        const gR = getTerrainY(this.position.x + newRightX * 0.95, this.position.z + newRightZ * 0.95);
        const gL = getTerrainY(this.position.x - newRightX * 0.95, this.position.z - newRightZ * 0.95);

        const slopeFwd = (gF - gB) / 3.6;
        const slopeSide = (gR - gL) / 1.9;
        offRoadPitch = Math.atan(THREE.MathUtils.clamp(slopeFwd, -0.55, 0.55));
        offRoadRoll = Math.atan(THREE.MathUtils.clamp(-slopeSide, -0.45, 0.45));

        // Real gravity on hills (uphill slows down naturally, downhill accelerates!)
        const gravityPull = Math.sin(offRoadPitch) * 14.5 * clampedDt;
        this.velX -= newFwdX * gravityPull;
        this.velZ -= newFwdZ * gravityPull;

        // Higher dirt/grass rolling resistance & looser lateral grip
        this.velX *= Math.exp(-0.55 * clampedDt);
        this.velZ *= Math.exp(-0.55 * clampedDt);

        // Smooth terrain height following with HARD floor so car NEVER sinks inside a hill!
        const bump = Math.sin(this.position.x * 1.7 + this.position.z * 1.3) * 0.045 * Math.min(1, speedMs / 10);
        const targetY = gCenter + 0.08 + bump;
        this.position.y = Math.max(gCenter + 0.06, this.position.y + (targetY - this.position.y) * Math.min(1, 18 * clampedDt));
      }
    }

    // Visual wheel spin & steering angle
    this.wheelSpin -= (forwardSpeed / 0.35) * clampedDt;
    for (const w of this.spinWheels) {
      w.obj.rotation.x = w.baseRx + this.wheelSpin;
    }
    const visualSteer = input.steer * 0.42 * highSpeedDamp;
    for (const pivot of this.frontSteerPivots) {
      pivot.rotation.y = visualSteer;
    }

    // Taillights brighten dramatically on brake/handbrake
    this.tailLightMat.emissiveIntensity = input.brake > 0.1 || input.handbrake ? 5.2 : 1.6;

    // Suspension pitch & body roll (uses REAL 4-corner terrain slope when off-road!)
    const basePitch = isOffRoad
      ? offRoadPitch
      : Math.asin(THREE.MathUtils.clamp(query.sample.tangent.y, -0.45, 0.45));
    const targetPitch = basePitch + (input.brake * 0.035 - input.throttle * 0.025);
    const targetRoll = (isOffRoad ? offRoadRoll : 0) - input.steer * 0.055 * lowSpeedRamp;
    this.currentPitch += (targetPitch - this.currentPitch) * Math.min(1, 10 * clampedDt);
    this.currentRoll += (targetRoll - this.currentRoll) * Math.min(1, 10 * clampedDt);

    this.syncTransform();

    // 6-speed automatic gearbox & RPM
    const absKmh = Math.abs(forwardSpeed) * 3.6;
    let gearLabel = 'N';
    let targetRpm = 900;

    if (forwardSpeed < -0.5) {
      gearLabel = 'R';
      targetRpm = 1400 + (absKmh / 45) * 5200;
    } else if (absKmh < 1.5 && input.throttle < 0.05) {
      gearLabel = 'N';
      targetRpm = 900;
    } else {
      const prevGear = this.currentGear;
      while (this.currentGear < 6 && absKmh > GEAR_MAX_SPEEDS[this.currentGear] * 0.94) {
        this.currentGear++;
      }
      while (this.currentGear > 1 && absKmh < GEAR_MAX_SPEEDS[this.currentGear - 1] * 0.72) {
        this.currentGear--;
      }
      // Authentic STRADA-style upshift punch: brief RPM drop & pitch kick when shifting up
      if (this.currentGear > prevGear) {
        this.smoothRpm *= 0.72;
        this.currentPitch -= 0.022;
      }
      gearLabel = String(this.currentGear);
      const gearMin = this.currentGear === 1 ? 0 : GEAR_MAX_SPEEDS[this.currentGear - 1] * 0.68;
      const gearMax = GEAR_MAX_SPEEDS[this.currentGear];
      const frac = THREE.MathUtils.clamp((absKmh - gearMin) / (gearMax - gearMin), 0, 1);
      targetRpm = 1800 + frac * 5900 + input.throttle * 350;
    }

    this.smoothRpm += (targetRpm - this.smoothRpm) * Math.min(1, 12 * clampedDt);

    const slipIntensity = THREE.MathUtils.clamp(
      (Math.abs(lateralSpeed) - 2.5) / 12 + (input.handbrake && absKmh > 15 ? 0.55 : 0),
      0,
      1
    );

    return {
      speedKmh: Math.round(absKmh),
      speedKmhFloat: absKmh,
      rpm: Math.round(this.smoothRpm),
      gear: gearLabel,
      slipIntensity,
      roadProgressMeters: query.sample.s,
      roadSample: query.sample,
      splashed,
    };
  }

  public setHeadlightPower(power: number): void {
    const intensity = Math.max(0, power) * 95;
    for (const hl of this.headlights) {
      hl.intensity = intensity;
    }
  }

  public applyCollisionBump(pushX: number, pushZ: number): void {
    this.position.x += pushX * 0.65;
    this.position.z += pushZ * 0.65;
    this.velX = this.velX * 0.45 + pushX * 8.5;
    this.velZ = this.velZ * 0.45 + pushZ * 8.5;
  }

  private syncTransform(): void {
    this.group.position.copy(this.position);
    this.group.rotation.set(0, this.heading, 0);
    this.bodyGroup.rotation.set(this.currentPitch, 0, this.currentRoll);
  }
}
