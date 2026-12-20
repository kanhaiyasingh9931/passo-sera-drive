import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { EngineAudio } from './audio';
import { Car } from './car';
import { Controls } from './controls';
import { CoopManager } from './coop';
import { Road } from './road';
import { TrafficSystem } from './traffic';
import { VfxSystem } from './vfx';
import { World } from './world';

type CameraMode = 'chase' | 'hood';

function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds * 10) % 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

function drawMinimap(
  ctx: CanvasRenderingContext2D,
  road: Road,
  carPos: THREE.Vector3,
  carHeading: number,
  finishS: number
): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const radius = w * 0.5;
  const scale = 0.48; // pixels per meter (covers ~325m radius)

  ctx.clearRect(0, 0, w, h);

  // Subtle radar rings
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1.5;
  for (const r of [radius * 0.38, radius * 0.72]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Rotate world around car so car's forward (-Z at heading 0) points UP
  const cosH = Math.cos(-carHeading);
  const sinH = Math.sin(-carHeading);
  const toMap = (wx: number, wz: number): [number, number] => {
    const dx = wx - carPos.x;
    const dz = wz - carPos.z;
    const rx = dx * cosH - dz * sinH;
    const rz = dx * sinH + dz * cosH;
    return [cx + rx * scale, cy + rz * scale];
  };

  // Road spline path (sampled every 4 points for smooth, fast rendering)
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const drawRoadPass = (strokeStyle: string, lineWidth: number): void => {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    for (let i = 0; i < road.samples.length; i += 4) {
      const p = road.samples[i].point;
      const [mx, my] = toMap(p.x, p.z);
      if (i === 0) ctx.moveTo(mx, my);
      else ctx.lineTo(mx, my);
    }
    const last = road.samples[road.samples.length - 1].point;
    const [lx, ly] = toMap(last.x, last.z);
    ctx.lineTo(lx, ly);
    ctx.stroke();
  };

  drawRoadPass('rgba(0, 0, 0, 0.55)', 14);
  drawRoadPass('rgba(226, 232, 240, 0.85)', 8);

  // Finish marker if near
  const finishSample = road.samples.find((s) => s.s >= finishS);
  if (finishSample) {
    const [fx, fy] = toMap(finishSample.point.x, finishSample.point.z);
    if (Math.hypot(fx - cx, fy - cy) < radius - 10) {
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(fx, fy, 7, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Live car arrow at center pointing UP
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = '#ff5a36';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(0, -14);
  ctx.lineTo(10, 11);
  ctx.lineTo(0, 5);
  ctx.lineTo(-10, 11);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawTachometer(ctx: CanvasRenderingContext2D, rpm: number): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const r = w * 0.41;

  ctx.clearRect(0, 0, w, h);

  const startAngle = Math.PI * 0.75; // 135 deg
  const sweepAngle = Math.PI * 1.5; // 270 deg
  const maxRpm = 8000;
  const redlineRpm = 6800;

  // Background track
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.lineWidth = 18;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, r, startAngle, startAngle + sweepAngle);
  ctx.stroke();

  // Redline zone arc
  const redStart = startAngle + (redlineRpm / maxRpm) * sweepAngle;
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.35)';
  ctx.lineWidth = 18;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.arc(cx, cy, r, redStart, startAngle + sweepAngle);
  ctx.stroke();

  // Active RPM arc
  const rpmFrac = THREE.MathUtils.clamp(rpm / maxRpm, 0, 1);
  const activeEnd = startAngle + rpmFrac * sweepAngle;
  const grad = ctx.createLinearGradient(0, h, w, 0);
  grad.addColorStop(0, '#3bd671');
  grad.addColorStop(0.65, '#f5c542');
  grad.addColorStop(1, '#ff3b30');

  ctx.strokeStyle = grad;
  ctx.lineWidth = 18;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, r, startAngle, activeEnd);
  ctx.stroke();

  // Tick marks & numbers (0..8)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 18px Inter, sans-serif';

  for (let i = 0; i <= 8; i++) {
    const frac = i / 8;
    const ang = startAngle + frac * sweepAngle;
    const isRed = i * 1000 >= redlineRpm;

    const x1 = cx + Math.cos(ang) * (r - 14);
    const y1 = cy + Math.sin(ang) * (r - 14);
    const x2 = cx + Math.cos(ang) * (r - 28);
    const y2 = cy + Math.sin(ang) * (r - 28);

    ctx.strokeStyle = isRed ? '#ff4d4d' : 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    const tx = cx + Math.cos(ang) * (r - 45);
    const ty = cy + Math.sin(ang) * (r - 45);
    ctx.fillStyle = isRed ? '#ff6b6b' : 'rgba(226, 232, 240, 0.85)';
    ctx.fillText(String(i), tx, ty);
  }

  // Animated needle tip
  const nx1 = cx + Math.cos(activeEnd) * (r - 22);
  const ny1 = cy + Math.sin(activeEnd) * (r - 22);
  const nx2 = cx + Math.cos(activeEnd) * (r + 12);
  const ny2 = cy + Math.sin(activeEnd) * (r + 12);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(nx1, ny1);
  ctx.lineTo(nx2, ny2);
  ctx.stroke();
}

function main(): void {
  const container = document.getElementById('app');
  if (!container) return;

  // Adaptive pixel ratio for crisp desktop + smooth Android phone performance
  const isMobile = window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 820;
  const renderer = new THREE.WebGLRenderer({ antialias: !isMobile, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isMobile ? 1.25 : 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(49, window.innerWidth / window.innerHeight, 0.2, 4500);

  // Core game systems
  const road = new Road();
  scene.add(road.shoulderMesh);
  scene.add(road.mesh);

  const world = new World(scene, road, renderer);
  const traffic = new TrafficSystem(scene, road);
  const vfx = new VfxSystem(scene);

  // STRADA-style cinematic post-processing pipeline:
  // 1. RenderPass -> 2. Screen-space radial God Rays -> 3. Subtle Bloom -> 4. Warm Film Grade & Vignette -> 5. OutputPass
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));

  const godRayPass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uSunScreen: { value: new THREE.Vector2(0.5, 0.65) },
      uSunStrength: { value: 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D tDiffuse;
      uniform vec2 uSunScreen;
      uniform float uSunStrength;
      varying vec2 vUv;

      float rayHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      void main() {
        vec4 base = texture2D(tDiffuse, vUv);
        if (uSunStrength < 0.01) {
          gl_FragColor = base;
          return;
        }
        // Protect foreground car & lower road from radial ray streaks
        float skyBandMask = smoothstep(0.24, 0.56, vUv.y);
        if (skyBandMask < 0.01) {
          gl_FragColor = base;
          return;
        }
        // 24-tap dithered radial crepuscular sun-shaft march (zero visible banding!)
        vec2 delta = (vUv - uSunScreen) * (0.48 / 24.0);
        vec2 uv = vUv - delta * rayHash(vUv * 800.0);
        float illumDecay = 1.0;
        vec3 rays = vec3(0.0);
        for (int i = 0; i < 24; i++) {
          uv -= delta;
          vec3 s = texture2D(tDiffuse, clamp(uv, 0.0, 1.0)).rgb;
          float lum = dot(s, vec3(0.299, 0.587, 0.114));
          float mask = smoothstep(0.50, 0.94, lum);
          rays += vec3(1.0, 0.80, 0.44) * mask * illumDecay * 0.042;
          illumDecay *= 0.945;
        }
        gl_FragColor = vec4(base.rgb + rays * uSunStrength * skyBandMask, base.a);
      }
    `,
  });
  composer.addPass(godRayPass);

  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.16, // subtle tight bloom (taillights, tunnel lights, tiny sun core — NO whiteout!)
    0.45,
    1.12
  );
  composer.addPass(bloomPass);

  const filmGradePass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D tDiffuse;
      varying vec2 vUv;
      void main() {
        vec4 tex = texture2D(tDiffuse, vUv);
        vec3 col = tex.rgb;
        // Rich STRADA golden-olive film tone with controlled highlights
        col *= vec3(1.03, 1.01, 0.93);
        col = col / (1.0 + col * 0.18);
        col = pow(max(col, 0.0), vec3(1.06));
        // Soft natural edge vignette
        vec2 c = vUv - 0.5;
        float vig = 1.0 - dot(c, c) * 0.46;
        col *= clamp(vig, 0.58, 1.0);
        gl_FragColor = vec4(col, tex.a);
      }
    `,
  });
  composer.addPass(filmGradePass);
  composer.addPass(new OutputPass());

  const tmpSunWorld = new THREE.Vector3();
  const tmpCamDir = new THREE.Vector3();

  const car = new Car();
  car.resetToRoad(road, 6);
  scene.add(car.group);

  const audio = new EngineAudio();

  let cameraMode: CameraMode = 'chase';
  let stageStarted = false;
  let stageTime = 0;

  // HUD elements
  const speedEl = document.getElementById('speed-value')!;
  const gearEl = document.getElementById('gear-badge')!;
  const progressTextEl = document.getElementById('progress-text')!;
  const progressFillEl = document.getElementById('progress-fill')!;
  const timerValueEl = document.getElementById('timer-value')!;
  const btnTime = document.getElementById('btn-time')!;
  const btnCamera = document.getElementById('btn-camera')!;
  const btnRoam = document.getElementById('btn-roam')!;
  const btnCoop = document.getElementById('btn-coop')!;
  const btnAudio = document.getElementById('btn-audio')!;
  const btnReset = document.getElementById('btn-reset')!;
  const btnReplay = document.getElementById('btn-replay')!;
  const finishOverlay = document.getElementById('finish-overlay')!;
  const regionBannerEl = document.getElementById('region-banner')!;
  const scorePillEl = document.getElementById('score-pill')!;
  const comboToastEl = document.getElementById('combo-toast')!;
  const coopPanelEl = document.getElementById('coop-panel')!;
  const btnCoopCreate = document.getElementById('btn-coop-create')!;
  const btnCoopCopy = document.getElementById('btn-coop-copy')!;
  const btnCoopJoin = document.getElementById('btn-coop-join')!;
  const coopInputEl = document.getElementById('coop-input') as HTMLInputElement;
  const coopStatusEl = document.getElementById('coop-status')!;
  const coopDotEl = document.getElementById('coop-dot')!;

  let freeRoam = true;
  btnRoam.textContent = 'ROAM: ON';
  btnRoam.classList.add('active');
  let score = 0;
  let activeDriftPts = 0;
  let comboTimer = 0;
  let regionHideTimer = 0;
  let currentRegion = '';
  let cameraShake = 0;
  let endlessLeg = 1;
  let totalDistanceMeters = 0;
  let prevProgressMeters = 0;

  const showToast = (text: string, kind: 'near' | 'drift' | 'hit'): void => {
    comboToastEl.textContent = text;
    comboToastEl.className = `visible ${kind}`;
    comboTimer = 1.45;
  };

  const toggleFreeRoam = (): void => {
    freeRoam = !freeRoam;
    btnRoam.textContent = freeRoam ? 'ROAM: ON' : 'ROAM: OFF';
    btnRoam.classList.toggle('active', freeRoam);
    showToast(freeRoam ? 'OPEN-WORLD ROAM ON' : 'GUARDRAILS ON', 'near');
  };

  // Zero-server WebRTC P2P Room-Code Co-Op
  const coop = new CoopManager(scene, (status, connected, roomCode) => {
    coopStatusEl.textContent = status;
    coopStatusEl.classList.toggle('connected', connected);
    coopDotEl.style.color = connected ? '#34d399' : '#94a3b8';
    btnCoop.classList.toggle('active', connected);
    btnCoopCopy.style.display = roomCode ? 'inline-block' : 'none';
  });

  btnCoop.addEventListener('click', () => {
    coopPanelEl.classList.toggle('open');
  });
  btnCoopCreate.addEventListener('click', () => {
    audio.unlock();
    coop.createRoom();
  });
  btnCoopJoin.addEventListener('click', () => {
    audio.unlock();
    coop.joinRoom(coopInputEl.value);
  });
  btnCoopCopy.addEventListener('click', () => {
    if (coop.roomCode) {
      navigator.clipboard?.writeText(coop.roomCode).catch(() => {});
      btnCoopCopy.textContent = 'COPIED!';
      setTimeout(() => {
        btnCoopCopy.textContent = 'COPY';
      }, 1200);
    }
  });
  btnRoam.addEventListener('click', () => {
    audio.unlock();
    toggleFreeRoam();
  });
  const cycleTime = (): void => {
    const label = world.cycleTimeOfDay();
    btnTime.textContent = `TIME: ${label}`;
    showToast(`LIGHTING: ${label}`, 'near');
  };
  btnTime.addEventListener('click', () => {
    audio.unlock();
    cycleTime();
  });

  window.addEventListener('keydown', (e) => {
    if (document.activeElement === coopInputEl) return;
    if (e.code === 'KeyG' && !e.repeat) {
      toggleFreeRoam();
    } else if (e.code === 'KeyT' && !e.repeat) {
      cycleTime();
    }
  });

  const getRegionName = (s: number): string => {
    if (s < 890) return 'BIRCH CATHEDRAL FOREST';
    if (s < 1000) return 'MONTE SERA TUNNEL';
    if (s < 2090) return 'LAGO DI SERA OVERLOOK';
    if (s < 2210) return 'TUNNEL DEL LAGO';
    if (s < 2510) return 'ALPINE CABLE BRIDGE';
    return 'RIVIERA COASTAL FINISH';
  };

  const minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
  const minimapCtx = minimapCanvas.getContext('2d')!;
  const tachoCanvas = document.getElementById('tacho-canvas') as HTMLCanvasElement;
  const tachoCtx = tachoCanvas.getContext('2d')!;

  // Locked-in racing chase camera state
  const camLookAt = new THREE.Vector3();
  const desiredLookAt = new THREE.Vector3();
  let camHeading = car.heading;
  let accelLag = 0;
  let smoothAccel = 0;
  let prevSpeedKmh = 0;

  const initChaseCamera = (): void => {
    camHeading = car.heading;
    accelLag = 0;
    smoothAccel = 0;
    prevSpeedKmh = 0;
    const fwdX = -Math.sin(camHeading);
    const fwdZ = -Math.cos(camHeading);
    camera.position.set(car.position.x - fwdX * 4.05, car.position.y + 1.52, car.position.z - fwdZ * 4.05);
    camLookAt.set(car.position.x + fwdX * 12.0, car.position.y + 1.15, car.position.z + fwdZ * 12.0);
    camera.lookAt(camLookAt);
  };
  initChaseCamera();

  const toggleCamera = (): void => {
    cameraMode = cameraMode === 'chase' ? 'hood' : 'chase';
    btnCamera.textContent = cameraMode === 'chase' ? 'CAM: CHASE' : 'CAM: HOOD';
  };

  const resetStage = (): void => {
    car.resetToRoad(road, 6);
    stageStarted = false;
    stageTime = 0;
    score = 0;
    activeDriftPts = 0;
    endlessLeg = 1;
    totalDistanceMeters = 0;
    prevProgressMeters = 0;
    scorePillEl.textContent = 'SCORE 0';
    timerValueEl.textContent = '00:00.0';
    finishOverlay.classList.remove('visible');
    initChaseCamera();
  };

  const controls = new Controls({
    onCameraToggle: toggleCamera,
    onReset: resetStage,
    onFirstInput: () => audio.unlock(),
  });

  btnCamera.addEventListener('click', () => {
    audio.unlock();
    toggleCamera();
  });

  btnAudio.addEventListener('click', () => {
    audio.unlock();
    const nextMute = !audio.isMuted();
    audio.setMuted(nextMute);
    btnAudio.textContent = nextMute ? 'SOUND: OFF' : 'SOUND: ON';
  });

  btnReset.addEventListener('click', () => {
    audio.unlock();
    resetStage();
  });

  btnReplay.addEventListener('click', () => {
    audio.unlock();
    resetStage();
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
    bloomPass.resolution.set(window.innerWidth, window.innerHeight);
  });

  const clock = new THREE.Clock();
  const loadingOverlay = document.getElementById('loading-overlay');
  let assetsReady = false;

  Promise.race([
    Promise.all([car.ready, world.treesReady]),
    new Promise<void>((resolve) => setTimeout(resolve, 25000)),
  ]).then(() => {
    assetsReady = true;
    loadingOverlay?.classList.add('hidden');
  });

  const animate = (): void => {
    requestAnimationFrame(animate);

    const dt = Math.min(clock.getDelta(), 0.05);
    const elapsed = clock.elapsedTime;

    const rawInput = controls.update(dt);
    const input = assetsReady
      ? rawInput
      : { throttle: 0, brake: 0, steer: 0, handbrake: false };
    const telemetry = car.update(
      dt,
      input,
      road,
      freeRoam,
      (x, z) => world.computeTerrainHeight(x, z).y
    );

    if (telemetry.splashed) {
      cameraShake = 0.4;
      audio.playSplash();
      vfx.emitWaterSplash(car.position);
      showToast('SPLASH! BACK ON ROAD', 'hit');
    }

    // Tire smoke (drift) & dirt dust (off-road) VFX
    const isOffRoadNow =
      freeRoam && Math.abs(road.getClosestRoadPoint(car.position.x, car.position.z).dist) > road.roadWidth * 0.5 + 1.8;
    vfx.update(dt, car.position, car.heading, telemetry.speedKmhFloat, telemetry.slipIntensity, isOffRoadNow);

    // Scenic region transition banner
    const reg = getRegionName(telemetry.roadProgressMeters);
    if (reg !== currentRegion) {
      currentRegion = reg;
      regionBannerEl.textContent = reg;
      regionBannerEl.classList.add('visible');
      regionHideTimer = 2.8;
    }
    if (regionHideTimer > 0) {
      regionHideTimer -= dt;
      if (regionHideTimer <= 0) regionBannerEl.classList.remove('visible');
    }

    // Solid tree trunk & boulder collision check (keeps car from passing through forest props!)
    const propHit = world.resolvePropCollision(car.position);
    if (propHit.hit) {
      car.applyCollisionBump(propHit.pushX, propHit.pushZ);
      traffic.spawnImpactSparks(car.position);
      audio.playImpact(0.85);
      cameraShake = Math.max(cameraShake, 0.35);
      showToast('IMPACT!', 'hit');
    }

    // Traffic collision bump + fiery spark burst + micro camera shake + near-miss combo!
    const tEvent = traffic.checkPlayerInteraction(car.position, telemetry.speedKmhFloat);
    if (tEvent.hit) {
      car.applyCollisionBump(tEvent.pushX, tEvent.pushZ);
      audio.playImpact(1.0);
      cameraShake = 0.55;
      showToast('IMPACT!', 'hit');
    } else if (tEvent.nearMiss) {
      score += 150;
      audio.playNearMiss();
      showToast('NEAR MISS +150', 'near');
    }

    // Live drift scoring
    if (telemetry.slipIntensity > 0.35 && telemetry.speedKmhFloat > 35) {
      const gained = Math.round(telemetry.slipIntensity * telemetry.speedKmhFloat * dt * 2.2);
      activeDriftPts += gained;
      score += gained;
      showToast(`DRIFT +${activeDriftPts}`, 'drift');
    } else if (activeDriftPts > 0 && telemetry.slipIntensity < 0.15) {
      activeDriftPts = 0;
    }

    if (comboTimer > 0) {
      comboTimer -= dt;
      if (comboTimer <= 0) comboToastEl.classList.remove('visible');
    }
    scorePillEl.textContent = `SCORE ${score}`;

    // Sync local player car with zero-server P2P Co-Op friend
    coop.update(dt, {
      x: car.position.x,
      y: car.position.y,
      z: car.position.z,
      heading: car.heading,
      speedKmh: telemetry.speedKmh,
      braking: input.brake > 0.1 || input.handbrake,
    });

    // ENDLESS EXPLORE LOOP: never stop at 3.6 km! Seamlessly loop into the next leg
    // with a fresh Time-of-Day atmosphere (MORNING -> MIDDAY -> SUNSET -> DUSK)!
    if (!stageStarted && telemetry.speedKmh > 3) {
      stageStarted = true;
    }
    if (stageStarted) {
      stageTime += dt;
      const stepDist = telemetry.roadProgressMeters - prevProgressMeters;
      if (stepDist > 0 && stepDist < 80) {
        totalDistanceMeters += stepDist;
      }
      prevProgressMeters = telemetry.roadProgressMeters;

      if (telemetry.roadProgressMeters >= world.finishS) {
        endlessLeg += 1;
        prevProgressMeters = 0;
        const nextMood = world.cycleTimeOfDay();
        btnTime.textContent = `TIME: ${nextMood}`;
        car.resetToRoad(road, 6);
        initChaseCamera();
        score += 500;
        showToast(`LEG ${endlessLeg} — ${nextMood} (+500)`, 'near');
      }
    }

    // Audio update
    audio.update(telemetry.rpm, input.throttle, telemetry.slipIntensity);

    // Camera update
    const fwdX = -Math.sin(car.heading);
    const fwdZ = -Math.cos(car.heading);

    if (cameraMode === 'chase') {
      // STRADA cinematic FOV (49° cruising -> 55° at top speed) for heavy grounded scale
      const targetFov = 49 + THREE.MathUtils.clamp(telemetry.speedKmhFloat / 220, 0, 1) * 6.5;
      camera.fov += (targetFov - camera.fov) * Math.min(1, 6 * dt);
      camera.updateProjectionMatrix();

      // Smooth angular damping on camHeading (shortest-angle wrap)
      let headingDiff = car.heading - camHeading;
      while (headingDiff > Math.PI) headingDiff -= Math.PI * 2;
      while (headingDiff < -Math.PI) headingDiff += Math.PI * 2;
      camHeading += headingDiff * (1 - Math.exp(-10.5 * dt));

      // Bounded acceleration lag using exact float speed + low-pass filter (eliminates 196 km/h rounding jitter)
      const rawAccel = (telemetry.speedKmhFloat - prevSpeedKmh) / Math.max(dt, 0.004);
      prevSpeedKmh = telemetry.speedKmhFloat;
      smoothAccel += (rawAccel - smoothAccel) * (1 - Math.exp(-5.0 * dt));
      const accelImpulse = THREE.MathUtils.clamp(smoothAccel / 42, 0, 1);
      const targetLag = accelImpulse * 0.72;
      accelLag += (targetLag - accelLag) * (1 - Math.exp(-6.5 * dt));
      accelLag = THREE.MathUtils.clamp(accelLag, 0, 0.72);

      const camFwdX = -Math.sin(camHeading);
      const camFwdZ = -Math.cos(camHeading);
      const chaseDist = 4.05 + accelLag;

      const camX = car.position.x - camFwdX * chaseDist;
      const camZ = car.position.z - camFwdZ * chaseDist;
      const groundAtCam = world.computeTerrainHeight(camX, camZ).y;
      const camY = Math.max(car.position.y + 1.52, groundAtCam + 1.2);

      camera.position.set(camX, camY, camZ);
      if (cameraShake > 0.005) {
        camera.position.x += (Math.random() - 0.5) * cameraShake * 0.45;
        camera.position.y += (Math.random() - 0.5) * cameraShake * 0.32;
        cameraShake *= Math.exp(-7.5 * dt);
      } else {
        cameraShake = 0;
      }
      camLookAt.set(
        car.position.x + camFwdX * 12.0,
        car.position.y + 1.15,
        car.position.z + camFwdZ * 12.0
      );
      camera.lookAt(camLookAt);
    } else {
      const targetFov = 54 + THREE.MathUtils.clamp(telemetry.speedKmhFloat / 240, 0, 1) * 6;
      camera.fov += (targetFov - camera.fov) * Math.min(1, 8 * dt);
      camera.updateProjectionMatrix();

      // Clean unobstructed front-hood camera (moved forward past the rearview mirror!)
      camera.position.set(
        car.position.x + fwdX * 0.92,
        car.position.y + 1.02,
        car.position.z + fwdZ * 0.92
      );
      desiredLookAt.set(
        car.position.x + fwdX * 26,
        car.position.y + 0.88 + telemetry.roadSample.tangent.y * 16,
        car.position.z + fwdZ * 26
      );
      camera.lookAt(desiredLookAt);
    }

    // Update oncoming & cruising AI traffic cars (passes player progress for seamless off-screen respawn)
    traffic.update(dt, telemetry.roadProgressMeters);

    // Auto-headlights turn on brightly in Sunset, Dusk, or inside either mountain tunnel!
    const tName = world.getTimeName();
    const timeHeadlight = tName === 'DUSK' ? 1.0 : tName === 'SUNSET' ? 0.55 : 0.0;
    car.setHeadlightPower(Math.max(timeHeadlight, world.getTunnelFactor() * 0.95));

    // World & shadow update (passes road progress for smooth tunnel `under` darkening)
    world.update(elapsed, car.position, telemetry.roadProgressMeters, dt);

    // HUD & Pro Canvases update
    speedEl.textContent = String(telemetry.speedKmh);
    gearEl.textContent = telemetry.gear;
    drawTachometer(tachoCtx, telemetry.rpm);
    drawMinimap(minimapCtx, road, car.position, car.heading, world.finishS);

    const totalDriveKm = (totalDistanceMeters / 1000).toFixed(2);
    const progressPct = THREE.MathUtils.clamp((telemetry.roadProgressMeters / world.finishS) * 100, 0, 100);
    progressTextEl.textContent = `LEG ${endlessLeg} • ${totalDriveKm} km`;
    progressFillEl.style.width = `${progressPct.toFixed(1)}%`;
    timerValueEl.textContent = formatTime(stageTime);

    // Update screen-space radial god rays (auto-disabled on low-end mobile screens & inside tunnels!)
    camera.getWorldDirection(tmpCamDir);
    const sunDot = tmpCamDir.dot(world.sunDirection);
    const rayStrength = isMobile
      ? 0
      : THREE.MathUtils.smoothstep(sunDot, 0.15, 0.85) * 0.85 * (1 - world.getTunnelFactor());
    godRayPass.uniforms.uSunStrength.value = rayStrength;
    if (rayStrength > 0.01) {
      tmpSunWorld.copy(camera.position).addScaledVector(world.sunDirection, 800);
      tmpSunWorld.project(camera);
      godRayPass.uniforms.uSunScreen.value.set(
        THREE.MathUtils.clamp(tmpSunWorld.x * 0.5 + 0.5, -0.2, 1.2),
        THREE.MathUtils.clamp(tmpSunWorld.y * 0.5 + 0.5, -0.2, 1.2)
      );
    }

    composer.render();
  };

  animate();
}

main();
