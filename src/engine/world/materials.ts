// 世界共用的材质。贴地图层（公园、水面、道路）和地面几乎共面，用材质的深度偏移（polygonOffset）
// 决定谁在上面：偏移按深度缓冲精度计算，远处也不会闪烁，WebGPU 和 WebGL 2 回退都支持
import * as THREE from 'three/webgpu'
import { abs, attribute, color, dot, float, floor, fract, mix, normalWorld, positionWorld, reflector, sin, smoothstep, step, texture, time, uniform, vec2, vec3 } from 'three/tsl'

/** 昼夜参数（sky/Sky.ts 每帧写入）：night 0 白天–1 夜晚；lights 景观灯亮度 0–1 */
export const SKY_UNIFORMS = { night: uniform(0), lights: uniform(0) }

export const WORLD_COLORS = {
  ground: 0xc4bca8,
  water: { deep: 0x3f7cab, light: 0x8cc0e0 },
  // 公园里常套着草坪、花园，几个面重叠又共面：颜色一致才不会在远处出现条纹闪烁
  parks: { park: 0x7fb069, garden: 0x7fb069, grass: 0x7fb069, forest: 0x6aa25a } as Record<string, number>,
  park: 0x7fb069
}

export interface WorldMaterials {
  ground: THREE.MeshLambertMaterial
  parks: THREE.MeshLambertMaterial
  water: THREE.MeshPhongNodeMaterial
  roads: THREE.MeshLambertMaterial
  elevated: THREE.MeshLambertMaterial
  /** 景点的灯光部件：白天是普通颜色，景观灯时段发光 */
  lights: THREE.MeshLambertNodeMaterial
  /** 建筑和行道树（顶点颜色，墙面画窗户） */
  buildings: THREE.MeshLambertNodeMaterial
  /** 玻璃幕墙（高光，横向分层） */
  glass: THREE.MeshPhongNodeMaterial
  /** 水面倒影开关（高画质）；开启时多渲染一遍场景 */
  setReflection(on: boolean, scene: THREE.Scene): void
  dispose(): void
}

// 自发光：NodeMaterial 基类运行时都支持 emissiveNode，类型声明只写在 MeshStandardNodeMaterial 上
const setEmissive = (m: THREE.NodeMaterial, node: THREE.Node) => Object.assign(m, { emissiveNode: node })

const overlay = (factor: number, units: number) => ({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: factor, polygonOffsetUnits: units })

/** 生成 128×128 可无缝平铺的值噪声贴图：替代每像素两次 3D mx_noise_float，大幅降低移动端水面片元着色开销 */
function createWaterNoiseTexture(): THREE.DataTexture {
  const N = 128
  const grid = 16
  const cell = N / grid
  const lattice = new Float32Array(grid * grid)
  let s = 1337
  for (let i = 0; i < lattice.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    lattice[i] = s / 4294967296
  }
  const sample = (x: number, y: number, freq: number) => {
    const gx = (x / cell) * freq
    const gy = (y / cell) * freq
    const x0 = Math.floor(gx) & (grid - 1)
    const y0 = Math.floor(gy) & (grid - 1)
    const x1 = (x0 + 1) & (grid - 1)
    const y1 = (y0 + 1) & (grid - 1)
    const fx = gx - Math.floor(gx)
    const fy = gy - Math.floor(gy)
    const ux = fx * fx * (3 - 2 * fx)
    const uy = fy * fy * (3 - 2 * fy)
    const a = lattice[y0 * grid + x0]!
    const b = lattice[y0 * grid + x1]!
    const c = lattice[y1 * grid + x0]!
    const d = lattice[y1 * grid + x1]!
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
  }
  const data = new Uint8Array(N * N * 4)
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const v = sample(x, y, 1) * 0.65 + sample(x, y, 2) * 0.35
      const b = Math.max(0, Math.min(255, Math.round(v * 255)))
      const o = (y * N + x) * 4
      data[o] = data[o + 1] = data[o + 2] = b
      data[o + 3] = 255
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

export function createWorldMaterials(): WorldMaterials {
  const ground = new THREE.MeshLambertMaterial({ color: WORLD_COLORS.ground })
  const parks = new THREE.MeshLambertMaterial(overlay(-1, -2))
  const roads = new THREE.MeshLambertMaterial(overlay(-2, -6))
  const elevated = new THREE.MeshLambertMaterial({ vertexColors: true })

  // 窗户：不用贴图，按世界坐标在墙面上画窗格。层高 1.2 格（约 3 米），横向每 2 格一扇；
  // 顶点属性 win 控制强度（屋顶构件、树、围墙为 0）
  const win = attribute<'float'>('win')
  const wall = float(1).sub(step(0.5, abs(normalWorld.y)))
  const along = mix(positionWorld.x, positionWorld.z, step(0.5, abs(normalWorld.x)))
  const fy = fract(positionWorld.y.div(1.2))
  const fx = fract(along.div(2))
  const pane = step(0.32, fy).mul(step(fy, 0.8)).mul(step(0.25, fx)).mul(step(fx, 0.75))
  const buildings = new THREE.MeshLambertNodeMaterial({ vertexColors: true })
  buildings.colorNode = vec3(mix(float(1), float(0.55), pane.mul(wall).mul(win)))
  // 夜里约一半的窗户亮暖黄灯：按窗格坐标取伪随机数决定亮不亮
  const cell = vec2(floor(along.div(2)), floor(positionWorld.y.div(1.2)).add(floor(positionWorld.x.add(positionWorld.z).div(97))))
  const rnd = fract(sin(dot(cell, vec2(12.9898, 78.233))).mul(43758.5453))
  const lit = pane.mul(wall).mul(win).mul(step(0.45, rnd)).mul(SKY_UNIFORMS.night)
  setEmissive(buildings, color(0xffcf7a).mul(lit).mul(0.9))
  const lights = new THREE.MeshLambertNodeMaterial({ vertexColors: true })
  setEmissive(lights, attribute<'vec3'>('color').mul(SKY_UNIFORMS.lights.mul(1.6)))
  // 玻璃幕墙：每层一道浅色的层间带
  const glass = new THREE.MeshPhongNodeMaterial({ vertexColors: true, shininess: 70, specular: new THREE.Color(0xb8c8d8) })
  glass.colorNode = vec3(mix(float(1), float(1.35), step(0.84, fy).mul(wall).mul(win)))
  setEmissive(glass, color(0xdff0ff).mul(step(0.3, fy).mul(step(fy, 0.8)).mul(wall).mul(win).mul(step(0.4, rnd)).mul(SKY_UNIFORMS.night).mul(0.6)))

  // 水面：两层不同尺度的无缝噪声贴图缓慢滚动，替代每像素两次 3D 噪声，保持波光质感
  const waterNoise = createWaterNoiseTexture()
  const water = new THREE.MeshPhongNodeMaterial({ shininess: 90, specular: new THREE.Color(0x9fb4c8), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 })
  const p = positionWorld.xz
  const n1 = texture(waterNoise, p.mul(0.0045).add(vec2(time.mul(0.012), time.mul(0.007)))).r
  const n2 = texture(waterNoise, p.mul(0.014).add(vec2(time.mul(-0.02), time.mul(0.015)))).r
  const n = n1.add(n2.mul(0.5))
  const base = mix(color(WORLD_COLORS.water.deep), color(WORLD_COLORS.water.light), smoothstep(0.25, 1.25, n).mul(0.55))
  water.colorNode = base

  let mirror: ReturnType<typeof reflector> | null = null
  return {
    ground,
    parks,
    water,
    roads,
    elevated,
    lights,
    buildings,
    glass,
    setReflection(on, scene) {
      if (on && !mirror) {
        // 倒影只在高画质开启：水面都在 y = 0 的同一平面上，所有分块共用一个反射节点；0.35 倍率显著降低二次渲染填充开销
        mirror = reflector({ resolutionScale: 0.35 })
        mirror.target.rotateX(-Math.PI / 2)
        scene.add(mirror.target)
        water.colorNode = mix(base, mirror.rgb, 0.35)
      } else if (!on && mirror) {
        mirror.target.removeFromParent()
        mirror.dispose()
        mirror = null
        water.colorNode = base
      }
      water.needsUpdate = true
    },
    dispose() {
      mirror?.dispose()
      waterNoise.dispose()
      for (const m of [ground, parks, water, roads, elevated, lights, buildings, glass]) m.dispose()
    }
  }
}
