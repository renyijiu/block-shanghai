// 站内场景（docs/04 第 7 节）：站厅、站台（地下 / 高架 × 岛式 / 侧式）、车厢、换乘通道。
// 每个场景是独立的 THREE.Scene，有自己的碰撞世界和交互点；换场景时整个销毁重建（几百个方块，很快）
import * as THREE from 'three/webgpu'
import { Builder } from '../build/Builder.ts'
import { GeoBuilder, rgb } from '../build/geometry.ts'
import { disposeObjectMeshes, toBufferGeometry, toMesh } from '../build/mesh.ts'
import { mulberry32, type Rng } from '../build/random.ts'
import { CollisionWorld } from '../geo/CollisionWorld.ts'
import type { MetroLine, PlatformType, Structure } from '../metro/data.ts'
import { carGeometry, TRAIN } from '../metro/trains.ts'
import { InteractRegistry, type InteractPoint } from '../world/interact.ts'
import type { Lot } from '../world/lots.ts'
import { addPerson } from './people.ts'
import { fit, FONT, Screen, textSign } from './signs.ts'
import { nextCall, type Crowd, type PlatformSide, type TrainCall } from './trip.ts'
import * as i18n from '../../i18n/core.ts'

const towardOf = (s: { toward: string; towardEn: string }) => (i18n.isEn ? s.towardEn : s.toward)
const hex = (c: string) => Number.parseInt(c.slice(1), 16)

const W0 = { windows: 0 } as const
const DECOR = { collide: false, windows: 0 } as const
const GLASS = { windows: 0, collide: false, glass: true } as const
const CEIL = { collide: 'camera' as const, windows: 0, bottom: true }
const CROWD_HALL = { full: 26, busy: 16, normal: 8, sparse: 2 } as const
const CROWD_PLAT = { full: 30, busy: 18, normal: 9, sparse: 2 } as const

export interface InteriorMaterials {
  solid: THREE.MeshLambertMaterial
  /** 不受光照的发光件：灯带、指示灯 */
  glow: THREE.MeshBasicMaterial
  glass: THREE.MeshLambertMaterial
  dispose(): void
}

export function createInteriorMaterials(): InteriorMaterials {
  const solid = new THREE.MeshLambertMaterial({ vertexColors: true })
  const glow = new THREE.MeshBasicMaterial({ vertexColors: true })
  const glass = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.3, depthWrite: false })
  return { solid, glow, glass, dispose: () => [solid, glow, glass].forEach((m) => m.dispose()) }
}

/** 玩家出生点：位置和朝向（Player.facing 的约定：0 朝北 -z，π 朝南 +z） */
export interface Spawn {
  x: number
  z: number
  facing: number
}

export const FACE = { north: 0, south: Math.PI, west: Math.PI / 2, east: -Math.PI / 2 }

/** 发光的方块（带底面，挂在天花板上也看得见） */
function glowBox(g: GeoBuilder, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: number) {
  const col = rgb(c)
  g.box(x0, y0, z0, x1, y1, z1, col)
  g.bottom(x0, y0, z0, x1, z1, col)
}

/** 区间 [a, b] 去掉 centers ± halfGap 后留下的连续段 */
function gapsBetween(a: number, b: number, centers: readonly number[], halfGap: number, minLen = 0.05): [number, number][] {
  const out: [number, number][] = []
  let cur = a
  for (const c of centers) {
    const end = Math.min(b, c - halfGap)
    if (end - cur > minLen) out.push([cur, end])
    cur = Math.max(cur, c + halfGap)
  }
  if (b - cur > minLen) out.push([cur, b])
  return out
}

/** 四面围墙 + 天花板 */
function encloseRoom(b: Builder, w: number, d: number, h: number, wall: number, thick: number, ceilThick: number) {
  b.box(-w - thick, 0, -d - thick, w + thick, h, -d, wall, W0)
  b.box(-w - thick, 0, d, w + thick, h, d + thick, wall, W0)
  b.box(-w - thick, 0, -d, -w, h, d, wall, W0)
  b.box(w, 0, -d, w + thick, h, d, wall, W0)
  b.box(-w, h, -d, w, h + ceilThick, d, 0xe8e5de, CEIL)
}

/** 扶梯 / 楼梯口：深色坑面 + 三面栏杆 */
function stairWell(b: Builder, x: number, hw: number, z0: number, z1: number) {
  b.box(x - hw, 0, z0, x + hw, 0.02, z1, 0x30343a, DECOR)
  b.box(x - hw - 0.2, 0, z0 - 0.2, x - hw, 1.1, z1, 0xb9bec4, W0)
  b.box(x + hw, 0, z0 - 0.2, x + hw + 0.2, 1.1, z1, 0xb9bec4, W0)
  b.box(x - hw - 0.2, 0, z0 - 0.2, x + hw + 0.2, 1.1, z0, 0xd8e8f0, { ...W0, glass: true })
}

/** 双语指示牌快捷构造 */
function sign(zh: string, en: string, w: number, h: number, accent?: string, bg = '#1f2a36', zhSize = 0.5, enColor = '#e6ebf0') {
  return textSign([{ text: zh, size: zhSize, bold: true }, { text: en, size: 0.32, color: enColor }], w, h, bg, accent)
}

export class InteriorScene {
  readonly scene = new THREE.Scene()
  readonly collision = new CollisionWorld()
  readonly interact = new InteractRegistry()
  readonly spawns = new Map<string, Spawn>()
  /** 能走的范围 */
  bounds: Lot = { x0: -1, z0: -1, x1: 1, z1: 1 }
  protected readonly screens: Screen[] = []
  protected readonly sharedGeos = new Set<THREE.BufferGeometry>()
  protected readonly mats: InteriorMaterials
  protected readonly rng: Rng

  constructor(mats: InteriorMaterials, background: number, seed: number, light = 1) {
    this.mats = mats
    this.rng = mulberry32(seed)
    this.scene.background = new THREE.Color(background)
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a8a, 1.7 * light))
    const d = new THREE.DirectionalLight(0xffffff, 0.8 * light)
    d.position.set(3, 10, 5)
    this.scene.add(d)
  }

  protected add(b: Builder, glow?: GeoBuilder, parent: THREE.Object3D = this.scene) {
    const built = b.build()
    for (const m of [toMesh(built.solid, this.mats.solid), toMesh(built.glass, this.mats.glass), toMesh(glow?.build() ?? null, this.mats.glow)]) if (m) parent.add(m)
    this.collision.add('static', built.colliders)
  }

  protected addGeo(g: GeoBuilder, mat: THREE.Material = this.mats.solid, parent: THREE.Object3D = this.scene) {
    const m = toMesh(g.build(), mat)
    if (m) parent.add(m)
    return m
  }

  /** 创建一份可跨多扇门复用的几何体并登记释放 */
  protected sharedGeo(g: GeoBuilder) {
    const geo = toBufferGeometry(g.build()!)
    this.sharedGeos.add(geo)
    return geo
  }

  protected place(s: Screen, x: number, y: number, z: number, rotY: number, parent: THREE.Object3D = this.scene) {
    s.mesh.position.set(x, y, z)
    s.mesh.rotation.y = rotY
    parent.add(s.mesh)
    this.screens.push(s)
    return s
  }

  protected point(p: Omit<InteractPoint, 'kind'>, owner = 'static') {
    this.interact.add(owner, [{ ...p, kind: 'interior' }])
  }

  update(_dt: number, _t: number) {}

  dispose() {
    const screenMeshes = new Set(this.screens.map((s) => s.mesh))
    disposeObjectMeshes(this.scene, (m) => screenMeshes.has(m) || this.sharedGeos.has(m.geometry))
    for (const g of this.sharedGeos) g.dispose()
    for (const s of this.screens) s.dispose()
  }
}

// ---------------------------------------------------------------- 站厅

export interface HallExit {
  entrance: number
  ref: string
  dir: string
  angle: number
}

export interface HallInfo {
  name: string
  nameEn: string
  lines: { line: MetroLine; sides: PlatformSide[] }[]
  exits: HallExit[]
  crowd: Crowd
}

const HALL = { x: 30, z: 14, h: 5 }

/** 站厅：南半边是非付费区（出口、售票机），中间一排闸机，北半边付费区（下到各线站台） */
export class HallScene extends InteriorScene {
  constructor(mats: InteriorMaterials, info: HallInfo, seed: number) {
    super(mats, 0x2a2d31, seed)
    const b = new Builder()
    const glow = new GeoBuilder()
    const { x: W, z: D, h: H } = HALL
    this.bounds = { x0: -W + 0.4, z0: -D + 0.4, x1: W - 0.4, z1: D - 0.4 }
    b.box(-W, -0.2, -D, W, 0, 0, 0x9a968e, DECOR)
    b.box(-W, -0.2, 0, W, 0, D, 0xb9b4a9, DECOR)
    encloseRoom(b, W, D, H, 0xdcd8cf, 0.4, 0.3)
    for (let z = -D + 2; z < D; z += 4) glowBox(glow, -W + 1, H - 0.08, z - 0.15, W - 1, H, z + 0.15, 0xfdf6e3)
    for (const x of [-20, -10, 10, 20]) for (const z of [-7, 7]) b.box(x - 0.45, 0, z - 0.45, x + 0.45, H, z + 0.45, 0xcfcac0, W0)

    // 闸机：两边栏杆 + 中间 7 台闸机
    b.box(-W, 0, -0.15, -9.5, 1.1, 0.15, 0x8f959c, W0)
    b.box(9.5, 0, -0.15, W, 1.1, 0.15, 0x8f959c, W0)
    for (let i = 0; i <= 6; i++) {
      const x = -9 + i * 3
      b.box(x - 0.2, 0, -0.9, x + 0.2, 1.05, 0.9, 0xb7bcc2, DECOR)
      for (const s of [-1, 1]) glowBox(glow, x - 0.12, 1.05, s * 0.5 - 0.1, x + 0.12, 1.1, s * 0.5 + 0.1, 0x3ddc84)
      if (i < 6) b.box(x + 0.2, 0.55, -0.05, x + 2.8, 1.0, 0.05, 0xd8e8f0, GLASS)
    }
    b.colliders.push({ x0: -9.5, y0: 0, z0: -0.3, x1: 9.5, y1: 1.3, z1: 0.3 })
    this.point({ x: 0, z: -1.6, r: 5, label: i18n.tr('刷卡进站（交通卡）'), action: '进站', go: 'gate:in' })
    this.point({ x: 0, z: 1.6, r: 5, label: i18n.tr('刷卡出站'), action: '出站', go: 'gate:out' })
    this.spawns.set('gate:in', { x: 0, z: 2.6, facing: FACE.north })
    this.spawns.set('gate:out', { x: 0, z: -2.6, facing: FACE.south })

    // 售票机和线路图
    for (let i = 0; i < 3; i++) {
      const x = -19 + i * 2
      b.box(x - 0.7, 0, -2.6, x + 0.7, 1.9, -1.8, 0x2f6fb0, W0)
      glowBox(glow, x - 0.45, 1.0, -2.65, x + 0.45, 1.6, -2.6, 0x9fd8ff)
    }
    this.place(sign('售票 · 线路图', 'Tickets · Metro Map', 6, 1, undefined, '#2f6fb0', 0.5, '#cfe3ff'), -17, 2.6, -1.75, 0)
    this.point({ x: -17, z: -4, r: 3.5, label: i18n.tr('线路图 · 快速到达'), action: '查看', go: 'map' })

    // 站名牌
    const nameSign = () => sign(info.name, info.nameEn, 9, 1.8, '#c8282a', '#1f2a36', 0.55, '#cfd6de')
    this.place(nameSign(), 0, 3.6, -D + 0.05, 0)
    this.place(nameSign(), -W + 0.05, 3.4, 7, Math.PI / 2)
    this.place(nameSign(), W - 0.05, 3.4, 7, -Math.PI / 2)

    // 出口：按方位分到最近槽位
    const slots = [
      ...[-24, -14, -4, 6, 16, 26].map((x) => ({ x, z: -D, nx: 0, nz: 1 })),
      ...[-9.5, -4].map((z) => ({ x: -W, z, nx: 1, nz: 0 })),
      ...[-9.5, -4].map((z) => ({ x: W, z, nx: -1, nz: 0 }))
    ]
    const used = new Set<number>()
    for (const e of info.exits.slice(0, slots.length)) {
      let best = -1
      let bestD = Infinity
      slots.forEach((s, i) => {
        if (used.has(i)) return
        const sa = Math.atan2(s.z + 6, s.x)
        const d = Math.abs(Math.atan2(Math.sin(sa - e.angle), Math.cos(sa - e.angle)))
        if (d < bestD) { bestD = d; best = i }
      })
      used.add(best)
      this.exitStairs(b, glow, slots[best]!, e)
    }

    // 付费区北墙：各线下站台的扶梯口
    const n = info.lines.length
    info.lines.forEach(({ line, sides }, k) => {
      const x = (k - (n - 1) / 2) * 13
      stairWell(b, x, 2.5, 9.5, D)
      for (const s of [-1.2, 1.2]) b.box(x + s - 0.5, -0.6, 10, x + s + 0.5, 0.05, D, 0x6b7077, DECOR)
      const toward = sides.map((s) => s.toward).join(' · ')
      this.place(sign(`${line.name} 站台 ↓`, toward ? `往 ${toward}` : line.nameEn, 6, 1.4, line.color, '#1f2a36', 0.45), x, 3.2, D - 0.05, Math.PI)
      b.orientedBox(x / 2, 5, Math.atan2(8, x), Math.hypot(x, 8), 0.5, 0, 0.02, hex(line.color), DECOR)
      this.point({ x, z: 8.2, r: 3.2, label: i18n.tr('去站台 · {line}', { line: i18n.nameOf(line) }), action: '下楼', go: `platform:${line.id}` })
      this.spawns.set(`platform:${line.id}`, { x, z: 7, facing: FACE.south })
    })

    const pg = new GeoBuilder()
    for (let i = 0; i < CROWD_HALL[info.crowd]; i++) {
      const x = -26 + this.rng() * 52
      const z = -12 + this.rng() * 24
      if (Math.abs(z) >= 1.5 && Math.abs(x) >= 3) addPerson(pg, x, z, this.rng() * Math.PI * 2, false, this.rng)
    }
    this.addGeo(pg)
    this.add(b, glow)
  }

  private exitStairs(b: Builder, glow: GeoBuilder, s: { x: number; z: number; nx: number; nz: number }, e: HallExit) {
    const steps = 7
    const depth = 5
    const exitLabel = i18n.tr('出站 · {exit}（{dir}）', { exit: e.ref ? i18n.tr('{ref} 号口', { ref: e.ref }) : i18n.tr('出口'), dir: i18n.tr(e.dir) })
    const exitSign = textSign([{ text: `${e.ref ? `${e.ref} 号口` : '出口'} · ${e.dir}`, size: 0.5, bold: true, color: '#ffd23a' }, { text: e.ref ? `Exit ${e.ref}` : 'Exit', size: 0.32, color: '#ffe9a8' }], 4, 1.1, '#1b1d20')
    if (s.nz) {
      for (let i = 0; i < steps; i++) b.box(s.x - 2, 0, s.z + depth - ((i + 1) * depth) / steps, s.x + 2, (i + 1) * 0.42, s.z + depth - (i * depth) / steps, 0xa8a49b, W0)
      for (const dx of [-2.3, 2]) b.box(s.x + dx, 0, s.z, s.x + dx + 0.3, 3.4, s.z + depth, 0xc9c4ba, W0)
      b.box(s.x - 2, 3, s.z + 0.05, s.x + 2, HALL.h, s.z + 0.3, 0x15181c, DECOR)
      this.place(exitSign, s.x, 4.2, s.z + depth + 0.1, 0)
      this.point({ x: s.x, z: s.z + depth + 1.5, r: 3.2, label: exitLabel, action: '出站', go: `exit:${e.entrance}` })
      this.spawns.set(`exit:${e.entrance}`, { x: s.x, z: s.z + depth + 2.5, facing: FACE.south })
    } else {
      const x0 = s.nx > 0 ? s.x : s.x - depth
      for (let i = 0; i < steps; i++) {
        const a = s.nx > 0 ? s.x + depth - ((i + 1) * depth) / steps : s.x - depth + (i * depth) / steps
        b.box(a, 0, s.z - 2, a + depth / steps, (i + 1) * 0.42, s.z + 2, 0xa8a49b, W0)
      }
      for (const dz of [-2.3, 2]) b.box(x0, 0, s.z + dz, x0 + depth, 3.4, s.z + dz + 0.3, 0xc9c4ba, W0)
      const front = s.x + s.nx * depth
      this.place(exitSign, front + s.nx * 0.1, 4.2, s.z, s.nx > 0 ? Math.PI / 2 : -Math.PI / 2)
      this.point({ x: front + s.nx * 1.5, z: s.z, r: 3.2, label: exitLabel, action: '出站', go: `exit:${e.entrance}` })
      this.spawns.set(`exit:${e.entrance}`, { x: front + s.nx * 2.5, z: s.z, facing: s.nx > 0 ? FACE.east : FACE.west })
    }
    glowBox(glow, s.x - 1.5, HALL.h - 0.1, s.z - 0.2, s.x + 1.5, HALL.h, s.z + 0.2, 0xffe08a)
  }
}

// ---------------------------------------------------------------- 站台

export interface PlatformInfo {
  name: string
  nameEn: string
  line: MetroLine
  structure: Structure
  type: PlatformType
  sides: PlatformSide[]
  transfers: MetroLine[]
  crowd: Crowd
  sky: number
}

export const DOOR_Z = [-15, 0, 15].flatMap((c) => [c - 4.5, c, c + 4.5])
const PLAT_LEN = 28
const ARRIVE_S = 3
const OPEN_S = 8
const LEAVE_S = 3.5

interface SideTrain {
  group: THREE.Group
  state: 'away' | 'arriving' | 'open' | 'leaving'
  timer: number
  call: TrainCall | null
  after: number
  dir: number
  doors: THREE.Mesh[]
  screen: Screen
}

/** 站台：地下全高屏蔽门 / 高架半高屏蔽门 × 岛式 / 侧式 */
export class PlatformScene extends InteriorScene {
  readonly info: PlatformInfo
  readonly trackX: number[]
  readonly edgeX: number[]
  private readonly trains: SideTrain[] = []
  private readonly glassDoors: { mesh: THREE.Mesh; side: number; base: number; open: number }[] = []

  constructor(mats: InteriorMaterials, info: PlatformInfo, seed: number, arrived?: { side: number; call: TrainCall; t: number }) {
    const under = info.structure === 'tunnel'
    super(mats, under ? 0x1c1f24 : info.sky, seed, under ? 1 : 1.15)
    this.info = info
    const island = info.type === 'island'
    this.trackX = island ? [-6.3, 6.3] : [-2.1, 2.1]
    this.edgeX = island ? [-4, 4] : [-4.2, 4.2]
    const b = new Builder()
    const glow = new GeoBuilder()
    const color = hex(info.line.color)
    const L = PLAT_LEN
    const endZ = island ? L + 2 : L + 8

    // 站台面与轨道
    if (island) {
      b.box(-4, -0.2, -L - 2, 4, 0, endZ, 0xb7b2a8, DECOR)
      this.bounds = { x0: -3.6, z0: -L - 1.6, x1: 3.6, z1: endZ - 0.4 }
    } else {
      for (const s of [-1, 1]) b.box(s > 0 ? 4.2 : -10, -0.2, -L - 2, s > 0 ? 10 : -4.2, 0, L + 2, 0xb7b2a8, DECOR)
      b.box(-10, -0.2, L + 2, 10, 0, endZ, 0xb7b2a8, DECOR)
      b.box(-4.2, -1.2, L + 1.5, 4.2, 0, L + 2, 0x6b6f75, W0)
      this.bounds = { x0: -9.6, z0: -L - 1.6, x1: 9.6, z1: endZ - 0.4 }
      b.colliders.push({ x0: -4.2, y0: 0, z0: -L - 2, x1: 4.2, y1: 3, z1: L + 2 })
    }
    for (const e of this.edgeX) b.box(e - 0.35 * Math.sign(e), 0, -L, e - 0.15 * Math.sign(e), 0.02, L, 0xe8c330, DECOR)
    for (const x of this.trackX) {
      b.box(x - 2.1, -1.3, -L - 60, x + 2.1, -1.2, L + 60, 0x3a3c40, DECOR)
      for (const r of [-0.75, 0.75]) b.box(x + r - 0.08, -1.2, -L - 60, x + r + 0.08, -1.05, L + 60, 0x9aa0a6, DECOR)
    }

    // 屏蔽门（共享单份滑动门几何体，免去 36 份重复缓冲）
    const doorH = under ? 2.4 : 1.6
    const panelGeo = this.sharedGeo((() => { const g = new GeoBuilder(); g.box(-0.04, 0, -0.38, 0.04, doorH, 0.38, rgb(0xd8e8f0)); return g })())
    const fixedSpans = gapsBetween(-L, L, DOOR_Z, 0.8)
    this.edgeX.forEach((e, side) => {
      b.colliders.push({ x0: e - 0.1, y0: 0, z0: -L, x1: e + 0.1, y1: 3, z1: L })
      for (const [z0, z1] of fixedSpans) {
        b.box(e - 0.05, 0, z0, e + 0.05, doorH, z1, 0xd8e8f0, GLASS)
        b.box(e - 0.08, 0, z0, e + 0.08, doorH, z0 + 0.12, 0x9aa0a6, DECOR)
      }
      if (under) {
        b.box(e - 0.12, doorH, -L, e + 0.12, 3.1, L, 0x2a2e33, { ...DECOR, bottom: true })
        b.box(e - 0.13 * Math.sign(e) - 0.01, doorH + 0.25, -L, e - 0.13 * Math.sign(e) + 0.01, doorH + 0.4, L, color, DECOR)
      }
      for (const d of DOOR_Z) {
        for (const half of [-1, 1]) {
          const m = new THREE.Mesh(panelGeo, this.mats.glass)
          m.position.set(e, 0, d + half * 0.4)
          this.scene.add(m)
          this.glassDoors.push({ mesh: m, side, base: d + half * 0.4, open: half * 0.75 })
        }
        glowBox(glow, e - 0.13, doorH - 0.12, d - 0.1, e + 0.13, doorH - 0.02, d + 0.1, 0x3ddc84)
      }
    })

    // 墙、天花板 / 高架雨棚和远处轮廓
    const outer = island ? 9 : 10.4
    const nameBoard = () => sign(info.name, info.nameEn, 4.2, 1.2, info.line.color, '#1f2a36', 0.56, '#cfd6de')
    if (under) {
      for (const s of [-1, 1]) b.box(s > 0 ? outer : -outer - 0.4, -1.3, -L - 2, s > 0 ? outer + 0.4 : -outer, 4.6, endZ, 0xd2cdc3, W0)
      b.box(-outer, 4.4, -L - 2, outer, 4.7, endZ, 0xe8e5de, CEIL)
      b.box(-outer, -1.3, -L - 2.4, outer, 4.6, -L - 2, 0xd2cdc3, W0)
      b.box(-outer, 0, endZ, outer, 4.6, endZ + 0.4, 0xd2cdc3, W0)
      for (let z = -L; z <= L; z += 3) {
        glowBox(glow, -3, 4.3, z - 0.12, 3, 4.4, z + 0.12, 0xfdf6e3)
        if (!island) for (const s of [-1, 1]) glowBox(glow, s * 7 - 1.5, 4.3, z - 0.12, s * 7 + 1.5, 4.4, z + 0.12, 0xfdf6e3)
      }
      if (island) {
        for (const s of [-1, 1])
          for (let z = -L + 6; z < L; z += 14) {
            this.place(nameBoard(), s * (outer - 0.02), 2.2, z, s > 0 ? -Math.PI / 2 : Math.PI / 2)
            glowBox(glow, s * (outer - 0.05) - 0.03, 1.2, z + 4, s * (outer - 0.05) + 0.03, 3, z + 7.5, [0xf28c28, 0x3a9ad9, 0xd94c7a, 0x5bb36b][Math.floor(this.rng() * 4)]!)
          }
      }
    } else {
      for (const [a, c] of island ? [[-4.6, 4.6]] : [[-10.6, -3.8], [3.8, 10.6]]) {
        const mid = (a! + c!) / 2
        b.box(a!, 4.2, -L - 2, c!, 4.45, endZ, 0xeef0f2, { ...DECOR, bottom: true })
        for (let z = -L; z <= L; z += 3) glowBox(glow, mid - 1, 4.1, z - 0.1, mid + 1, 4.2, z + 0.1, 0xfdf6e3)
        for (let z = -L; z <= L; z += 8) b.box(mid - 0.2, 0, z - 0.2, mid + 0.2, 4.2, z + 0.2, 0xb9bec4, W0)
      }
      if (!island) for (const s of [-1, 1]) b.box(s > 0 ? 10 : -10.3, 0, -L - 2, s > 0 ? 10.3 : -10, 1.2, endZ, 0xb9bec4, W0)
      b.box(-400, -9.3, -400, 400, -9.1, 400, 0x8f9a7c, DECOR)
      for (let i = 0; i < 90; i++) {
        const a = this.rng() * Math.PI * 2
        const r = 60 + this.rng() * 200
        const w = 8 + this.rng() * 16
        const h = 6 + this.rng() * (r > 150 ? 70 : 30)
        b.box(Math.cos(a) * r - w / 2, -9.1, Math.sin(a) * r - w / 2, Math.cos(a) * r + w / 2, -9.1 + h, Math.sin(a) * r + w / 2, [0xbfb6a6, 0xa9b4bf, 0xc9c1b3, 0x8e9aa6][i % 4]!, DECOR)
      }
      b.box(-outer - 0.5, -1.6, -L - 60, outer + 0.5, -1.3, L + 60, 0xaaa59c, DECOR)
      for (let z = -L - 60; z <= L + 60; z += 12) b.box(-2, -9.1, z - 0.8, 2, -1.6, z + 0.8, 0xaaa59c, DECOR)
      const [nx, ny] = island ? [3.9, 3.3] : [10.35, 2.6]
      for (const s of [-1, 1]) for (let z = -L + 6; z < L; z += 14) this.place(nameBoard(), s * nx, ny, z, s > 0 ? -Math.PI / 2 : Math.PI / 2)
    }

    // 出站楼梯、换乘口、长椅与柱子
    const exitZ = island ? L - 2 : L + 6
    stairWell(b, 0, 2, exitZ - 1, exitZ + 2)
    this.place(sign('出站 · 换乘 ↑', 'Exit · Transfer', 4.4, 1.1), 0, 3.4, exitZ - 1.3, Math.PI)
    this.point({ x: 0, z: exitZ - 2.6, r: 3, label: i18n.tr('出站 · 去站厅'), action: '上楼', go: 'hall' })
    this.spawns.set('hall', { x: 0, z: exitZ - 3.5, facing: FACE.north })
    const tz = island ? -L + 2.5 : exitZ - 2.6
    info.transfers.forEach((t, i) => {
      const x = island ? (i - (info.transfers.length - 1) / 2) * 2.4 : (i % 2 ? 6.5 : -6.5)
      const z = island ? tz : tz - Math.floor(i / 2) * 3
      this.place(sign(`换乘 ${t.name}`, `Transfer to ${t.nameEn}`, 2.3, 0.8, t.color), x, 3.1, z + (island ? -1.2 : 1.2), island ? 0 : Math.PI)
      b.box(x - 0.9, 0, z + (island ? -1.6 : 1.4), x + 0.9, 0.02, z + (island ? -0.4 : 1.8), hex(t.color), DECOR)
      this.point({ x, z, r: 1.6, label: i18n.tr('换乘 {line}', { line: i18n.nameOf(t) }), action: '换乘', go: `transfer:${t.id}` })
      this.spawns.set(`transfer:${t.id}`, { x, z: z + (island ? 1.5 : -1.5), facing: island ? FACE.south : FACE.north })
    })
    if (island) {
      for (const z of [-12, 12]) b.box(-0.35, 0, z - 1.5, 0.35, 0.5, z + 1.5, 0x8a6a4a, W0)
      if (under) for (const z of [-20, -6, 6, 20]) b.box(-0.4, 0, z - 0.4, 0.4, 4.4, z + 0.4, 0xcfcac0, W0)
    }

    // 两侧列车、方向牌和倒计时屏（车门门洞复用同一份几何体）
    const openDoorGeo = this.sharedGeo((() => { const g = new GeoBuilder(); g.box(-0.05, 0.5, -0.65, 0.05, 3.2, 0.65, rgb(0x15181c)); return g })())
    const carGeos = (['head', 'middle', 'tail'] as const).map((k) => { const g = carGeometry(k, color); this.sharedGeos.add(g); return g })
    info.sides.forEach((side, i) => {
      const e = this.edgeX[i]!
      const inward = -Math.sign(e)
      const rot = inward > 0 ? Math.PI / 2 : -Math.PI / 2
      const screen = this.place(new Screen(3.2, 0.8), e + inward * 1.2, 3.3, 0, rot)
      for (const z of [-14, 14]) this.place(sign(`往 ${side.toward}`, `To ${side.towardEn}`, 3.2, 0.8, info.line.color, '#1f2a36', 0.48), e + inward * 0.5, under ? 3.5 : 2.6, z, rot)
      const group = new THREE.Group()
      const dir = i === 0 ? 1 : -1
      carGeos.forEach((geo, k) => {
        const car = new THREE.Mesh(geo, this.mats.solid)
        car.position.set(0, 0, -dir * k * (TRAIN.carLength + TRAIN.gap) + dir * 15)
        car.rotation.y = -Math.atan2(dir, 0)
        group.add(car)
      })
      const doors = DOOR_Z.map((d) => {
        const m = new THREE.Mesh(openDoorGeo, this.mats.solid)
        m.position.set(Math.sign(e - this.trackX[i]!) * (TRAIN.width / 2 + 0.03), 0, d)
        m.visible = false
        group.add(m)
        return m
      })
      group.position.set(this.trackX[i]!, -0.75, 0)
      group.visible = false
      this.scene.add(group)
      this.trains.push({ group, state: 'away', timer: 0, call: null, after: -Infinity, dir, doors, screen })
    })
    if (arrived) {
      const tr = this.trains[arrived.side]!
      tr.call = arrived.call
      tr.state = 'open'
      tr.timer = OPEN_S - 2.5
      tr.group.visible = true
      tr.group.position.z = 0
      this.setDoorsOpen(arrived.side, true)
      this.spawns.set('train', { x: this.edgeX[arrived.side]! - Math.sign(this.edgeX[arrived.side]!) * 1.6, z: DOOR_Z[4]! + 1.6, facing: FACE.south })
    }

    // 候车人群
    const pg = new GeoBuilder()
    const spawns = [...this.spawns.values()]
    for (let k = 0; k < CROWD_PLAT[info.crowd]; k++) {
      const e = this.edgeX[k % this.edgeX.length]!
      const x = e - Math.sign(e) * (0.9 + this.rng() * (island ? 2.4 : 4))
      const z = DOOR_Z[Math.floor(this.rng() * DOOR_Z.length)]! + (this.rng() - 0.5) * 2.5
      if (!spawns.some((s) => Math.hypot(s.x - x, s.z - z) < 1.8)) addPerson(pg, x, z, e < 0 ? Math.PI : 0, false, this.rng)
    }
    this.addGeo(pg)
    this.add(b, glow)
  }

  sideStatus(i: number, t: number) {
    const tr = this.trains[i]
    const side = this.info.sides[i]
    if (!tr || !side) return null
    const call = tr.call ?? nextCall(side, Math.max(t, tr.after))
    return { toward: side.toward, state: tr.state, minutes: call ? Math.max(0, Math.ceil((call.arrive - t) / 60)) : null, arrive: call?.arrive ?? null }
  }

  openSide(side?: number): { side: number; call: TrainCall } | null {
    const i = this.trains.findIndex((t, k) => (side === undefined || k === side) && t.state === 'open' && t.call)
    return i < 0 ? null : { side: i, call: this.trains[i]!.call! }
  }

  nearestSide(x: number) {
    let best = 0
    this.edgeX.forEach((e, i) => { if (Math.abs(e - x) < Math.abs(this.edgeX[best]! - x)) best = i })
    return Math.min(best, this.trains.length - 1)
  }

  private setDoorsOpen(side: number, open: boolean) {
    const tr = this.trains[side]!
    for (const d of tr.doors) d.visible = open
    this.interact.removeOwner(`doors:${side}`)
    if (open && tr.call) {
      const e = this.edgeX[side]!
      const s = this.info.sides[side]!
      this.interact.add(
        `doors:${side}`,
        DOOR_Z.map((z) => ({ x: e - Math.sign(e) * 0.9, z, r: 1.7, label: i18n.tr('上车 · {line} 往 {to}', { line: i18n.nameOf(this.info.line), to: towardOf(s) }), action: '上车', kind: 'interior' as const, go: `board:${side}` }))
      )
    }
  }

  update(dt: number, t: number) {
    this.trains.forEach((tr, i) => {
      const side = this.info.sides[i]!
      if (tr.state === 'away') {
        tr.call ??= nextCall(side, Math.max(t, tr.after))
        if (tr.call && t >= tr.call.arrive - 60) { tr.state = 'arriving'; tr.timer = 0; tr.group.visible = true }
      } else if (tr.state === 'arriving') {
        tr.timer += dt
        const f = Math.min(1, tr.timer / ARRIVE_S)
        tr.group.position.z = -tr.dir * 130 * (1 - f) ** 3
        if (f >= 1) { tr.state = 'open'; tr.timer = 0 }
      } else if (tr.state === 'open') {
        const was = tr.timer
        tr.timer += dt
        if (was < 0.6 && tr.timer >= 0.6) this.setDoorsOpen(i, true)
        if (tr.timer >= OPEN_S) { this.setDoorsOpen(i, false); tr.state = 'leaving'; tr.timer = 0 }
      } else {
        tr.timer += dt
        const f = Math.min(1, tr.timer / LEAVE_S)
        tr.group.position.z = tr.dir * 140 * f * f
        if (f >= 1) { tr.state = 'away'; tr.group.visible = false; tr.after = (tr.call?.arrive ?? t) + 1; tr.call = null }
      }
      const open = tr.state === 'open' && tr.timer >= 0.6 && tr.timer < OPEN_S
      const k = Math.min(1, dt * 6)
      for (const d of this.glassDoors) if (d.side === i) d.mesh.position.z += (d.base + (open ? d.open : 0) - d.mesh.position.z) * k
      const st = this.sideStatus(i, t)
      const text = i18n.tr(!st ? '' : tr.state === 'arriving' ? '列车进站' : tr.state === 'open' ? '请上车' : tr.state === 'leaving' ? '列车出站' : st.minutes === null ? '今日运营结束' : st.minutes <= 1 ? '即将进站' : '{m} 分钟', { m: st?.minutes ?? 0 })
      tr.screen.draw(`${side.toward}|${text}`, (ctx, W, H) => {
        ctx.fillStyle = '#0d1117'; ctx.fillRect(0, 0, W, H)
        ctx.fillStyle = this.info.line.color; ctx.fillRect(0, 0, H * 0.12, H)
        ctx.textBaseline = 'middle'
        ctx.font = `600 ${Math.round(H * 0.3)}px ${FONT}`; ctx.fillStyle = '#e6ebf0'; ctx.textAlign = 'left'
        ctx.fillText(fit(ctx, i18n.tr('往 {to}', { to: towardOf(side) }), W * 0.5), H * 0.25, H / 2)
        ctx.font = `700 ${Math.round(H * 0.42)}px ${FONT}`; ctx.fillStyle = '#ffb000'; ctx.textAlign = 'right'
        ctx.fillText(text, W - H * 0.2, H / 2)
      })
    })
  }
}

// ---------------------------------------------------------------- 车厢

export interface CarInfo {
  line: MetroLine
  crowd: Crowd
}

/** 车厢：普通地铁纵向座椅 / 浦江线车头大玻璃 / 磁浮横排座椅 + 速度屏 */
export class CarScene extends InteriorScene {
  readonly info: CarInfo
  readonly doorZ: number[]
  private speedScreen: Screen | null = null
  private readonly doorPanels: { mesh: THREE.Mesh; base: number; open: number }[] = []
  private doorsOpen = false
  private readonly tunnel = new THREE.Group()
  private readonly open = new THREE.Group()
  private readonly lights = new THREE.Group()
  private readonly city = new THREE.Group()
  private readonly stationsOut: { group: THREE.Group; sign: Screen[]; name: string }[] = []
  private readonly displays: Screen[] = []
  private readonly sky: THREE.Color

  constructor(mats: InteriorMaterials, info: CarInfo, seed: number) {
    super(mats, 0x07080a, seed)
    this.info = info
    this.sky = this.scene.background as THREE.Color
    const b = new Builder()
    const glow = new GeoBuilder()
    const color = hex(info.line.color)
    const [HL, HW, H] = [7, 1.5, 2.4]
    const kind = info.line.kind
    const maglev = kind === 'maglev'
    const doors = (this.doorZ = maglev ? [-5.4, 5.4] : kind === 'apm' ? [-4, 4] : [-4.5, 0, 4.5])
    const benchSpans = gapsBetween(-HL + 0.3, HL - 0.3, doors, 0.75, 0.6)
    this.bounds = { x0: -1.1, z0: -HL + 0.4, x1: 1.1, z1: HL - 0.4 }

    b.box(-HW, -0.2, -HL, HW, 0, HL, maglev ? 0x4a5566 : 0x8d8f91, DECOR)
    b.box(-HW, H, -HL, HW, H + 0.2, HL, 0xeef0f2, CEIL)
    for (const x of [-0.4, 0.4]) glowBox(glow, x - 0.1, H - 0.06, -HL + 0.5, x + 0.1, H, HL - 0.5, 0xffffff)

    // 两端墙
    for (const s of [-1, 1]) {
      const z = s * HL
      const [z0, z1] = s > 0 ? [z, z + 0.2] : [z - 0.2, z]
      if (kind === 'apm' && s < 0) {
        b.box(-HW, 0, z0, HW, 0.9, z1, 0xdfe2e5, W0)
        b.box(-HW, 2.1, z0, HW, H, z1, 0xdfe2e5, W0)
        for (const x of [-HW, HW - 0.25]) b.box(x, 0.9, z0, x + 0.25, 2.1, z1, 0xdfe2e5, W0)
        b.box(-HW + 0.25, 0.9, z0 + 0.05, HW - 0.25, 2.1, z1 - 0.05, 0xc8d8e8, GLASS)
        continue
      }
      b.box(-HW, 0, z0, HW, H, z1, 0xdfe2e5, W0)
      if (!maglev) b.box(-0.6, 0, s > 0 ? z - 0.02 : z, 0.6, 2, s > 0 ? z : z + 0.02, 0x2a2d31, DECOR)
    }
    if (maglev) this.speedScreen = this.place(new Screen(1.6, 0.55, 200), 0, 1.95, -HL + 0.02, 0)

    // 侧墙、窗户、共享几何体车门、线路进度屏与座椅
    const doorLeafGeo = this.sharedGeo((() => {
      const g = new GeoBuilder()
      g.box(-0.04, 0, -0.33, 0.04, 2.05, 0.33, rgb(0xcfd3d7))
      g.box(-0.05, 0.85, -0.25, 0.05, 1.85, 0.25, rgb(0x6f8597))
      return g
    })())
    const wallSpans = gapsBetween(-HL, HL, doors, 0.65, 0)
    for (const s of [-1, 1]) {
      const [x0, x1] = s > 0 ? [HW, HW + 0.12] : [-HW - 0.12, -HW]
      for (const [z0, z1] of wallSpans) {
        b.box(x0, 0, z0, x1, 0.9, z1, 0xdfe2e5, W0)
        b.box(x0, 1.9, z0, x1, H, z1, 0xdfe2e5, W0)
        b.box(x0, 0.9, z0, x1, 1.9, z0 + 0.15, 0xdfe2e5, W0)
        b.box(x0, 0.9, z1 - 0.15, x1, 1.9, z1, 0xdfe2e5, W0)
        b.box(x0 + 0.04, 0.9, z0 + 0.15, x1 - 0.04, 1.9, z1 - 0.15, 0xc8d8e8, GLASS)
        b.box(s > 0 ? HW - 0.01 : -HW - 0.02, 0.86, z0, s > 0 ? HW + 0.02 : -HW + 0.01, 0.92, z1, color, DECOR)
      }
      for (const d of doors) {
        b.box(x0, 2.05, d - 0.65, x1, H, d + 0.65, 0xdfe2e5, DECOR)
        b.colliders.push({ x0: s > 0 ? HW - 0.05 : -HW - 0.12, y0: 0, z0: d - 0.65, x1: s > 0 ? HW + 0.12 : -HW + 0.05, y1: 2.1, z1: d + 0.65 })
        for (const half of [-1, 1]) {
          const m = new THREE.Mesh(doorLeafGeo, this.mats.solid)
          m.position.set(s * (HW + 0.04), 0, d + half * 0.33)
          this.scene.add(m)
          if (s > 0) this.doorPanels.push({ mesh: m, base: d + half * 0.33, open: half * 0.66 })
        }
        this.displays.push(this.place(new Screen(1.3, 0.28, 220), s * (HW - 0.02), 2.22, d, s > 0 ? -Math.PI / 2 : Math.PI / 2))
      }
      if (!maglev) {
        for (const [a, c] of benchSpans) {
          const sx0 = s > 0 ? HW - 0.5 : -HW
          b.box(sx0, 0, a, sx0 + 0.5, 0.45, c, 0x6f7f8f, { ...DECOR, top: color })
          b.box(s > 0 ? HW - 0.1 : -HW, 0.45, a, s > 0 ? HW : -HW + 0.1, 0.9, c, 0x6f7f8f, DECOR)
          b.colliders.push({ x0: sx0, y0: 0, z0: a, x1: sx0 + 0.5, y1: 0.6, z1: c })
        }
      }
    }
    if (maglev) {
      for (let z = -4.2; z <= 4.3; z += 1) {
        for (const [x0, x1] of [[-1.45, -0.5], [0.5, 1.45]] as const) {
          b.box(x0, 0, z - 0.25, x1, 0.45, z + 0.25, 0x2c5a8c, { ...DECOR, top: 0x3b6fa8 })
          b.box(x0, 0.45, z + 0.25, x1, 1.25, z + 0.38, 0x2c5a8c, DECOR)
          b.colliders.push({ x0, y0: 0, z0: z - 0.3, x1, y1: 0.6, z1: z + 0.38 })
        }
      }
      for (const s of [-1, 1]) b.box(s > 0 ? 0.9 : -HW, 1.95, -4.6, s > 0 ? HW : -0.9, 2.02, 4.6, 0xb9bec4, { ...DECOR, bottom: true })
    } else {
      for (const d of doors) for (const x of [-0.45, 0.45]) b.box(x - 0.03, 0, d - 0.03, x + 0.03, H, d + 0.03, 0xd0d4d8, DECOR)
      for (const x of [-0.75, 0.75]) {
        b.box(x - 0.025, 2.0, -HL + 0.3, x + 0.025, 2.05, HL - 0.3, 0xd0d4d8, { ...DECOR, bottom: true })
        for (let z = -HL + 0.6; z < HL - 0.3; z += 0.5) b.box(x - 0.06, 1.72, z - 0.04, x + 0.06, 1.85, z + 0.04, 0xf2f2f2, { ...DECOR, bottom: true })
      }
    }
    this.add(b, glow)
    this.spawns.set('board', { x: maglev ? 0 : 0.3, z: maglev ? doors[1]! - 0.8 : 1.6, facing: FACE.north })

    // 窗外：隧道、高架城市与出发/到达站台
    const tb = new GeoBuilder()
    for (const s of [-1, 1]) tb.box(s > 0 ? 3.2 : -3.5, -1.5, -80, s > 0 ? 3.5 : -3.2, 4, 80, rgb(0x2a2c2f))
    tb.box(-3.5, 3.6, -80, 3.5, 4, 80, rgb(0x232527))
    tb.bottom(-3.5, 3.6, -80, 3.5, 80, rgb(0x232527))
    this.addGeo(tb, this.mats.solid, this.tunnel)
    const lb = new GeoBuilder()
    for (let z = -84; z <= 84; z += 6) for (const s of [-1, 1]) lb.box(s * 3.15 - 0.03, 1.5, z - 1, s * 3.15 + 0.03, 1.62, z + 1, rgb(0xfff2c4))
    this.addGeo(lb, this.mats.glow, this.lights)
    this.tunnel.add(this.lights)
    this.scene.add(this.tunnel)

    const ob = new GeoBuilder()
    ob.box(-500, -9.3, -500, 500, -9.1, 500, rgb(0x8f9a7c))
    ob.box(-2.2, -0.9, -500, 2.2, -0.5, 500, rgb(0xaaa59c))
    this.addGeo(ob, this.mats.solid, this.open)
    const cb = new GeoBuilder()
    for (let i = 0; i < 90; i++) {
      const x = (i % 2 ? 1 : -1) * (14 + this.rng() * 120)
      const z = -240 + this.rng() * 480
      const w = 6 + this.rng() * 12
      const h = 5 + this.rng() * 40
      for (const k of [0, -480]) cb.box(x - w / 2, -9.1, z + k - w / 2, x + w / 2, -9.1 + h, z + k + w / 2, rgb([0xbfb6a6, 0xa9b4bf, 0xc9c1b3, 0x8e9aa6][i % 4]!))
    }
    for (let z = -240; z < 240; z += 2) for (const k of [0, -480]) cb.box(-1.3, -0.5, z + k - 0.15, 1.3, -0.44, z + k + 0.15, rgb(0x6b6258))
    for (let z = -240; z < 240; z += 24) for (const k of [0, -480]) cb.box(-1.2, -9.1, z + k - 0.8, 1.2, -0.9, z + k + 0.8, rgb(0xaaa59c))
    this.addGeo(cb, this.mats.solid, this.city)
    this.open.add(this.city)
    this.open.visible = false
    this.scene.add(this.open)

    const platOutGeo = this.sharedGeo((() => {
      const sb = new GeoBuilder()
      sb.box(HW + 0.15, -0.3, -26, 6, 0, 26, rgb(0xb7b2a8))
      sb.box(5.9, 0, -26, 6.2, 3.4, 26, rgb(0xd2cdc3))
      return sb
    })())
    for (let k = 0; k < 2; k++) {
      const group = new THREE.Group()
      group.add(new THREE.Mesh(platOutGeo, this.mats.solid))
      const signs = [-14, 0, 14].map((z) => this.place(new Screen(3.6, 1), 5.88, 1.8, z, -Math.PI / 2, group))
      group.visible = false
      this.scene.add(group)
      this.stationsOut.push({ group, sign: signs, name: '' })
    }

    // 乘客
    const pg = new GeoBuilder()
    const seats: [number, number, number][] = []
    if (maglev) {
      for (let z = -4.2; z <= 4.3; z += 1) for (const x of [-1.2, -0.75, 0.75, 1.2]) seats.push([x, z - 0.05, -Math.PI / 2])
    } else {
      for (const s of [-1, 1]) for (const [a, c] of benchSpans) for (let z = a + 0.3; z < c - 0.2; z += 0.55) seats.push([s * (HW - 0.32), z, s > 0 ? Math.PI : 0])
    }
    const fill = { full: 1, busy: 1, normal: 0.6, sparse: 0.1 }[info.crowd]
    const standing = maglev ? 0 : { full: 14, busy: 5, normal: 0, sparse: 0 }[info.crowd]
    for (const [x, z, a] of seats) if (this.rng() < fill && (maglev || Math.abs(z) > 0.9)) addPerson(pg, x, z, a, true, this.rng)
    for (let k = 0; k < standing; k++) {
      const z = -6 + this.rng() * 12
      const x = (this.rng() - 0.5) * 1.2
      if (Math.hypot(x - 0.3, z - 1.6) >= 1.3) addPerson(pg, x, z, this.rng() * Math.PI * 2, false, this.rng)
    }
    this.addGeo(pg)
  }

  setDoors(open: boolean) {
    this.doorsOpen = open
    this.interact.removeOwner('doors')
    if (open) this.interact.add('doors', this.doorZ.map((z) => ({ x: 1.0, z, r: 1.2, label: i18n.tr('下车'), action: '下车', kind: 'interior' as const, go: 'alight' })))
  }

  setSpeed(kmh: number) {
    const v = Math.round(kmh)
    this.speedScreen?.draw(String(v), (ctx, W, H) => {
      ctx.fillStyle = '#05080c'; ctx.fillRect(0, 0, W, H)
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'right'; ctx.fillStyle = '#ff3b30'; ctx.font = `700 ${Math.round(H * 0.7)}px ${FONT}`; ctx.fillText(String(v), W * 0.68, H * 0.55)
      ctx.textAlign = 'left'; ctx.fillStyle = '#e6ebf0'; ctx.font = `600 ${Math.round(H * 0.3)}px ${FONT}`; ctx.fillText('km/h', W * 0.71, H * 0.62)
    })
  }

  setOutside(kind: 'tunnel' | 'open', sky: number) {
    this.tunnel.visible = kind === 'tunnel'
    this.open.visible = kind === 'open'
    this.sky.setHex(kind === 'tunnel' ? 0x07080a : sky)
  }

  setScroll(s: number) {
    this.lights.position.z = s % 6
    this.city.position.z = ((s % 480) + 480) % 480
  }

  setStationOutside(k: number, name: string, nameEn: string, color: string, z: number | null) {
    const st = this.stationsOut[k]!
    st.group.visible = z !== null && Math.abs(z) < 90
    if (z === null) return
    st.group.position.z = z
    if (st.name !== name) {
      st.name = name
      for (const s of st.sign) {
        s.draw(name, (ctx, W, H) => {
          ctx.fillStyle = '#1f2a36'; ctx.fillRect(0, 0, W, H)
          ctx.fillStyle = color; ctx.fillRect(0, 0, H * 0.12, H)
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
          ctx.fillStyle = '#fff'; ctx.font = `700 ${Math.round(H * 0.42)}px ${FONT}`; ctx.fillText(fit(ctx, name, W * 0.9), W / 2, H * 0.38)
          ctx.fillStyle = '#cfd6de'; ctx.font = `500 ${Math.round(H * 0.22)}px ${FONT}`; ctx.fillText(fit(ctx, nameEn, W * 0.9), W / 2, H * 0.76)
        })
      }
    }
  }

  setDisplay(stops: string[], cur: number, atStation: boolean) {
    const key = `${cur}|${atStation}`
    const color = this.info.line.color
    for (const d of this.displays) {
      d.draw(key, (ctx, W, H) => {
        ctx.fillStyle = '#0d1117'; ctx.fillRect(0, 0, W, H)
        const from = Math.max(0, cur - 1)
        const show = stops.slice(from, from + 5)
        const y = H * 0.35
        ctx.fillStyle = color; ctx.fillRect(W * 0.06, y - H * 0.05, W * 0.88, H * 0.1)
        ctx.textBaseline = 'middle'
        show.forEach((name, i) => {
          const k = from + i
          const x = W * 0.1 + (show.length > 1 ? (i * W * 0.8) / (show.length - 1) : W * 0.4)
          const hot = k === cur
          ctx.beginPath(); ctx.arc(x, y, H * (hot ? 0.13 : 0.09), 0, Math.PI * 2)
          ctx.fillStyle = k < cur || (k === cur && atStation) ? '#6b7077' : hot ? '#ffb000' : '#ffffff'; ctx.fill()
          ctx.font = `${hot ? 700 : 500} ${Math.round(H * 0.24)}px ${FONT}`
          ctx.fillStyle = hot ? '#ffb000' : '#cfd6de'; ctx.textAlign = 'center'
          ctx.fillText(fit(ctx, name, W * 0.19), x, H * 0.75)
        })
        ctx.font = `600 ${Math.round(H * 0.2)}px ${FONT}`; ctx.fillStyle = '#e6ebf0'; ctx.textAlign = 'left'
        ctx.fillText(i18n.tr(atStation ? '本站' : '下一站'), W * 0.02, H * 0.12)
      })
    }
  }

  update(dt: number) {
    const k = Math.min(1, dt * 5)
    for (const p of this.doorPanels) p.mesh.position.z += (p.base + (this.doorsOpen ? p.open : 0) - p.mesh.position.z) * k
  }
}

// ---------------------------------------------------------------- 换乘通道

export class CorridorScene extends InteriorScene {
  constructor(mats: InteriorMaterials, from: MetroLine, to: MetroLine, seed: number) {
    super(mats, 0x22252a, seed)
    const b = new Builder()
    const glow = new GeoBuilder()
    const [L, W, H] = [20, 2.6, 3.2]
    this.bounds = { x0: -W + 0.4, z0: -L + 0.4, x1: W - 0.4, z1: L - 0.4 }
    b.box(-W, -0.2, -L, W, 0, L, 0xa8a49b, DECOR)
    b.box(-0.4, 0, -L + 1, 0.4, 0.02, L - 1, hex(to.color), DECOR)
    encloseRoom(b, W, L, H, 0xdcd8cf, 0.3, 0.2)
    for (let z = -L + 2; z < L; z += 3) glowBox(glow, -1.2, H - 0.06, z - 0.12, 1.2, H, z + 0.12, 0xfdf6e3)
    for (const z of [-8, 8]) for (const s of [-1, 1]) this.place(sign(`换乘 ${to.name} →`, `Transfer to ${to.nameEn}`, 3, 0.9, to.color), s * (W - 0.02), 2.2, z, s > 0 ? -Math.PI / 2 : Math.PI / 2)
    this.place(sign(`${to.name} 站台`, to.nameEn, 3, 0.9, to.color), 0, 2.4, L - 0.02, Math.PI)
    this.place(sign(`返回 ${from.name}`, from.nameEn, 3, 0.9, from.color), 0, 2.4, -L + 0.02, 0)
    this.point({ x: 0, z: L - 1.8, r: 2.4, label: i18n.tr('换乘 {line} 站台', { line: i18n.nameOf(to) }), action: '前往', go: `platform:${to.id}` })
    this.point({ x: 0, z: -L + 1.8, r: 2.4, label: i18n.tr('返回 {line} 站台', { line: i18n.nameOf(from) }), action: '返回', go: `platform:${from.id}` })
    this.spawns.set('start', { x: 0, z: -L + 3.5, facing: FACE.south })
    this.add(b, glow)
  }
}
