import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ROAD_HALF_WIDTH, Road } from './road';

/**
 * Deterministic pseudo-random helper so world props are consistent every run.
 */
function seededRandom(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

interface PropPlacement {
  pos: THREE.Vector3;
  rot: THREE.Euler;
  scale: THREE.Vector3;
  color?: THREE.Color;
}

export type TimePresetName = 'MORNING' | 'MIDDAY' | 'SUNSET' | 'DUSK';

interface TimePreset {
  name: TimePresetName;
  sunDir: THREE.Vector3;
  sunCol: number;
  sunInt: number;
  hemiSky: number;
  hemiGround: number;
  hemiInt: number;
  fogCol: number;
  fogDensity: number;
  horizonCol: [number, number, number];
  midCol: [number, number, number];
  zenithCol: [number, number, number];
  glowCol: [number, number, number];
}

const TIME_PRESETS: TimePreset[] = [
  {
    name: 'MORNING',
    sunDir: new THREE.Vector3(0.48, 0.28, -0.83).normalize(),
    sunCol: 0xffe0ad,
    sunInt: 2.55,
    hemiSky: 0xf3ebd2,
    hemiGround: 0x263223,
    hemiInt: 0.58,
    fogCol: 0x8e907c,
    fogDensity: 0.00225,
    horizonCol: [0.58, 0.56, 0.45],
    midCol: [0.42, 0.45, 0.43],
    zenithCol: [0.22, 0.28, 0.35],
    glowCol: [0.95, 0.76, 0.40],
  },
  {
    name: 'MIDDAY',
    sunDir: new THREE.Vector3(0.28, 0.78, -0.56).normalize(),
    sunCol: 0xfff8ee,
    sunInt: 2.85,
    hemiSky: 0xdcebf7,
    hemiGround: 0x2c3b28,
    hemiInt: 0.72,
    fogCol: 0xaab8be,
    fogDensity: 0.00145,
    horizonCol: [0.68, 0.73, 0.74],
    midCol: [0.46, 0.58, 0.68],
    zenithCol: [0.20, 0.35, 0.54],
    glowCol: [1.0, 0.94, 0.80],
  },
  {
    name: 'SUNSET',
    sunDir: new THREE.Vector3(0.55, 0.14, -0.82).normalize(),
    sunCol: 0xff8b4d,
    sunInt: 2.45,
    hemiSky: 0xf5b384,
    hemiGround: 0x251f1b,
    hemiInt: 0.48,
    fogCol: 0x9b705a,
    fogDensity: 0.00245,
    horizonCol: [0.76, 0.46, 0.30],
    midCol: [0.48, 0.34, 0.36],
    zenithCol: [0.16, 0.18, 0.29],
    glowCol: [1.0, 0.54, 0.24],
  },
  {
    name: 'DUSK',
    sunDir: new THREE.Vector3(-0.32, 0.24, -0.92).normalize(),
    sunCol: 0x8fb0e8,
    sunInt: 0.95,
    hemiSky: 0x42577a,
    hemiGround: 0x0e1318,
    hemiInt: 0.42,
    fogCol: 0x232d3d,
    fogDensity: 0.0021,
    horizonCol: [0.20, 0.24, 0.33],
    midCol: [0.11, 0.15, 0.24],
    zenithCol: [0.05, 0.07, 0.13],
    glowCol: [0.48, 0.62, 0.95],
  },
];

export class World {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly sunDirection = new THREE.Vector3(0.48, 0.28, -0.83).normalize();
  private readonly waterUniforms: { uTime: { value: number }; uSunDir: { value: THREE.Vector3 } };
  private readonly skyUniforms: {
    uSunDir: { value: THREE.Vector3 };
    uHorizonCol: { value: THREE.Vector3 };
    uMidCol: { value: THREE.Vector3 };
    uZenithCol: { value: THREE.Vector3 };
    uGlowCol: { value: THREE.Vector3 };
  };
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly fog: THREE.FogExp2;
  private tunnelFactor = 0;
  private timeIdx = 0;
  private readonly targetSunCol = new THREE.Color(0xffe0ad);
  private readonly targetHemiSky = new THREE.Color(0xf3ebd2);
  private readonly targetHemiGround = new THREE.Color(0x263223);
  private readonly targetFogCol = new THREE.Color(0x8e907c);
  private readonly targetHorizon = new THREE.Vector3(0.58, 0.56, 0.45);
  private readonly targetMid = new THREE.Vector3(0.42, 0.45, 0.43);
  private readonly targetZenith = new THREE.Vector3(0.22, 0.28, 0.35);
  private readonly targetGlow = new THREE.Vector3(0.95, 0.76, 0.40);
  private readonly road: Road;
  public readonly finishS: number;
  public readonly treesReady: Promise<void>;
  private resolveTreesReady!: () => void;
  public readonly colliders: Array<{ x: number; z: number; r: number }> = [];

  constructor(scene: THREE.Scene, road: Road, renderer: THREE.WebGLRenderer) {
    this.road = road;
    this.treesReady = new Promise<void>((resolve) => {
      this.resolveTreesReady = resolve;
    });

    // Moody muted alpine mist (prevents blinding sky whiteout while preserving depth)
    scene.background = new THREE.Color(0x8c8f7d);
    this.fog = new THREE.FogExp2(0x8e907c, 0.00225);
    scene.fog = this.fog;
    this.skyUniforms = {
      uSunDir: { value: this.sunDirection.clone() },
      uHorizonCol: { value: new THREE.Vector3(0.58, 0.56, 0.45) },
      uMidCol: { value: new THREE.Vector3(0.42, 0.45, 0.43) },
      uZenithCol: { value: new THREE.Vector3(0.22, 0.28, 0.35) },
      uGlowCol: { value: new THREE.Vector3(0.95, 0.76, 0.40) },
    };
    this.createGoldenSkyDome(scene);
    this.createAlpinePeaks(scene);

    // Generate matching golden-hour PMREM environment from our warm sky dome (kills cold electric-blue road reflections!)
    this.buildGoldenEnvironment(scene, renderer);

    // Hemisphere + warm golden-hour Directional sun light
    this.hemiLight = new THREE.HemisphereLight(0xf3ebd2, 0x263223, 0.58);
    scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffe0ad, 2.55);
    this.sunLight.position.copy(this.sunDirection).multiplyScalar(140);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 320;
    const d = 85;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    // Textured & carved terrain
    const terrain = this.createTerrain(road);
    scene.add(terrain);

    // Shimmering Ocean Water + Reflective Alpine Lake (Lago di Sera)
    this.waterUniforms = {
      uTime: { value: 0 },
      uSunDir: { value: this.sunDirection.clone() },
    };
    const water = this.createWater();
    scene.add(water);
    const alpineLake = this.createAlpineLake(road);
    scene.add(alpineLake);

    // W-beam steel guardrails & yellow/black chevron curve signs
    this.createGuardrails(scene, road);
    this.createChevronSigns(scene, road);

    // Start & Finish arches
    this.createBannerArch(scene, road, 4, 0x2563eb);
    const finishIdx = road.samples.length - 18;
    this.finishS = road.samples[finishIdx].s;
    this.createBannerArch(scene, road, finishIdx, 0xdc2626);

    // Load & scatter STRADA-style rocks, REAL Gravel Rally CC-BY-4.0 trees & shrubs, tunnels, cable-stayed bridge & custom Sculta GLB assets
    this.loadAndScatterModels(scene, road);
    this.loadGravelRallyForest(scene, road);
    this.createTunnels(scene, road);
    this.createCableStayedBridge(scene, road);
    this.loadScultaAssets(scene, road);
  }

  /**
   * STRADA-style warm golden-hour atmospheric sky dome with hazy horizon & soft Mie sun scatter.
   * Replaces the cold midday blue sky so wet asphalt & reflections inherit a cinematic alpine mood.
   */
  private createGoldenSkyDome(scene: THREE.Scene): void {
    const geo = new THREE.SphereGeometry(3600, 32, 20);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.skyUniforms,
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform vec3 uHorizonCol;
        uniform vec3 uMidCol;
        uniform vec3 uZenithCol;
        uniform vec3 uGlowCol;
        varying vec3 vWorldDir;

        float skyHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float skyNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(skyHash(i + vec2(0.0, 0.0)), skyHash(i + vec2(1.0, 0.0)), u.x),
            mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float cloudFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * skyNoise(p);
            p *= 2.06;
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 d = normalize(vWorldDir);
          float h = clamp(d.y, 0.0, 1.0);

          vec3 col = mix(uHorizonCol, uMidCol, smoothstep(0.0, 0.24, h));
          col = mix(col, uZenithCol, smoothstep(0.20, 0.85, h));

          float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
          float broadGlow = pow(sunDot, 4.0) * 0.24;
          float coreGlow = pow(sunDot, 48.0) * 0.55;
          float sunDisc = smoothstep(0.9975, 0.9994, sunDot) * 1.05;
          col += uGlowCol * broadGlow;
          col += mix(uGlowCol, vec3(1.0, 0.95, 0.85), 0.5) * (coreGlow + sunDisc);

          if (h > 0.04) {
            vec2 cUv = d.xz / (h + 0.16) * 1.45;
            float n = cloudFbm(cUv + vec2(1.7, -2.3));
            float cloudMask = smoothstep(0.44, 0.78, n) * smoothstep(0.04, 0.22, h) * (1.0 - smoothstep(0.68, 0.96, h) * 0.4);
            vec3 cloudDark = uMidCol * 0.88;
            vec3 cloudLit = mix(uHorizonCol * 1.25, uGlowCol * 1.25, pow(sunDot, 3.0) * 0.78);
            vec3 cloudCol = mix(cloudDark, cloudLit, smoothstep(0.45, 0.80, n + sunDot * 0.2));
            col = mix(col, cloudCol, cloudMask * 0.70);
          }

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const dome = new THREE.Mesh(geo, mat);
    dome.renderOrder = -10;
    scene.add(dome);
  }

  /**
   * STRADA-style towering snow-capped Dolomite/Alpine mountain ring framing the misty horizon
   * (1 single draw call, zero texture downloads, fog-blended so peaks float cinematically in mist).
   */
  private createAlpinePeaks(scene: THREE.Scene): void {
    const segs = 128;
    const rings = 4;
    // Push Dolomite mountain ring OUTSIDE the entire 3.61km track (start z=0, finish z=-3100 -> max radius from center is ~1550m!)
    const innerR = 2050;
    const outerR = 2950;
    const centerX = 60;
    const centerZ = -1550;

    const verts: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const darkRock = new THREE.Color(0x282d2d);
    const alpineForest = new THREE.Color(0x1e2e1b);
    const snowCol = new THREE.Color(0xf2f0e8);
    const tmp = new THREE.Color();

    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      const rad = THREE.MathUtils.lerp(innerR, outerR, t);
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const wx = centerX + Math.cos(a) * rad;
        const wz = centerZ + Math.sin(a) * rad;

        // Sharp ridged Dolomite silhouette profile
        const ridge1 = Math.abs(Math.sin(a * 5.0 + 0.4));
        const ridge2 = Math.abs(Math.cos(a * 11.0 - 1.2)) * 0.55;
        const ridge3 = Math.sin(a * 23.0 + r * 1.4) * 0.18;
        const peakMask = Math.sin(t * Math.PI); // 0 at inner base & far back, 1 at crest
        const y = -20 + peakMask * (160 + (ridge1 + ridge2 + ridge3) * 240);

        verts.push(wx, y, wz);

        // Snow line above ~220m, rock cliffs mid, dark pine base low
        const snowMix = THREE.MathUtils.smoothstep(y, 175, 295);
        const rockMix = THREE.MathUtils.smoothstep(y, 40, 165);
        tmp.copy(alpineForest).lerp(darkRock, rockMix).lerp(snowCol, snowMix * 0.92);
        colors.push(tmp.r, tmp.g, tmp.b);
      }
    }

    const row = segs + 1;
    for (let r = 0; r < rings; r++) {
      for (let i = 0; i < segs; i++) {
        const a = r * row + i;
        const b = a + 1;
        const c = (r + 1) * row + i;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      side: THREE.DoubleSide,
      envMapIntensity: 0.35,
    });
    this.attachStradaAerialFog(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -5;
    scene.add(mesh);
  }

  /**
   * Generates a warm golden-hour PMREM environment map matching our sky dome so the
   * Ferrari paint, wet asphalt puddles, and steel guardrails all reflect unified golden alpine light
   * instead of a mismatched cold blue HDRI sky.
   */
  private buildGoldenEnvironment(scene: THREE.Scene, renderer: THREE.WebGLRenderer): void {
    const envScene = new THREE.Scene();
    const skyGeo = new THREE.SphereGeometry(50, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: { uSunDir: { value: this.sunDirection.clone().normalize() } },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
          // Dark forest ground below horizon -> warm olive-gold mist -> muted alpine slate zenith
          vec3 groundCol = vec3(0.08, 0.10, 0.07);
          vec3 horizonCol = vec3(0.56, 0.54, 0.43);
          vec3 zenithCol = vec3(0.24, 0.29, 0.33);
          vec3 col = mix(groundCol, horizonCol, smoothstep(0.32, 0.52, h));
          col = mix(col, zenithCol, smoothstep(0.52, 0.88, h));
          float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
          col += vec3(0.95, 0.76, 0.42) * pow(sunDot, 10.0) * 0.75;
          col += vec3(1.0, 0.90, 0.65) * pow(sunDot, 64.0) * 1.4;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(skyGeo, skyMat));

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromScene(envScene, 0.04);
    scene.environment = envRT.texture;
    skyGeo.dispose();
    skyMat.dispose();
    pmrem.dispose();
  }

  /**
   * Computes exact terrain height at (wx, wz), depressing the road corridor
   * at least -0.35m below roadPoint.y within ROAD_HALF_WIDTH + 3.5m.
   */
  public computeTerrainHeight(wx: number, wz: number): { y: number; ridge: number } {
    const { sample, dist, side } = this.road.getClosestRoadPoint(wx, wz);

    // Multi-frequency procedural ridge noise
    const ridge =
      Math.sin(wx * 0.013 + wz * 0.009) * 14 +
      Math.cos(wx * 0.029 - wz * 0.021) * 6 +
      Math.sin(wx * 0.07 + wz * 0.06) * 2.2;

    const corridor = ROAD_HALF_WIDTH + 6.5;
    const roadbedY = sample.point.y - 0.95;

    if (dist <= corridor) {
      return { y: roadbedY, ridge };
    }

    const blendDist = dist - corridor;
    const t = THREE.MathUtils.smoothstep(blendDist, 0, 42);
    const coastalFactor = THREE.MathUtils.clamp((sample.s - 1500) / 1400, 0, 1);
    const slopeSign = side < 0 ? 0.55 : -0.45 * coastalFactor + 0.14 * (1 - coastalFactor);
    const deltaY = slopeSign * blendDist * 0.30 + ridge * t;
    let y = roadbedY + deltaY;

    // Near the coast on the right side, drop below sea level
    if (coastalFactor > 0.35 && side > 14) {
      y = Math.min(y, sample.point.y - (side - 14) * 0.18 * coastalFactor);
    }

    // Carve an alpine valley basin on the left (x < -30) for Lago di Sera
    const lakeY = this.road.samples[0].point.y - 12;
    if (wx < -30 && wz < 120 && wz > -920 && dist > corridor + 6.0) {
      const xFade = THREE.MathUtils.smoothstep(-wx, 30, 85);
      const zFade =
        THREE.MathUtils.smoothstep(wz, -920, -760) *
        (1.0 - THREE.MathUtils.smoothstep(wz, -40, 120));
      const roadFade = THREE.MathUtils.smoothstep(dist - corridor, 6.0, 28.0);
      const basinMask = xFade * zFade * roadFade;
      const basinFloor = lakeY - 5.5 + ridge * 0.15;
      y = THREE.MathUtils.lerp(y, Math.min(y, basinFloor), basinMask);
    }

    // Smoothly blend out of roadbedY so coarse terrain triangles never bridge over the road
    y = THREE.MathUtils.lerp(roadbedY, y, THREE.MathUtils.smoothstep(blendDist, 0, 7.5));
    return { y, ridge };
  }

  /**
   * Injects STRADA-style directional golden aerial haze (fogTint + sunShaft scatter)
   * so fog shifts cool muted green away from sun and warm amber toward sun.
   */
  private attachStradaAerialFog(mat: THREE.MeshStandardMaterial): void {
    const sunDir = this.sunDirection;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uStradaSun = { value: sunDir };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vAerialWorldPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vec4 awp = vec4( transformed, 1.0 );
           #ifdef USE_INSTANCING
             awp = instanceMatrix * awp;
           #endif
           awp = modelMatrix * awp;
           vAerialWorldPos = awp.xyz;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform vec3 uStradaSun;
           varying vec3 vAerialWorldPos;`
        )
        .replace(
          '#include <fog_fragment>',
          `#ifdef USE_FOG
             vec3 aRay = vAerialWorldPos - cameraPosition;
             float aDist = length(aRay);
             vec3 aDir = aRay / max(0.001, aDist);
             float kSun = max(0.0, dot(aDir, normalize(uStradaSun)));
             float sunShaftVal = kSun * kSun * kSun * kSun;
             vec3 dirFogCol = fogColor * (0.78 + 0.22 * sunShaftVal) + vec3(0.16, 0.10, 0.032) * sunShaftVal;
             float aHaze = 1.0 - exp(-aDist * fogDensity * 1.15);
             gl_FragColor.rgb = mix(gl_FragColor.rgb, dirFogCol, clamp(aHaze, 0.0, 1.0));
           #endif`
        );
    };
  }

  private createTerrain(road: Road): THREE.Mesh {
    const width = 1400;
    const depth = 3600;
    const segX = 180;
    const segZ = 360;
    const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    const alpineGrass = new THREE.Color(0x1b3016);
    const rockSlope = new THREE.Color(0x283622);
    const coastalSand = new THREE.Color(0x464a3a);
    const tmpColor = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + 80;
      const wz = pos.getZ(i) - 1550;
      pos.setX(i, wx);
      pos.setZ(i, wz);

      const { y, ridge } = this.computeTerrainHeight(wx, wz);
      pos.setY(i, y);

      const coastMix = THREE.MathUtils.clamp(1 - (y - 1.0) / 10, 0, 1);
      const rockMix = THREE.MathUtils.clamp(Math.abs(ridge) / 18, 0, 1);
      tmpColor.copy(alpineGrass).lerp(rockSlope, rockMix * 0.65).lerp(coastalSand, coastMix * 0.72);
      colors[i * 3] = tmpColor.r;
      colors[i * 3 + 1] = tmpColor.g;
      colors[i * 3 + 2] = tmpColor.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const texLoader = new THREE.TextureLoader();
    const loadCliffTex = (url: string, isColor: boolean): THREE.Texture => {
      const t = texLoader.load(url);
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(70, 180);
      t.anisotropy = 4;
      if (isColor) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };

    const mat = new THREE.MeshStandardMaterial({
      map: loadCliffTex('./assets/tex/cliff_Diffuse.jpg', true),
      normalMap: loadCliffTex('./assets/tex/cliff_nor_gl.jpg', false),
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughnessMap: loadCliffTex('./assets/tex/cliff_Rough.jpg', false),
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
      envMapIntensity: 0.75,
    });
    this.attachStradaAerialFog(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    // Keep reference to road for type clarity
    void road;
    return mesh;
  }

  private createWaterMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: this.waterUniforms,
      transparent: false,
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uSunDir;
        varying vec3 vWorldPos;
        void main() {
          vec2 p = vWorldPos.xz * 0.08;
          float w1 = sin(p.x * 1.4 + uTime * 1.3) * cos(p.y * 1.1 - uTime * 0.9);
          float w2 = sin(p.x * 3.1 - uTime * 1.8 + p.y * 2.3) * 0.5;
          vec3 normal = normalize(vec3((w1 + w2) * 0.06, 1.0, (w1 - w2) * 0.06));

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.0);

          vec3 deepCol = vec3(0.03, 0.22, 0.34);
          vec3 skyCol = vec3(0.68, 0.78, 0.88);
          vec3 col = mix(deepCol, skyCol, clamp(fresnel * 0.85, 0.0, 0.85));

          vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
          float spec = pow(max(dot(normal, halfVec), 0.0), 110.0);
          col += vec3(1.0, 0.92, 0.76) * spec * 1.15;

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }

  private createWater(): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(4200, 4600, 1, 1);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, this.createWaterMaterial());
    mesh.position.set(220, -1.5, -1700);
    return mesh;
  }

  private createAlpineLake(road: Road): THREE.Mesh {
    // Reflective alpine lake ("Lago di Sera") in the left valley (x < -30)
    const roadStartY = road.samples[0].point.y;
    const geo = new THREE.PlaneGeometry(620, 960, 1, 1);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, this.createWaterMaterial());
    mesh.name = 'Lago di Sera';
    mesh.position.set(-345, roadStartY - 12, -410);
    return mesh;
  }

  /**
   * Loads the CC BY 4.0 Gravel Rally tree pack (credit: "Deni S., Gravel Rally tree pack")
   * and scatters 5 real European alpine tree species + roadside bushes via InstancedMesh (60 FPS!).
   */
  private loadGravelRallyForest(scene: THREE.Scene, road: Road): void {
    const loader = new GLTFLoader();
    const inTunnelZone = (sVal: number): boolean =>
      (sVal >= 890 && sVal <= 1000) || (sVal >= 2090 && sVal <= 2210);

    loader.load('./assets/models/gravel_rally_trees/scene.gltf', (gltf) => {
      gltf.scene.updateMatrixWorld(true);

      const speciesNames = [
        'Beech (summer)_30',
        'Birch (summer)_31',
        'Oak (summer)_32',
        'Tall black pine (summer)_27',
        'Black pine (summer)_37',
      ];
      const bushName = 'Bush (summer)_49';

      const normName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
      const findNodeByName = (root: THREE.Object3D, target: string): THREE.Object3D | null => {
        const want = normName(target);
        let found: THREE.Object3D | null = null;
        // Pass 1: exact normalized match (handles GLTFLoader stripping spaces/parens!)
        root.traverse((obj) => {
          if (!found && obj.name && normName(obj.name) === want) {
            found = obj;
          }
        });
        // Pass 2: prefix normalized match (e.g., beechsummer30)
        if (!found) {
          const prefix = want.replace(/\d+$/, '');
          root.traverse((obj) => {
            if (!found && obj.name && normName(obj.name).startsWith(prefix)) {
              found = obj;
            }
          });
        }
        return found;
      };

      const extractInstancedParts = (
        node: THREE.Object3D
      ): Array<{ geo: THREE.BufferGeometry; mat: THREE.Material }> => {
        const parts: Array<{ geo: THREE.BufferGeometry; mat: THREE.Material }> = [];
        const box = new THREE.Box3().setFromObject(node);
        const center = new THREE.Vector3();
        box.getCenter(center);
        const minY = isFinite(box.min.y) ? box.min.y : 0;
        const shift = new THREE.Matrix4().makeTranslation(-center.x, -minY, -center.z);

        node.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          const geo = mesh.geometry.clone();
          geo.applyMatrix4(mesh.matrixWorld);
          geo.applyMatrix4(shift);

          const rawMat = mesh.material as THREE.MeshStandardMaterial;
          const mat = rawMat.clone();
          const isFoliage = Boolean(mat.name && /leaf|leaves|needle|foliage|juniper|bush/i.test(mat.name));
          // CRITICAL FIX: Gravel Rally stores custom wind-weight in COLOR_0.a = 0.0
          // and stores the actual leaf/bark GREEN tint in COLOR_0.rgb!
          // Keep vertexColors ON, set alpha to 1.0, and gently lift leaf RGB for lush summer daylight.
          const colorAttr = geo.attributes.color as THREE.BufferAttribute | undefined;
          if (colorAttr) {
            const lift = isFoliage ? 1.22 : 1.0;
            for (let ci = 0; ci < colorAttr.count; ci++) {
              if (lift !== 1.0) {
                colorAttr.setXYZ(
                  ci,
                  Math.min(1.0, colorAttr.getX(ci) * lift),
                  Math.min(1.0, colorAttr.getY(ci) * lift),
                  Math.min(1.0, colorAttr.getZ(ci) * lift)
                );
              }
              if (colorAttr.itemSize === 4) {
                colorAttr.setW(ci, 1.0);
              }
            }
            colorAttr.needsUpdate = true;
            mat.vertexColors = true;
          }
          if (isFoliage) {
            mat.alphaTest = 0.35;
            mat.transparent = false;
            mat.depthWrite = true;
            mat.side = THREE.DoubleSide;
            mat.roughness = 0.86;
            mat.metalness = 0.0;
            mat.envMapIntensity = 0.35;
          } else {
            mat.roughness = 0.94;
            mat.metalness = 0.0;
            mat.envMapIntensity = 0.3;
          }
          parts.push({ geo, mat });
        });
        return parts;
      };

      const speciesParts = speciesNames
        .map((n) => findNodeByName(gltf.scene, n))
        .filter((n): n is THREE.Object3D => Boolean(n))
        .map((n) => extractInstancedParts(n));

      if (speciesParts.length === 0) {
        console.warn('Gravel Rally tree nodes not found in scene.gltf');
        this.resolveTreesReady();
        return;
      }

      const rand = seededRandom(202607);
      const buckets: PropPlacement[][] = speciesParts.map(() => []);
      const TARGET_TREES = 1850;
      const minClearance = ROAD_HALF_WIDTH + 2.0;

      for (let i = 6; i < road.samples.length - 6; i += 1) {
        const s = road.samples[i];
        if (inTunnelZone(s.s)) continue;
        // Keep bridge deck open for lake/mountain views
        if (s.s >= 2295 && s.s <= 2510) continue;

        for (const side of [-1, 1]) {
          if (buckets.reduce((a, b) => a + b.length, 0) >= TARGET_TREES) break;
          if (s.s > 2510 && side > 0 && rand() > 0.35) continue;
          if (rand() > 0.94) continue;

          const offset = minClearance + rand() * 26.0;
          const wx = s.point.x + s.right.x * side * offset;
          const wz = s.point.z + s.right.z * side * offset;
          const check = road.getClosestRoadPoint(wx, wz);
          if (check.dist < minClearance - 0.3) continue;

          const { y } = this.computeTerrainHeight(wx, wz);
          if (y < 0.8) continue;

          const speciesIdx = Math.floor(rand() * speciesParts.length);
          // Towering STRADA-style cathedral forest canopy (16m-27m tall!)
          const sc = 1.35 + rand() * 0.90;
          buckets[speciesIdx].push({
            pos: new THREE.Vector3(wx, y - 0.25, wz),
            rot: new THREE.Euler((rand() - 0.5) * 0.05, rand() * Math.PI * 2, (rand() - 0.5) * 0.05),
            scale: new THREE.Vector3(sc, sc * (0.92 + rand() * 0.22), sc),
          });
          // Register solid trunk collider so off-road cars bounce off trees instead of passing through!
          this.colliders.push({ x: wx, z: wz, r: 0.48 * sc + 0.85 });
        }
      }

      const dummy = new THREE.Object3D();
      for (let si = 0; si < speciesParts.length; si++) {
        const placements = buckets[si];
        if (placements.length === 0) continue;
        for (const part of speciesParts[si]) {
          const inst = new THREE.InstancedMesh(part.geo, part.mat, placements.length);
          inst.castShadow = false;
          inst.receiveShadow = true;
          for (let i = 0; i < placements.length; i++) {
            const p = placements[i];
            dummy.position.copy(p.pos);
            dummy.rotation.copy(p.rot);
            dummy.scale.copy(p.scale);
            dummy.updateMatrix();
            inst.setMatrixAt(i, dummy.matrix);
          }
          inst.instanceMatrix.needsUpdate = true;
          scene.add(inst);
        }
      }

      // Scatter real Gravel Rally roadside bushes/shrubs
      const bushNode = findNodeByName(gltf.scene, bushName);
      if (bushNode) {
        const bushParts = extractInstancedParts(bushNode);
        const bushPlacements: PropPlacement[] = [];
        const TARGET_BUSHES = 1150;
        for (let i = 6; i < road.samples.length - 6 && bushPlacements.length < TARGET_BUSHES; i += 1) {
          const s = road.samples[i];
          if (inTunnelZone(s.s) || (s.s >= 2295 && s.s <= 2510)) continue;
          for (const side of [-1, 1]) {
            if (bushPlacements.length >= TARGET_BUSHES) break;
            if (rand() > 0.85) continue;
            const offset = ROAD_HALF_WIDTH + 1.8 + rand() * 11.5;
            const wx = s.point.x + s.right.x * side * offset;
            const wz = s.point.z + s.right.z * side * offset;
            const { y } = this.computeTerrainHeight(wx, wz);
            if (y < 0.7) continue;
            const sc = 1.05 + rand() * 0.85;
            bushPlacements.push({
              pos: new THREE.Vector3(wx, y - 0.18, wz),
              rot: new THREE.Euler(0, rand() * Math.PI * 2, 0),
              scale: new THREE.Vector3(sc, sc, sc),
            });
          }
        }
        if (bushPlacements.length > 0) {
          for (const part of bushParts) {
            const inst = new THREE.InstancedMesh(part.geo, part.mat, bushPlacements.length);
            inst.castShadow = false;
            inst.receiveShadow = true;
            for (let i = 0; i < bushPlacements.length; i++) {
              const p = bushPlacements[i];
              dummy.position.copy(p.pos);
              dummy.rotation.copy(p.rot);
              dummy.scale.copy(p.scale);
              dummy.updateMatrix();
              inst.setMatrixAt(i, dummy.matrix);
            }
            inst.instanceMatrix.needsUpdate = true;
            scene.add(inst);
          }
        }
      }
      this.resolveTreesReady();
    },
    undefined,
    (err) => {
      console.warn('Failed to load Gravel Rally forest:', err);
      this.resolveTreesReady();
    });
  }

  /**
   * STRADA-style lightweight procedural alpine rock & coastal boulder outcrops.
   * Replaces the 60m-wide 680k-tri coast_rocks_01.gltf (which floated over the road at 1.84km)
   * and 66k-tri boulder_01.gltf with ~320-tri PBR rocks in a single draw call.
   */
  private loadAndScatterModels(scene: THREE.Scene, road: Road): void {
    const rockGeo = new THREE.IcosahedronGeometry(1, 2);
    const pos = rockGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const n =
        1.0 +
        0.24 * Math.sin(vx * 3.1 + vy * 2.3) +
        0.16 * Math.cos(vz * 4.2 - vx * 1.9) +
        0.09 * Math.sin(vy * 6.5 + vz * 3.4);
      // Slightly flatten bottom so boulders sit solidly in terrain
      const yFlat = vy < -0.25 ? vy * 0.65 : vy * 0.85;
      pos.setXYZ(i, vx * n * 1.15, yFlat * n, vz * n * 0.95);
    }
    rockGeo.computeVertexNormals();

    const texLoader = new THREE.TextureLoader();
    const loadTex = (url: string, isColor: boolean): THREE.Texture => {
      const t = texLoader.load(url);
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(2, 2);
      if (isColor) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };

    const rockMat = new THREE.MeshStandardMaterial({
      map: loadTex('./assets/tex/cliff_Diffuse.jpg', true),
      normalMap: loadTex('./assets/tex/cliff_nor_gl.jpg', false),
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughnessMap: loadTex('./assets/tex/cliff_Rough.jpg', false),
      roughness: 0.93,
      metalness: 0.02,
      envMapIntensity: 0.65,
    });
    this.attachStradaAerialFog(rockMat);

    const rand = seededRandom(4242);
    const placements: PropPlacement[] = [];
    const minClearance = ROAD_HALF_WIDTH + road.shoulderWidth + 5.5;

    for (let i = 8; i < road.samples.length - 8; i += 6) {
      const s = road.samples[i];
      for (const side of [-1, 1]) {
        if (rand() > 0.55) continue;
        const offset = minClearance + 2.5 + rand() * 22;
        const wx = s.point.x + s.right.x * side * offset;
        const wz = s.point.z + s.right.z * side * offset;

        // Guarantee this rock NEVER overlaps any nearby road segment or hairpin
        const check = road.getClosestRoadPoint(wx, wz);
        if (check.dist < minClearance + 2.0) continue;

        const { y } = this.computeTerrainHeight(wx, wz);
        if (y < -1.5) continue;

        const isCliff = rand() > 0.72 && offset > minClearance + 6;
        const sx = isCliff ? 2.6 + rand() * 3.4 : 0.9 + rand() * 1.9;
        const sy = isCliff ? 1.8 + rand() * 2.8 : 0.65 + rand() * 1.3;
        const sz = isCliff ? 2.4 + rand() * 3.2 : 0.85 + rand() * 1.8;

        // Subtle alpine slate / warm granite tint
        const shade = 0.68 + rand() * 0.36;
        const tint = new THREE.Color().setRGB(
          shade * (0.98 + rand() * 0.06),
          shade * (0.96 + rand() * 0.05),
          shade * (0.92 + rand() * 0.08)
        );
        placements.push({
          pos: new THREE.Vector3(wx, y - sy * 0.35, wz),
          rot: new THREE.Euler((rand() - 0.5) * 0.35, rand() * Math.PI * 2, (rand() - 0.5) * 0.35),
          scale: new THREE.Vector3(sx, sy, sz),
          color: tint,
        });
        // Solid boulder/cliff collider
        this.colliders.push({ x: wx, z: wz, r: Math.max(sx, sz) * 0.85 + 0.75 });
      }
    }

    if (placements.length === 0) return;

    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, placements.length);
    rocks.castShadow = false;
    rocks.receiveShadow = true;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      dummy.position.copy(p.pos);
      dummy.rotation.copy(p.rot);
      dummy.scale.copy(p.scale);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
      if (p.color) rocks.setColorAt(i, p.color);
    }
    rocks.instanceMatrix.needsUpdate = true;
    if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
    scene.add(rocks);
  }

  private createGuardrails(scene: THREE.Scene, road: Road): void {
    const postMatrices: THREE.Matrix4[] = [];
    const railMatrices: THREE.Matrix4[] = [];
    const railEdge = ROAD_HALF_WIDTH + 0.55;
    const dummy = new THREE.Object3D();

    for (let i = 2; i < road.samples.length - 3; i += 2) {
      const s = road.samples[i];
      const next = road.samples[i + 2];
      if (!next) continue;

      const placeLeft = s.curvature < -0.0025 || s.s > 2000;
      const placeRight = s.curvature > 0.0025 || s.s > 1600;

      for (const side of [-1, 1]) {
        if ((side === -1 && !placeLeft) || (side === 1 && !placeRight)) continue;

        const p1 = s.point.clone().addScaledVector(s.right, side * railEdge);
        const p2 = next.point.clone().addScaledVector(next.right, side * railEdge);

        // Galvanized post
        dummy.position.set(p1.x, p1.y + 0.42, p1.z);
        dummy.rotation.set(0, Math.atan2(s.tangent.x, s.tangent.z), 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        postMatrices.push(dummy.matrix.clone());

        // W-beam rail segment spanning p1 -> p2
        const segVec = new THREE.Vector3().subVectors(p2, p1);
        const segLen = segVec.length();
        const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
        mid.y += 0.62;
        dummy.position.copy(mid);
        dummy.lookAt(p2.x, p2.y + 0.62, p2.z);
        dummy.scale.set(1, 1, segLen);
        dummy.updateMatrix();
        railMatrices.push(dummy.matrix.clone());
      }
    }

    // Corrugated W-beam cross-section profile extruded along Z (0..1)
    const wShape = new THREE.Shape();
    wShape.moveTo(-0.04, -0.15);
    wShape.lineTo(0.03, -0.11);
    wShape.lineTo(-0.02, -0.04);
    wShape.lineTo(-0.02, 0.04);
    wShape.lineTo(0.03, 0.11);
    wShape.lineTo(-0.04, 0.15);
    wShape.lineTo(-0.06, 0.15);
    wShape.lineTo(0.01, 0.11);
    wShape.lineTo(-0.04, 0.04);
    wShape.lineTo(-0.04, -0.04);
    wShape.lineTo(0.01, -0.11);
    wShape.lineTo(-0.06, -0.15);
    wShape.closePath();

    const railGeo = new THREE.ExtrudeGeometry(wShape, {
      depth: 1.0,
      bevelEnabled: false,
    });
    railGeo.translate(0, 0, -0.5);

    const postGeo = new THREE.BoxGeometry(0.11, 0.84, 0.11);
    const metalMat = new THREE.MeshStandardMaterial({
      color: 0xc8cfd8,
      roughness: 0.34,
      metalness: 0.78,
      envMapIntensity: 1.2,
    });

    const posts = new THREE.InstancedMesh(postGeo, metalMat, postMatrices.length);
    posts.castShadow = true;
    postMatrices.forEach((m, i) => posts.setMatrixAt(i, m));
    posts.instanceMatrix.needsUpdate = true;

    const rails = new THREE.InstancedMesh(railGeo, metalMat, railMatrices.length);
    rails.castShadow = true;
    railMatrices.forEach((m, i) => rails.setMatrixAt(i, m));
    rails.instanceMatrix.needsUpdate = true;

    scene.add(posts);
    scene.add(rails);
  }

  private createChevronTexture(direction: 1 | -1): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 192;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, 0, 256, 192);

    // Thin black border
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, 246, 182);

    // Bold black chevron arrow
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    if (direction > 0) {
      // Pointing right
      ctx.moveTo(64, 28);
      ctx.lineTo(132, 28);
      ctx.lineTo(196, 96);
      ctx.lineTo(132, 164);
      ctx.lineTo(64, 164);
      ctx.lineTo(128, 96);
    } else {
      // Pointing left
      ctx.moveTo(192, 28);
      ctx.lineTo(124, 28);
      ctx.lineTo(60, 96);
      ctx.lineTo(124, 164);
      ctx.lineTo(192, 164);
      ctx.lineTo(128, 96);
    }
    ctx.closePath();
    ctx.fill();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  private createChevronSigns(scene: THREE.Scene, road: Road): void {
    const leftTex = this.createChevronTexture(-1);
    const rightTex = this.createChevronTexture(1);
    const leftMat = new THREE.MeshStandardMaterial({ map: leftTex, roughness: 0.35, metalness: 0.1 });
    const rightMat = new THREE.MeshStandardMaterial({ map: rightTex, roughness: 0.35, metalness: 0.1 });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, metalness: 0.75, roughness: 0.35 });
    const backMat = new THREE.MeshStandardMaterial({ color: 0x374151, metalness: 0.5, roughness: 0.5 });

    const signGeo = new THREE.PlaneGeometry(1.1, 0.85);
    const postGeo = new THREE.CylinderGeometry(0.045, 0.045, 2.0, 8);
    const backGeo = new THREE.BoxGeometry(1.12, 0.87, 0.03);

    const signEdge = ROAD_HALF_WIDTH + 1.15;

    for (let i = 12; i < road.samples.length - 12; i += 8) {
      const s = road.samples[i];
      if (Math.abs(s.curvature) < 0.0065) continue;

      // Place chevron on the outside of the curve
      const outerSide: -1 | 1 = s.curvature > 0 ? 1 : -1;
      const pos = s.point.clone().addScaledVector(s.right, outerSide * signEdge);

      const group = new THREE.Group();
      group.position.copy(pos);
      // Face oncoming traffic
      group.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);

      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(0, 1.0, 0);
      post.castShadow = true;

      const back = new THREE.Mesh(backGeo, backMat);
      back.position.set(0, 1.65, 0);
      back.castShadow = true;

      const faceMat = outerSide === -1 ? rightMat : leftMat;
      const face = new THREE.Mesh(signGeo, faceMat);
      face.position.set(0, 1.65, 0.018);

      group.add(post, back, face);
      scene.add(group);
    }
  }

  private createBannerArch(scene: THREE.Scene, road: Road, sampleIdx: number, accentHex: number): void {
    const s = road.samples[sampleIdx];
    const group = new THREE.Group();
    group.position.copy(s.point);
    group.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);

    const halfSpan = ROAD_HALF_WIDTH + 0.6;
    const pillarGeo = new THREE.BoxGeometry(0.45, 5.2, 0.45);
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0xe5e7eb, roughness: 0.4, metalness: 0.5 });

    const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
    leftPillar.position.set(-halfSpan, 2.6, 0);
    leftPillar.castShadow = true;

    const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
    rightPillar.position.set(halfSpan, 2.6, 0);
    rightPillar.castShadow = true;

    const beamGeo = new THREE.BoxGeometry(halfSpan * 2 + 0.5, 1.15, 0.55);
    const beamMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.35, metalness: 0.3 });
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(0, 5.1, 0);
    beam.castShadow = true;

    group.add(leftPillar, rightPillar, beam);
    scene.add(group);
  }

  /**
   * STRADA-style tiled concrete tunnel wall texture with signature teal double safety stripe.
   */
  private createTunnelWallTexture(): THREE.CanvasTexture {
    const w = 256;
    const h = 256;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    // Upper concrete ceiling dark -> warm grey lower walls
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0.0, '#1e2124');
    bg.addColorStop(0.32, '#4f524f');
    bg.addColorStop(0.60, '#a8a79c');
    bg.addColorStop(0.84, '#9e9c90');
    bg.addColorStop(0.85, '#3b4244');
    bg.addColorStop(1.0, '#2a2e30');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal concrete panel seams
    ctx.strokeStyle = 'rgba(20, 22, 22, 0.28)';
    ctx.lineWidth = 2;
    for (let y = 32; y < h; y += 28) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Iconic STRADA teal-green double safety stripe along tunnel walls
    ctx.fillStyle = '#187a70';
    ctx.fillRect(0, Math.floor(h * 0.67), w, 10);
    ctx.fillRect(0, Math.floor(h * 0.725), w, 6);

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  /**
   * STRADA-style twin-tower A-frame cable-stayed alpine bridge (frame_05 / frame_06).
   */
  private createCableStayedBridge(scene: THREE.Scene, road: Road): void {
    const startS = 2310;
    const endS = 2490;
    const bridgeSamples = road.samples.filter((s) => s.s >= startS && s.s <= endS);
    if (bridgeSamples.length < 10) return;

    const towerMat = new THREE.MeshStandardMaterial({
      color: 0xc2c4c0,
      roughness: 0.72,
      metalness: 0.08,
    });
    const stripMat = new THREE.MeshStandardMaterial({
      color: 0xfff0d0,
      emissive: 0xffe4ad,
      emissiveIntensity: 1.9,
      roughness: 0.2,
    });
    const cableMat = new THREE.MeshStandardMaterial({
      color: 0xe6e8e2,
      roughness: 0.45,
      metalness: 0.35,
    });

    const towerIndices = [Math.floor(bridgeSamples.length * 0.28), Math.floor(bridgeSamples.length * 0.72)];
    const halfSpan = ROAD_HALF_WIDTH + 1.4;
    const towerHeight = 28;
    const up = new THREE.Vector3(0, 1, 0);

    for (const ti of towerIndices) {
      const s = bridgeSamples[ti];
      const baseGroup = new THREE.Group();
      baseGroup.position.copy(s.point);
      baseGroup.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);

      // Slanted twin A-frame concrete legs
      const legGeo = new THREE.BoxGeometry(1.45, towerHeight + 1.5, 2.2);
      const leftLeg = new THREE.Mesh(legGeo, towerMat);
      leftLeg.position.set(-halfSpan * 0.72, towerHeight * 0.48, 0);
      leftLeg.rotation.z = -0.145;
      leftLeg.castShadow = false;
      leftLeg.receiveShadow = true;

      const rightLeg = new THREE.Mesh(legGeo, towerMat);
      rightLeg.position.set(halfSpan * 0.72, towerHeight * 0.48, 0);
      rightLeg.rotation.z = 0.145;
      rightLeg.castShadow = false;
      rightLeg.receiveShadow = true;

      // Cross-beam near top of A-frame
      const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(halfSpan * 1.15, 1.8, 1.9), towerMat);
      crossBeam.position.set(0, towerHeight * 0.74, 0);

      // Warm illuminated accent strips running up the inside faces of the legs
      const stripGeo = new THREE.BoxGeometry(0.18, towerHeight * 0.65, 0.25);
      const stripL = new THREE.Mesh(stripGeo, stripMat);
      stripL.position.set(-halfSpan * 0.66, towerHeight * 0.44, 1.12);
      stripL.rotation.z = -0.145;
      const stripR = new THREE.Mesh(stripGeo, stripMat);
      stripR.position.set(halfSpan * 0.66, towerHeight * 0.44, 1.12);
      stripR.rotation.z = 0.145;

      baseGroup.add(leftLeg, rightLeg, crossBeam, stripL, stripR);
      scene.add(baseGroup);

      // Fan stay cables from the OUTER side of each A-frame tower leg down to the same-side deck edge
      // (so cables NEVER cross horizontally across the driving lanes on curves!)
      const cableGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 5);
      for (const side of [-1, 1]) {
        const legAnchorX = side * (halfSpan * 0.62);
        for (const dir of [-1, 1]) {
          for (let c = 1; c <= 5; c++) {
            const targetIdx = ti + dir * c * 4;
            if (targetIdx < 0 || targetIdx >= bridgeSamples.length) continue;
            const ts = bridgeSamples[targetIdx];
            const anchorTop = s.point
              .clone()
              .addScaledVector(s.right, legAnchorX)
              .add(new THREE.Vector3(0, towerHeight * (0.58 + c * 0.065), 0));
            const anchorBot = ts.point.clone().addScaledVector(ts.right, side * (ROAD_HALF_WIDTH + 0.95));
            const diff = new THREE.Vector3().subVectors(anchorBot, anchorTop);
            const len = diff.length();
            const cable = new THREE.Mesh(cableGeo, cableMat);
            cable.scale.set(1, len, 1);
            cable.position.copy(anchorTop).addScaledVector(diff, 0.5);
            cable.quaternion.setFromUnitVectors(up, diff.clone().normalize());
            scene.add(cable);
          }
        }
      }
    }
  }

  private createTunnels(scene: THREE.Scene, road: Road): void {
    const tunnelRanges = [
      { startS: 900, endS: 990 },
      { startS: 2100, endS: 2200 },
    ];

    const tunnelMat = new THREE.MeshStandardMaterial({
      map: this.createTunnelWallTexture(),
      roughness: 0.82,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });

    const lightStripMat = new THREE.MeshStandardMaterial({
      color: 0xfff4d8,
      emissive: 0xffe4aa,
      emissiveIntensity: 3.2,
      roughness: 0.18,
    });

    const reflectorMat = new THREE.MeshStandardMaterial({
      color: 0xff6b35,
      emissive: 0xff3b1f,
      emissiveIntensity: 2.4,
      roughness: 0.25,
    });

    const innerHalfW = ROAD_HALF_WIDTH + 1.5;
    const outerHalfW = innerHalfW + 1.8;
    const wallH = 2.4;
    const archH = 4.5;
    const outerArchH = 6.1;
    const archSegments = 14;

    // Build closed 2D cross-section profile (x, y) in road-local space
    const profile: Array<[number, number]> = [];
    // Inner right floor -> right wall -> arch -> left wall -> left floor
    profile.push([innerHalfW, -0.5]);
    profile.push([innerHalfW, wallH]);
    for (let a = 1; a < archSegments; a++) {
      const theta = (a / archSegments) * Math.PI;
      profile.push([Math.cos(theta) * innerHalfW, wallH + Math.sin(theta) * archH]);
    }
    profile.push([-innerHalfW, wallH]);
    profile.push([-innerHalfW, -0.5]);
    // Outer left floor -> left outer wall -> outer arch -> right outer wall -> right floor
    profile.push([-outerHalfW, -0.5]);
    profile.push([-outerHalfW, wallH]);
    for (let a = archSegments - 1; a >= 1; a--) {
      const theta = (a / archSegments) * Math.PI;
      profile.push([Math.cos(theta) * outerHalfW, wallH + Math.sin(theta) * outerArchH]);
    }
    profile.push([outerHalfW, wallH]);
    profile.push([outerHalfW, -0.5]);

    const ringLen = profile.length;
    const lightStripGeo = new THREE.BoxGeometry(0.38, 0.12, 3.6);

    for (const range of tunnelRanges) {
      const samples = road.samples.filter((s) => s.s >= range.startS && s.s <= range.endS);
      if (samples.length < 2) continue;

      const positions = new Float32Array(samples.length * ringLen * 3);
      const uvs = new Float32Array(samples.length * ringLen * 2);
      const indices: number[] = [];

      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        const uCoord = (s.s - range.startS) / 14;
        for (let j = 0; j < ringLen; j++) {
          const [lx, ly] = profile[j];
          const vIdx = (i * ringLen + j) * 3;
          positions[vIdx] = s.point.x + s.right.x * lx;
          positions[vIdx + 1] = s.point.y + ly;
          positions[vIdx + 2] = s.point.z + s.right.z * lx;

          const uvIdx = (i * ringLen + j) * 2;
          uvs[uvIdx] = uCoord;
          uvs[uvIdx + 1] = THREE.MathUtils.clamp((ly + 0.5) / (wallH + archH + 0.5), 0, 1);
        }
      }

      for (let i = 0; i < samples.length - 1; i++) {
        const rowA = i * ringLen;
        const rowB = (i + 1) * ringLen;
        for (let j = 0; j < ringLen; j++) {
          const jNext = (j + 1) % ringLen;
          const a = rowA + j;
          const b = rowA + jNext;
          const c = rowB + jNext;
          const d = rowB + j;
          indices.push(a, b, c, a, c, d);
        }
      }

      // Portal end caps (connect inner vertices to matching outer vertices)
      const halfRing = ringLen / 2;
      for (const ringOffset of [0, (samples.length - 1) * ringLen]) {
        for (let j = 0; j < halfRing - 1; j++) {
          const inA = ringOffset + j;
          const inB = ringOffset + j + 1;
          const outB = ringOffset + (ringLen - 1 - (j + 1));
          const outA = ringOffset + (ringLen - 1 - j);
          indices.push(inA, inB, outB, inA, outB, outA);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();

      const tunnelMesh = new THREE.Mesh(geo, tunnelMat);
      tunnelMesh.castShadow = false;
      tunnelMesh.receiveShadow = true;
      scene.add(tunnelMesh);

      // Twin rows of warm-white ceiling tube lights + wall-mounted amber/red reflectors every ~10m
      const reflectorGeo = new THREE.BoxGeometry(0.14, 0.22, 0.35);
      let nextLightS = range.startS + 6;
      for (const s of samples) {
        if (s.s >= nextLightS && s.s <= range.endS - 4) {
          const yaw = Math.atan2(-s.tangent.x, -s.tangent.z);
          for (const side of [-1, 1]) {
            const strip = new THREE.Mesh(lightStripGeo, lightStripMat);
            strip.position.set(
              s.point.x + s.right.x * side * 2.15,
              s.point.y + wallH + archH - 0.55,
              s.point.z + s.right.z * side * 2.15
            );
            strip.rotation.y = yaw;
            scene.add(strip);

            const ref = new THREE.Mesh(reflectorGeo, reflectorMat);
            ref.position.set(
              s.point.x + s.right.x * side * (innerHalfW - 0.12),
              s.point.y + 1.15,
              s.point.z + s.right.z * side * (innerHalfW - 0.12)
            );
            ref.rotation.y = yaw;
            scene.add(ref);
          }
          nextLightS += 10;
        }
      }
    }
  }

  /**
   * Loads ONLY clean highway street lamps (Sculta GLB) for the cable-stayed bridge & coastal finish
   * plus STRADA-style red/white guardrail reflector tabs — pure alpine nature, zero boxy buildings!
   */
  private loadScultaAssets(scene: THREE.Scene, road: Road): void {
    const loader = new GLTFLoader();

    // STRADA-style subtle red/white reflector tabs along guardrails (1 draw call each!)
    const tabGeo = new THREE.BoxGeometry(0.08, 0.14, 0.06);
    const redTabMat = new THREE.MeshStandardMaterial({
      color: 0xff3b2f,
      emissive: 0xd9251b,
      emissiveIntensity: 1.4,
      roughness: 0.25,
    });
    const whiteTabMat = new THREE.MeshStandardMaterial({
      color: 0xf4f4ec,
      emissive: 0xe6e6d8,
      emissiveIntensity: 0.75,
      roughness: 0.3,
    });
    const redMats: THREE.Matrix4[] = [];
    const whiteMats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    for (let i = 8; i < road.samples.length - 8; i += 6) {
      const s = road.samples[i];
      const yaw = Math.atan2(-s.tangent.x, -s.tangent.z);
      // Right rail: red reflectors; Left rail: white reflectors
      dummy.position.set(
        s.point.x + s.right.x * (ROAD_HALF_WIDTH + 0.50),
        s.point.y + 0.86,
        s.point.z + s.right.z * (ROAD_HALF_WIDTH + 0.50)
      );
      dummy.rotation.set(0, yaw, 0);
      dummy.updateMatrix();
      redMats.push(dummy.matrix.clone());

      dummy.position.set(
        s.point.x - s.right.x * (ROAD_HALF_WIDTH + 0.50),
        s.point.y + 0.86,
        s.point.z - s.right.z * (ROAD_HALF_WIDTH + 0.50)
      );
      dummy.updateMatrix();
      whiteMats.push(dummy.matrix.clone());
    }
    if (redMats.length > 0) {
      const redInst = new THREE.InstancedMesh(tabGeo, redTabMat, redMats.length);
      const whiteInst = new THREE.InstancedMesh(tabGeo, whiteTabMat, whiteMats.length);
      for (let i = 0; i < redMats.length; i++) {
        redInst.setMatrixAt(i, redMats[i]);
        whiteInst.setMatrixAt(i, whiteMats[i]);
      }
      redInst.instanceMatrix.needsUpdate = true;
      whiteInst.instanceMatrix.needsUpdate = true;
      scene.add(redInst, whiteInst);
    }

    // Highway Street Lamps lining the cable-stayed bridge & coastal finish
    loader.load('./models/street_lamp.glb', (gltf) => {
      gltf.scene.updateMatrixWorld(true);
      const bbox = new THREE.Box3().setFromObject(gltf.scene);
      const minY = isFinite(bbox.min.y) ? bbox.min.y : 0;

      let nextLampS = 2318;
      for (const s of road.samples) {
        const onBridge = s.s >= 2318 && s.s <= 2486;
        const nearFinish = s.s >= this.finishS - 180 && s.s <= this.finishS + 10;
        if (!onBridge && !nearFinish) continue;
        if (s.s < nextLampS) continue;

        const yaw = Math.atan2(-s.tangent.x, -s.tangent.z);
        for (const side of [-1, 1]) {
          const lamp = gltf.scene.clone(true);
          lamp.position.set(
            s.point.x + s.right.x * side * (ROAD_HALF_WIDTH + 1.05),
            s.point.y - minY,
            s.point.z + s.right.z * side * (ROAD_HALF_WIDTH + 1.05)
          );
          // Aim lamp arm inward over the road
          lamp.rotation.y = yaw + (side === -1 ? 0 : Math.PI);
          scene.add(lamp);
        }
        nextLampS += onBridge ? 28 : 42;
      }
    });
  }

  public cycleTimeOfDay(): TimePresetName {
    this.timeIdx = (this.timeIdx + 1) % TIME_PRESETS.length;
    const p = TIME_PRESETS[this.timeIdx];
    this.targetSunCol.setHex(p.sunCol);
    this.targetHemiSky.setHex(p.hemiSky);
    this.targetHemiGround.setHex(p.hemiGround);
    this.targetFogCol.setHex(p.fogCol);
    this.targetHorizon.set(...p.horizonCol);
    this.targetMid.set(...p.midCol);
    this.targetZenith.set(...p.zenithCol);
    this.targetGlow.set(...p.glowCol);
    return p.name;
  }

  /**
   * Resolves solid car-vs-tree and car-vs-rock collisions in O(n) fast radius check.
   */
  public resolvePropCollision(pos: THREE.Vector3): { hit: boolean; pushX: number; pushZ: number } {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const dx = pos.x - c.x;
      if (Math.abs(dx) > c.r) continue;
      const dz = pos.z - c.z;
      if (Math.abs(dz) > c.r) continue;
      const dist = Math.hypot(dx, dz);
      if (dist < c.r) {
        const inv = 1 / Math.max(dist, 0.01);
        const pen = c.r - dist;
        pos.x += dx * inv * pen;
        pos.z += dz * inv * pen;
        return { hit: true, pushX: dx * inv, pushZ: dz * inv };
      }
    }
    return { hit: false, pushX: 0, pushZ: 0 };
  }

  public getTimeName(): TimePresetName {
    return TIME_PRESETS[this.timeIdx].name;
  }

  public getTunnelFactor(): number {
    return this.tunnelFactor;
  }

  public update(elapsedTime: number, carPos: THREE.Vector3, roadProgressS = 0, dt = 0.016): void {
    const cDt = Math.min(dt, 0.05);
    this.waterUniforms.uTime.value = elapsedTime;

    // Smoothly transition sky, fog, sun direction & lights toward active Time-of-Day preset
    const p = TIME_PRESETS[this.timeIdx];
    const k = 1 - Math.exp(-2.8 * cDt);
    this.sunDirection.lerp(p.sunDir, k).normalize();
    this.skyUniforms.uSunDir.value.copy(this.sunDirection);
    this.waterUniforms.uSunDir.value.copy(this.sunDirection);
    this.skyUniforms.uHorizonCol.value.lerp(this.targetHorizon, k);
    this.skyUniforms.uMidCol.value.lerp(this.targetMid, k);
    this.skyUniforms.uZenithCol.value.lerp(this.targetZenith, k);
    this.skyUniforms.uGlowCol.value.lerp(this.targetGlow, k);

    this.sunLight.color.lerp(this.targetSunCol, k);
    this.hemiLight.color.lerp(this.targetHemiSky, k);
    this.hemiLight.groundColor.lerp(this.targetHemiGround, k);
    this.fog.color.lerp(this.targetFogCol, k);

    // STRADA-style `under` tunnel darkening: smoothly kill outdoor sun & fog inside tunnels
    const inTunnel =
      (roadProgressS >= 900 && roadProgressS <= 990) ||
      (roadProgressS >= 2100 && roadProgressS <= 2200);
    const targetUnder = inTunnel ? 1.0 : 0.0;
    this.tunnelFactor += (targetUnder - this.tunnelFactor) * (1 - Math.exp(-8.5 * cDt));

    this.sunLight.intensity = THREE.MathUtils.lerp(p.sunInt, 0.14, this.tunnelFactor);
    this.hemiLight.intensity = THREE.MathUtils.lerp(p.hemiInt, 0.34, this.tunnelFactor);
    this.fog.density = THREE.MathUtils.lerp(p.fogDensity, 0.00065, this.tunnelFactor);

    // Keep shadow frustum centered around the car for crisp shadows
    this.sunLight.position.copy(carPos).addScaledVector(this.sunDirection, 140);
    this.sunLight.target.position.copy(carPos);
    this.sunLight.target.updateMatrixWorld();
  }
}
