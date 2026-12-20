import Peer, { DataConnection } from 'peerjs';
import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface CoopState {
  x: number;
  y: number;
  z: number;
  heading: number;
  speedKmh: number;
  braking: boolean;
}

export type CoopStatusCallback = (status: string, connected: boolean, roomCode: string | null) => void;

const PEER_PREFIX = 'passosera-coop-';

function randomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 5; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

/**
 * Zero-server WebRTC P2P Room-Code Co-Op powered by PeerJS.
 * Host clicks Create Room -> shares 5-char code -> friend joins -> direct P2P car sync!
 */
export class CoopManager {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private readonly remoteCar: THREE.Group;
  private readonly remoteTailMat: THREE.MeshStandardMaterial;
  private readonly targetState: CoopState = { x: 0, y: 0, z: 0, heading: 0, speedKmh: 0, braking: false };
  private hasRemoteState = false;
  private sendAccum = 0;
  private readonly onStatus: CoopStatusCallback;
  public roomCode: string | null = null;

  constructor(scene: THREE.Scene, onStatus: CoopStatusCallback) {
    this.onStatus = onStatus;

    // Load REAL 3D supercar GLB (/models/ferrari.glb) in glossy Rosso Crimson for the Co-Op friend!
    this.remoteCar = new THREE.Group();
    this.remoteCar.visible = false;
    this.remoteTailMat = new THREE.MeshStandardMaterial({
      color: 0xff2222,
      emissive: 0xff1111,
      emissiveIntensity: 1.6,
    });

    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);
    loader.load('./models/ferrari.glb', (gltf) => {
      const model = gltf.scene;
      model.updateMatrixWorld(true);
      const bbox = new THREE.Box3().setFromObject(model);
      if (isFinite(bbox.min.y)) model.position.y -= bbox.min.y;
      const crimson = new THREE.Color(0xc81e1e);
      model.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (!m.isMesh) return;
        if (/body|paint|car_paint|main/i.test(m.name) || /body|paint/i.test((m.material as THREE.Material)?.name || '')) {
          const mat = (m.material as THREE.MeshStandardMaterial).clone();
          mat.color.copy(crimson);
          mat.metalness = 0.72;
          mat.roughness = 0.18;
          m.material = mat;
        }
        m.castShadow = false;
        m.receiveShadow = true;
      });
      this.remoteCar.add(model);
      draco.dispose();
    });

    // Floating emerald beacon pill above remote friend car so you can spot them across the valley
    const labelCanvas = document.createElement('canvas');
    labelCanvas.width = 256;
    labelCanvas.height = 64;
    const lctx = labelCanvas.getContext('2d')!;
    lctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    lctx.beginPath();
    lctx.roundRect(12, 10, 232, 44, 22);
    lctx.fill();
    lctx.strokeStyle = '#34d399';
    lctx.lineWidth = 3;
    lctx.stroke();
    lctx.fillStyle = '#ecfdf5';
    lctx.font = '700 24px Inter, sans-serif';
    lctx.textAlign = 'center';
    lctx.textBaseline = 'middle';
    lctx.fillText('CO-OP FRIEND', 128, 33);
    const labelTex = new THREE.CanvasTexture(labelCanvas);
    const labelSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: labelTex, transparent: true, depthTest: false })
    );
    labelSprite.scale.set(2.8, 0.7, 1);
    labelSprite.position.set(0, 2.1, 0);
    this.remoteCar.add(labelSprite);

    scene.add(this.remoteCar);
  }

  public createRoom(): void {
    this.disconnect();
    const code = randomCode();
    this.roomCode = code;
    this.onStatus(`Creating room ${code}...`, false, code);

    try {
      const peer = new Peer(PEER_PREFIX + code);
      this.peer = peer;

      peer.on('open', () => {
        this.onStatus(`Room ready — share code: ${code}`, false, code);
      });

      peer.on('connection', (conn) => {
        this.bindConnection(conn, code);
      });

      peer.on('error', (err) => {
        this.onStatus(`Co-op error: ${err.type || 'network'}`, false, this.roomCode);
      });
    } catch {
      this.onStatus('Unable to start P2P session', false, null);
    }
  }

  public joinRoom(rawCode: string): void {
    const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4) {
      this.onStatus('Enter a valid 5-char room code', false, null);
      return;
    }
    this.disconnect();
    this.roomCode = code;
    this.onStatus(`Joining ${code}...`, false, code);

    try {
      const peer = new Peer();
      this.peer = peer;

      peer.on('open', () => {
        const conn = peer.connect(PEER_PREFIX + code, { reliable: false });
        this.bindConnection(conn, code);
      });

      peer.on('error', (err) => {
        this.onStatus(`Join failed: ${err.type || 'not found'}`, false, null);
      });
    } catch {
      this.onStatus('Unable to join room', false, null);
    }
  }

  private bindConnection(conn: DataConnection, code: string): void {
    this.conn = conn;
    conn.on('open', () => {
      this.onStatus(`Connected! Room ${code}`, true, code);
    });
    conn.on('data', (data) => {
      const s = data as Partial<CoopState>;
      if (typeof s.x === 'number' && typeof s.z === 'number') {
        this.targetState.x = s.x;
        this.targetState.y = typeof s.y === 'number' ? s.y : 0;
        this.targetState.z = s.z;
        this.targetState.heading = typeof s.heading === 'number' ? s.heading : 0;
        this.targetState.speedKmh = typeof s.speedKmh === 'number' ? s.speedKmh : 0;
        this.targetState.braking = Boolean(s.braking);
        if (!this.hasRemoteState) {
          this.hasRemoteState = true;
          this.remoteCar.visible = true;
          this.remoteCar.position.set(this.targetState.x, this.targetState.y, this.targetState.z);
          this.remoteCar.rotation.y = this.targetState.heading;
        }
      }
    });
    conn.on('close', () => {
      this.remoteCar.visible = false;
      this.hasRemoteState = false;
      this.onStatus('Friend disconnected', false, code);
    });
  }

  public update(dt: number, localState: CoopState): void {
    const clampedDt = Math.min(dt, 0.05);

    // Send local state at ~20 Hz over unreliable WebRTC DataChannel
    if (this.conn && this.conn.open) {
      this.sendAccum += clampedDt;
      if (this.sendAccum >= 0.05) {
        this.sendAccum = 0;
        this.conn.send(localState);
      }
    }

    // Smoothly interpolate remote friend car
    if (this.hasRemoteState) {
      const lerpAmt = 1 - Math.exp(-12 * clampedDt);
      this.remoteCar.position.x = THREE.MathUtils.lerp(this.remoteCar.position.x, this.targetState.x, lerpAmt);
      this.remoteCar.position.y = THREE.MathUtils.lerp(this.remoteCar.position.y, this.targetState.y, lerpAmt);
      this.remoteCar.position.z = THREE.MathUtils.lerp(this.remoteCar.position.z, this.targetState.z, lerpAmt);

      let diff = this.targetState.heading - this.remoteCar.rotation.y;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.remoteCar.rotation.y += diff * lerpAmt;
      this.remoteTailMat.emissiveIntensity = this.targetState.braking ? 5.0 : 1.6;
    }
  }

  public disconnect(): void {
    if (this.conn) {
      try {
        this.conn.close();
      } catch {
        // ignore
      }
      this.conn = null;
    }
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
    this.remoteCar.visible = false;
    this.hasRemoteState = false;
    this.roomCode = null;
  }
}
