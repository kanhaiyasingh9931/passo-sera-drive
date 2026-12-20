import * as THREE from 'three';

export interface RoadSample {
  index: number;
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  s: number;
  curvature: number;
}

export interface RoadQueryResult {
  index: number;
  sample: RoadSample;
  lateralOffset: number;
  heightAtCar: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
export const ROAD_WIDTH = 11.5;
export const ROAD_HALF_WIDTH = ROAD_WIDTH * 0.5;

/**
 * Loads a repeating PBR texture for the road surface.
 */
function loadRoadTexture(
  loader: THREE.TextureLoader,
  url: string,
  isColor: boolean
): THREE.Texture {
  const tex = loader.load(url);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1);
  tex.anisotropy = 8;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  return tex;
}

/**
 * Creates a wet-reflective asphalt material using Poly Haven PBR textures
 * plus procedural lane markings and puddle roughness variation via onBeforeCompile.
 */
function createWetAsphaltMaterial(): THREE.MeshStandardMaterial {
  const loader = new THREE.TextureLoader();
  const diffuseMap = loadRoadTexture(loader, './assets/tex/asphalt_Diffuse.jpg', true);
  const normalMap = loadRoadTexture(loader, './assets/tex/asphalt_nor_gl.jpg', false);
  const roughMap = loadRoadTexture(loader, './assets/tex/asphalt_Rough.jpg', false);

  const mat = new THREE.MeshStandardMaterial({
    map: diffuseMap,
    normalMap,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughnessMap: roughMap,
    roughness: 0.48,
    metalness: 0.04,
    envMapIntensity: 0.55,
  });

  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vRoadUv;`
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        vRoadUv = uv;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vRoadUv;

        float roadHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float roadNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(roadHash(i + vec2(0.0, 0.0)), roadHash(i + vec2(1.0, 0.0)), u.x),
            mix(roadHash(i + vec2(0.0, 1.0)), roadHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        // Deep moody wet charcoal asphalt (STRADA-style)
        diffuseColor.rgb = mix(vec3(0.018, 0.021, 0.025), diffuseColor.rgb * 0.06, 0.28);

        // Crisp white edge lines
        float leftEdge = smoothstep(0.032, 0.036, vRoadUv.x) * (1.0 - smoothstep(0.052, 0.056, vRoadUv.x));
        float rightEdge = smoothstep(0.944, 0.948, vRoadUv.x) * (1.0 - smoothstep(0.964, 0.968, vRoadUv.x));
        float edgeMask = clamp(leftEdge + rightEdge, 0.0, 1.0);

        // Dashed center line
        float centerX = 1.0 - smoothstep(0.008, 0.012, abs(vRoadUv.x - 0.5));
        float dashPhase = fract(vRoadUv.y * 0.9);
        float dashMask = step(0.42, dashPhase);
        float centerMask = centerX * dashMask;

        // Subtle tire-track wear darkening
        float trackL = exp(-pow((vRoadUv.x - 0.30) * 9.0, 2.0));
        float trackR = exp(-pow((vRoadUv.x - 0.70) * 9.0, 2.0));
        diffuseColor.rgb *= 1.0 - 0.16 * (trackL + trackR);

        // Apply crisp painted road markings
        vec3 paintWhite = vec3(0.93, 0.95, 0.97);
        diffuseColor.rgb = mix(diffuseColor.rgb, paintWhite, clamp(edgeMask + centerMask, 0.0, 0.94));`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // High-contrast wet puddle mirror patches vs damp asphalt
        float n1 = roadNoise(vec2(vRoadUv.x * 3.8, vRoadUv.y * 1.1));
        float n2 = roadNoise(vec2(vRoadUv.x * 9.5 + 3.1, vRoadUv.y * 3.2));
        float puddle = smoothstep(0.45, 0.70, n1 * 0.66 + n2 * 0.34);
        roughnessFactor = mix(0.62, 0.025, puddle * 0.96);`
      );
  };
  mat.customProgramCacheKey = () => 'wet-asphalt-v2';
  return mat;
}

export class Road {
  public readonly curve: THREE.CatmullRomCurve3;
  public readonly samples: RoadSample[] = [];
  public readonly totalLength: number;
  public readonly roadWidth = ROAD_WIDTH;
  public readonly shoulderWidth = 1.4;
  public readonly mesh: THREE.Mesh;
  public readonly shoulderMesh: THREE.Mesh;

  constructor() {
    // Mountain-to-coastal winding pass (~3.2 km), monotonic forward progression with sweeping hairpins
    const controlPoints = [
      new THREE.Vector3(0, 68, 0),
      new THREE.Vector3(0, 67, -140),
      new THREE.Vector3(55, 64, -290),
      new THREE.Vector3(165, 59, -410),
      new THREE.Vector3(240, 54, -550),
      new THREE.Vector3(175, 48, -710),
      new THREE.Vector3(40, 42, -830),
      new THREE.Vector3(-85, 37, -960),
      new THREE.Vector3(-135, 32, -1130),
      new THREE.Vector3(-45, 27, -1290),
      new THREE.Vector3(110, 22, -1410),
      new THREE.Vector3(230, 17, -1550),
      new THREE.Vector3(250, 13, -1730),
      new THREE.Vector3(145, 9.5, -1890),
      new THREE.Vector3(10, 7.0, -2030),
      new THREE.Vector3(-90, 5.2, -2200),
      new THREE.Vector3(-75, 4.0, -2390),
      new THREE.Vector3(35, 3.2, -2560),
      new THREE.Vector3(140, 2.8, -2730),
      new THREE.Vector3(160, 2.5, -2920),
      new THREE.Vector3(90, 2.4, -3100),
    ];

    this.curve = new THREE.CatmullRomCurve3(controlPoints, false, 'catmullrom', 0.5);
    const segmentCount = 1200;
    const rawPoints = this.curve.getSpacedPoints(segmentCount);

    let cumulativeS = 0;
    for (let i = 0; i < rawPoints.length; i++) {
      const p = rawPoints[i];
      if (i > 0) {
        cumulativeS += p.distanceTo(rawPoints[i - 1]);
      }

      const prev = rawPoints[Math.max(0, i - 1)];
      const next = rawPoints[Math.min(rawPoints.length - 1, i + 1)];
      const tangent = new THREE.Vector3().subVectors(next, prev).normalize();
      const right = new THREE.Vector3().crossVectors(tangent, WORLD_UP).normalize();
      const up = new THREE.Vector3().crossVectors(right, tangent).normalize();

      // Estimate signed horizontal curvature for guardrail and chevron sign placement
      let curvature = 0;
      if (i > 1 && i < rawPoints.length - 2) {
        const tPrev = new THREE.Vector3().subVectors(p, rawPoints[i - 2]).normalize();
        const tNext = new THREE.Vector3().subVectors(rawPoints[i + 2], p).normalize();
        curvature = tPrev.x * tNext.z - tPrev.z * tNext.x;
      }

      this.samples.push({
        index: i,
        point: p,
        tangent,
        right,
        up,
        s: cumulativeS,
        curvature,
      });
    }

    this.totalLength = cumulativeS;

    // Raise roadRibbon +0.08m above the roadbed so terrain never clips through
    const halfW = this.roadWidth * 0.5;
    const fullHalfW = halfW + this.shoulderWidth;

    const roadGeo = this.buildRibbonGeometry(halfW, 0.08, 10);
    const roadMat = createWetAsphaltMaterial();
    this.mesh = new THREE.Mesh(roadGeo, roadMat);
    this.mesh.receiveShadow = true;

    // Gravel/concrete shoulder & embankment ribbon beneath road
    const shoulderGeo = this.buildRibbonGeometry(fullHalfW, 0.01, 10);
    const shoulderMat = new THREE.MeshStandardMaterial({
      color: 0x242623,
      roughness: 0.95,
      metalness: 0.02,
    });
    this.shoulderMesh = new THREE.Mesh(shoulderGeo, shoulderMat);
    this.shoulderMesh.receiveShadow = true;
  }

  private buildRibbonGeometry(halfWidth: number, yOffset: number, metersPerTile: number): THREE.BufferGeometry {
    const count = this.samples.length;
    const positions = new Float32Array(count * 2 * 3);
    const normals = new Float32Array(count * 2 * 3);
    const uvs = new Float32Array(count * 2 * 2);
    const indices: number[] = [];

    for (let i = 0; i < count; i++) {
      const s = this.samples[i];
      const leftPos = s.point.clone().addScaledVector(s.right, -halfWidth);
      const rightPos = s.point.clone().addScaledVector(s.right, halfWidth);
      leftPos.y += yOffset;
      rightPos.y += yOffset;

      const vIdx = i * 2;
      positions[vIdx * 3] = leftPos.x;
      positions[vIdx * 3 + 1] = leftPos.y;
      positions[vIdx * 3 + 2] = leftPos.z;

      positions[(vIdx + 1) * 3] = rightPos.x;
      positions[(vIdx + 1) * 3 + 1] = rightPos.y;
      positions[(vIdx + 1) * 3 + 2] = rightPos.z;

      normals[vIdx * 3] = s.up.x;
      normals[vIdx * 3 + 1] = s.up.y;
      normals[vIdx * 3 + 2] = s.up.z;

      normals[(vIdx + 1) * 3] = s.up.x;
      normals[(vIdx + 1) * 3 + 1] = s.up.y;
      normals[(vIdx + 1) * 3 + 2] = s.up.z;

      const vCoord = s.s / metersPerTile;
      uvs[vIdx * 2] = 0;
      uvs[vIdx * 2 + 1] = vCoord;
      uvs[(vIdx + 1) * 2] = 1;
      uvs[(vIdx + 1) * 2 + 1] = vCoord;

      if (i < count - 1) {
        const a = vIdx;
        const b = vIdx + 1;
        const c = vIdx + 2;
        const d = vIdx + 3;
        indices.push(a, b, c);
        indices.push(b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  /**
   * Returns the closest road sample and horizontal distance to (x, z) for terrain carving & prop placement.
   */
  public getClosestRoadPoint(x: number, z: number): { sample: RoadSample; dist: number; side: number } {
    let bestIdx = 0;
    let bestDistSq = Infinity;

    // Coarse pass (step 8) then fine local refinement
    for (let i = 0; i < this.samples.length; i += 8) {
      const p = this.samples[i].point;
      const dx = x - p.x;
      const dz = z - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }

    const start = Math.max(0, bestIdx - 10);
    const end = Math.min(this.samples.length - 1, bestIdx + 10);
    for (let i = start; i <= end; i++) {
      const p = this.samples[i].point;
      const dx = x - p.x;
      const dz = z - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }

    const sample = this.samples[bestIdx];
    const side = (x - sample.point.x) * sample.right.x + (z - sample.point.z) * sample.right.z;
    return { sample, dist: Math.sqrt(bestDistSq), side };
  }

  /**
   * Finds the closest road sample to a world position using an optional hint index for O(1) tracking.
   */
  public findClosestSample(pos: THREE.Vector3, hintIndex?: number): RoadQueryResult {
    let bestIdx = 0;
    let bestDistSq = Infinity;

    if (hintIndex !== undefined) {
      const start = Math.max(0, hintIndex - 35);
      const end = Math.min(this.samples.length - 1, hintIndex + 45);
      for (let i = start; i <= end; i++) {
        const p = this.samples[i].point;
        const dx = pos.x - p.x;
        const dz = pos.z - p.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
    }

    // Fallback to full scan if no hint or far from hint
    if (hintIndex === undefined || bestDistSq > 900) {
      bestDistSq = Infinity;
      for (let i = 0; i < this.samples.length; i++) {
        const p = this.samples[i].point;
        const dx = pos.x - p.x;
        const dz = pos.z - p.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
    }

    const sample = this.samples[bestIdx];
    const deltaX = pos.x - sample.point.x;
    const deltaZ = pos.z - sample.point.z;
    const lateralOffset = deltaX * sample.right.x + deltaZ * sample.right.z;

    // Interpolate height smoothly along tangent + 0.08m road ribbon elevation
    const forwardOffset = deltaX * sample.tangent.x + deltaZ * sample.tangent.z;
    const heightAtCar = sample.point.y + 0.08 + forwardOffset * sample.tangent.y;

    return {
      index: bestIdx,
      sample,
      lateralOffset,
      heightAtCar,
    };
  }
}
