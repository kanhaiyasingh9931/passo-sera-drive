import * as THREE from 'three';

interface Puff {
  sprite: THREE.Sprite;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  startScale: number;
  endScale: number;
}

/**
 * Lightweight GPU-friendly VFX system:
 * - White billowing tire smoke during drifts
 * - Warm brown gravel/dirt dust off-road
 * - Cool mist spray on water splash
 */
export class VfxSystem {
  private readonly scene: THREE.Scene;
  private readonly puffs: Puff[] = [];
  private readonly smokeTex: THREE.CanvasTexture;
  private spawnAccum = 0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // Soft radial puff sprite texture (zero external image downloads!)
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 6, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.85)');
    grad.addColorStop(0.42, 'rgba(240, 240, 236, 0.45)');
    grad.addColorStop(0.78, 'rgba(220, 220, 215, 0.12)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    this.smokeTex = new THREE.CanvasTexture(canvas);
  }

  private emitPuff(
    pos: THREE.Vector3,
    colorHex: number,
    vel: THREE.Vector3,
    startScale: number,
    endScale: number,
    maxLife: number,
    opacity = 0.55
  ): void {
    // Hard cap keeps 60 FPS even during huge drifts
    if (this.puffs.length >= 90) return;
    const mat = new THREE.SpriteMaterial({
      map: this.smokeTex,
      color: colorHex,
      transparent: true,
      opacity,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.copy(pos);
    sprite.scale.setScalar(startScale);
    this.scene.add(sprite);
    this.puffs.push({ sprite, vel, life: 0, maxLife, startScale, endScale });
  }

  public emitWaterSplash(pos: THREE.Vector3): void {
    for (let i = 0; i < 16; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 2.5 + Math.random() * 6.5;
      this.emitPuff(
        new THREE.Vector3(pos.x + (Math.random() - 0.5) * 1.4, pos.y + 0.3, pos.z + (Math.random() - 0.5) * 1.4),
        0xdbeafe,
        new THREE.Vector3(Math.cos(ang) * spd, 3.2 + Math.random() * 4.5, Math.sin(ang) * spd),
        0.9,
        3.6,
        0.65 + Math.random() * 0.35,
        0.68
      );
    }
  }

  public update(
    dt: number,
    carPos: THREE.Vector3,
    carHeading: number,
    speedKmh: number,
    slipIntensity: number,
    isOffRoad: boolean
  ): void {
    const clampedDt = Math.min(dt, 0.05);

    // Emit billowing tire smoke (drift) or dirt dust (off-road) behind rear wheels
    const wantSmoke = slipIntensity > 0.28 && speedKmh > 25;
    const wantDust = isOffRoad && speedKmh > 14;
    if (wantSmoke || wantDust) {
      this.spawnAccum += clampedDt;
      const interval = wantSmoke ? 0.032 : 0.055;
      if (this.spawnAccum >= interval) {
        this.spawnAccum = 0;
        const fwdX = -Math.sin(carHeading);
        const fwdZ = -Math.cos(carHeading);
        const rightX = Math.cos(carHeading);
        const rightZ = -Math.sin(carHeading);
        const rearX = carPos.x - fwdX * 1.45;
        const rearZ = carPos.z - fwdZ * 1.45;

        for (const side of [-0.78, 0.78]) {
          const p = new THREE.Vector3(
            rearX + rightX * side + (Math.random() - 0.5) * 0.2,
            carPos.y + 0.24,
            rearZ + rightZ * side + (Math.random() - 0.5) * 0.2
          );
          const color = wantSmoke ? 0xf1f5f9 : 0x7c6850;
          const vel = new THREE.Vector3(
            (Math.random() - 0.5) * 1.4 - fwdX * 1.5,
            0.8 + Math.random() * 1.4,
            (Math.random() - 0.5) * 1.4 - fwdZ * 1.5
          );
          this.emitPuff(p, color, vel, 0.65, wantSmoke ? 3.2 : 2.6, wantSmoke ? 0.95 : 0.75, wantSmoke ? 0.52 : 0.42);
        }
      }
    }

    // Animate existing puffs
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const puff = this.puffs[i];
      puff.life += clampedDt;
      if (puff.life >= puff.maxLife) {
        this.scene.remove(puff.sprite);
        (puff.sprite.material as THREE.SpriteMaterial).dispose();
        this.puffs.splice(i, 1);
        continue;
      }
      const t = puff.life / puff.maxLife;
      puff.sprite.position.addScaledVector(puff.vel, clampedDt);
      puff.vel.multiplyScalar(Math.exp(-2.2 * clampedDt));
      const sc = THREE.MathUtils.lerp(puff.startScale, puff.endScale, t);
      puff.sprite.scale.setScalar(sc);
      (puff.sprite.material as THREE.SpriteMaterial).opacity = (1 - t) * 0.48;
    }
  }
}
