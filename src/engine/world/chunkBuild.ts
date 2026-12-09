// 纯函数分块构建器：数据进、TypedArray 出，可在主线程或 Web Worker 中运行。
// 合并高架道路与地铁高架为单一批次；行道树导出为扁平实例数组（TreeInstancer）；支持近/远两档 LOD
import { Builder, type BoxOptions } from '../build/Builder.ts'
import { GeoBuilder, rgb, type GeometryData } from '../build/geometry.ts'
import { chunkSeed, mulberry32, pick } from '../build/random.ts'
import type { CityBuildings, Place } from '../city.ts'
import type { Box } from '../geo/CollisionWorld.ts'
import type { Projection } from '../geo/projection.ts'
import type { MetroData } from '../metro/data.ts'
import { buildElevatedStation, buildEntrance, buildVent, entranceFootprint, STATION_SIZE } from '../metro/structures.ts'
import { appendMetroTracks } from '../metro/trackMesh.ts'
import type { Season } from '../sky/weather.ts'
import { CHUNK_SIZE, chunkKey } from './chunks.ts'
import { appendElevated, buildAreas, buildGroundRoads } from './chunkMesh.ts'
import type { RoadInfo, RoadPiece } from './data.ts'
import type { DistrictIndex } from './districts.ts'
import { blockedByRoad, findLots, overlapsObstacle, streetTreeSpots, type Lot, type LotInputs } from './lots.ts'
import { isWater } from './queries.ts'
import { TREE_BOX_STRIDE } from './TreeInstancer.ts'
import type { WorldData } from './WorldData.ts'

/** 与 materials.ts 保持一致的颜色常量（单独声明，避免 Worker 引入 Three.js TSL 材质） */
const PARK_COLORS: Record<string, number> = { park: 0x7fb069, garden: 0x7fb069, grass: 0x7fb069, forest: 0x6aa25a }
const PARK_FALLBACK = 0x7fb069

/** 地铁高架、地面轨道在地块避让里当作一条 9 格宽的路 */
const METRO_CORRIDOR: RoadInfo = { name: '', class: 'secondary', width: 9, level: 0, bridge: false }

/** 可序列化的无桥墩区域（由 LandmarkManager.pierFreeZones 导出，可跨 Worker 传递） */
export interface PierFreeZone {
  x: number
  z: number
  c: number
  s: number
  rects: [number, number, number, number][]
}

export function inPierFreeZones(zones: PierFreeZone[], x: number, z: number): boolean {
  for (let i = 0; i < zones.length; i++) {
    const z0 = zones[i]!
    const dx = x - z0.x
    const dz = z - z0.z
    const lx = dx * z0.c + dz * z0.s
    const lz = -dx * z0.s + dz * z0.c
    const rects = z0.rects
    for (let r = 0; r < rects.length; r++) {
      const rect = rects[r]!
      if (lx >= rect[0] && lx <= rect[2] && lz >= rect[1] && lz <= rect[3]) return true
    }
  }
  return false
}

/**
 * 车站的高架站台按位置分组，合成一座车站：共线（如 3/4 号线）的两条线分别取了上下行的停靠点，
 * 相距几十格、方向相反，其实是同一座站。45 格内、方向平行（同向或反向）的合并，位置取平均
 */
export function elevatedStations(metro: MetroData, si: number) {
  const groups: { x: number; z: number; angle: number; h: number; lines: string[]; n: number }[] = []
  for (const p of metro.stations[si]!.platforms) {
    if (p.structure !== 'viaduct') continue
    const g = groups.find((g) => Math.hypot(g.x - p.pos[0], g.z - p.pos[1]) < 45 && Math.abs(Math.sin(g.angle - p.angle)) < 0.3)
    if (g) {
      g.x = (g.x * g.n + p.pos[0]) / (g.n + 1)
      g.z = (g.z * g.n + p.pos[1]) / (g.n + 1)
      g.n++
      g.lines.push(p.line)
    } else groups.push({ x: p.pos[0], z: p.pos[1], angle: p.angle, h: p.h, lines: [p.line], n: 1 })
  }
  return groups
}

/** 分块构建的输入依赖（纯数据，无渲染器/DOM 依赖） */
export interface ChunkBuildEnv {
  data: WorldData
  buildings: CityBuildings
  districts: DistrictIndex
  proj: Projection
  metro: MetroData | null
  lineColors: Map<string, number>
  /** 已外扩 2 格的景点/码头/小店/步道占地 */
  landmarkObstacles: Lot[]
  pierFree?: (x: number, z: number) => boolean
}

export interface ChunkBuildResult {
  cx: number
  cz: number
  /** 0 近景全细节（含行道树与桥栏杆），1 远景简化（跳过行道树与细护栏） */
  lod: 0 | 1
  parks: GeometryData | null
  water: GeometryData | null
  roads: GeometryData | null
  /** 高架道路 + 地铁高架轨道合并为一个几何体 */
  elevated: GeometryData | null
  buildings: GeometryData | null
  glass: GeometryData | null
  /** 行道树实例化数据：每 9 个 float 为一个方块 [cx, cy, cz, sx, sy, sz, r, g, b] */
  treeBoxes: Float32Array | null
  colliders: Box[]
  /** 供主线程建交互点的地铁出入口序号 */
  entrances: number[]
}

/** 轻量行道树收集器：拦截 TreeStyle 的 box() 调用输出为扁平实例数据，避免烘进大网格 */
class TreeCollector extends Builder {
  private buf = new Float32Array(256 * TREE_BOX_STRIDE)
  private count = 0
  private readonly fallback: Builder
  private readonly outColliders: Box[]

  constructor(fallback: Builder, colliders: Box[]) {
    super()
    this.fallback = fallback
    this.outColliders = colliders
  }

  override box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number, o: BoxOptions = {}) {
    if (x1 <= x0 || y1 <= y0 || z1 <= z0) return
    if (o.glass || o.bottom || (o.top !== undefined && o.top !== color)) {
      this.fallback.box(x0, y0, z0, x1, y1, z1, color, o)
      return
    }
    const need = (this.count + 1) * TREE_BOX_STRIDE
    if (need > this.buf.length) {
      const next = new Float32Array(this.buf.length * 2)
      next.set(this.buf)
      this.buf = next
    }
    const c = rgb(color)
    const idx = this.count++ * TREE_BOX_STRIDE
    this.buf[idx] = (x0 + x1) * 0.5
    this.buf[idx + 1] = (y0 + y1) * 0.5
    this.buf[idx + 2] = (z0 + z1) * 0.5
    this.buf[idx + 3] = x1 - x0
    this.buf[idx + 4] = y1 - y0
    this.buf[idx + 5] = z1 - z0
    this.buf[idx + 6] = c[0]
    this.buf[idx + 7] = c[1]
    this.buf[idx + 8] = c[2]
    const col = o.collide ?? y0 < 1
    if (col === 'camera') this.outColliders.push({ x0, y0, z0, x1, y1, z1, soft: true })
    else if (col) this.outColliders.push({ x0, y0, z0, x1, y1, z1 })
  }

  finish(): Float32Array | null {
    return this.count ? this.buf.slice(0, this.count * TREE_BOX_STRIDE) : null
  }
}

export function buildLineColorMap(metro: MetroData | null): Map<string, number> {
  const m = new Map<string, number>()
  if (metro) for (const l of metro.lines) m.set(l.id, Number.parseInt(l.color.slice(1), 16))
  return m
}

/** 收集 ChunkBuildResult 中所有可零拷贝转移的 ArrayBuffer（供 Web Worker postMessage 使用） */
export function collectTransferables(r: ChunkBuildResult): ArrayBuffer[] {
  const set = new Set<ArrayBuffer>()
  const addGeo = (g: GeometryData | null) => {
    if (!g) return
    set.add(g.position.buffer as ArrayBuffer)
    set.add(g.normal.buffer as ArrayBuffer)
    set.add(g.color.buffer as ArrayBuffer)
    if (g.win) set.add(g.win.buffer as ArrayBuffer)
    set.add(g.index.buffer as ArrayBuffer)
  }
  addGeo(r.parks)
  addGeo(r.water)
  addGeo(r.roads)
  addGeo(r.elevated)
  addGeo(r.buildings)
  addGeo(r.glass)
  if (r.treeBoxes) set.add(r.treeBoxes.buffer as ArrayBuffer)
  return [...set]
}

/** 生成单个分块的全部几何、行道树实例与碰撞盒 */
export function buildChunkData(cx: number, cz: number, lod: 0 | 1, season: Season, env: ChunkBuildEnv): ChunkBuildResult {
  const key = chunkKey(cx, cz)
  const { data, buildings, districts, proj, metro, lineColors } = env
  const src = data.chunk(key)
  const roads = data.roads.roads

  const parks = buildAreas(src.parks, 0.02, PARK_COLORS, PARK_FALLBACK)
  const water = buildAreas(src.water, 0.03, {}, 0xffffff)
  const groundRoads = buildGroundRoads(src.roads, roads, lod === 0 ? (x, z) => isWater(data, x, z) : undefined, lod === 1)

  const piers: Box[] = []
  const elevGeo = new GeoBuilder()
  if (src.roads.length) appendElevated(elevGeo, src.roads, roads, piers, env.pierFree)
  const mc = metro?.chunks[key]
  const colorOf = (id: string) => lineColors.get(id) ?? 0x888888
  if (metro && mc?.tracks.length) appendMetroTracks(elevGeo, mc.tracks, metro.tracks, colorOf, piers)
  const elevated = elevGeo.build()

  // 地块避让：只把本分块附近的障碍物筛出来（不再全城线性扫描、不再拷贝 3.4 万条 roadInfo）
  const bx0 = cx * CHUNK_SIZE - 2
  const bz0 = cz * CHUNK_SIZE - 2
  const bx1 = (cx + 1) * CHUNK_SIZE + 2
  const bz1 = (cz + 1) * CHUNK_SIZE + 2
  const obstacles: Lot[] = []
  for (let i = 0; i < env.landmarkObstacles.length; i++) {
    const o = env.landmarkObstacles[i]!
    if (o.x1 > bx0 && o.x0 < bx1 && o.z1 > bz0 && o.z0 < bz1) obstacles.push(o)
  }

  const roadsNear: RoadPiece[] = []
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const k = chunkKey(cx + dx, cz + dz)
      const rc = data.roads.chunks[k]
      if (rc) for (let i = 0; i < rc.length; i++) roadsNear.push(rc[i]!)
      const mm = metro?.chunks[k]
      if (!mm) continue
      // 地上的地铁轨道（高架、地面段、坡道）也要避让：使用负索引 -1 指向 METRO_CORRIDOR
      for (let i = 0; i < mm.tracks.length; i++) {
        const pts = mm.tracks[i]![1]
        for (let p = 2; p < pts.length; p += 3) {
          if (pts[p]! > 0.5) {
            roadsNear.push([-1, pts])
            break
          }
        }
      }
      for (let i = 0; i < mm.entrances.length; i++) {
        const f = entranceFootprint(metro!, mm.entrances[i]!)
        obstacles.push({ x0: f.x0 - 1, z0: f.z0 - 1, x1: f.x1 + 1, z1: f.z1 + 1 })
      }
      for (let i = 0; i < mm.stations.length; i++) {
        for (const st of elevatedStations(metro!, mm.stations[i]!)) {
          const r = STATION_SIZE.len * 0.5 + 2
          obstacles.push({ x0: st.x - r, z0: st.z - r, x1: st.x + r, z1: st.z + r })
        }
      }
    }
  }

  const inputs: LotInputs = { roads: roadsNear, roadInfo: roads, metroCorridor: METRO_CORRIDOR, water: src.water, parks: src.parks, obstacles }
  const b = new Builder()
  const rng = mulberry32(chunkSeed(cx, cz))
  const entrances: number[] = []

  if (metro && mc) {
    for (let i = 0; i < mc.entrances.length; i++) {
      const e = mc.entrances[i]!
      buildEntrance(b, entranceFootprint(metro, e))
      entrances.push(e)
    }
    for (let i = 0; i < mc.stations.length; i++) {
      const si = mc.stations[i]!
      for (const es of elevatedStations(metro, si)) {
        if (Math.floor(es.x / CHUNK_SIZE) !== cx || Math.floor(es.z / CHUNK_SIZE) !== cz) continue
        buildElevatedStation(b, es.x, es.z, es.angle, es.h, es.lines.map(colorOf))
      }
    }
    for (let i = 0; i < mc.stations.length; i++) {
      const si = mc.stations[i]!
      const st = metro.stations[si]!
      if (Math.floor(st.pos[0] / CHUNK_SIZE) !== cx || Math.floor(st.pos[1] / CHUNK_SIZE) !== cz) continue
      if (st.platforms.some((p) => p.structure !== 'tunnel')) continue
      const vrng = mulberry32(chunkSeed(cx, cz) ^ Math.imul(si, 2654435761))
      let placed = 0
      for (let k = 0; k < 8 && placed < 2; k++) {
        const a = vrng() * Math.PI * 2
        const d = 14 + vrng() * 18
        const x = st.pos[0] + Math.cos(a) * d
        const z = st.pos[1] + Math.sin(a) * d
        const r = { x0: x - 1.5, z0: z - 1, x1: x + 1.5, z1: z + 1 }
        if (Math.floor(x / CHUNK_SIZE) !== cx || Math.floor(z / CHUNK_SIZE) !== cz) continue
        if (overlapsObstacle(r, inputs) || blockedByRoad(r, inputs, 1) || isWater(data, x, z)) continue
        buildVent(b, r)
        obstacles.push({ x0: r.x0 - 1, z0: r.z0 - 1, x1: r.x1 + 1, z1: r.z1 + 1 })
        placed++
      }
    }
  }

  // 位置信息（所在区、经纬度）按 24 格网格缓存（数值键，避免字符串拼接）
  const places = new Map<number, Place>()
  const o = proj.origin
  const cosO = Math.cos((o.lat * Math.PI) / 180)
  const placeAt = (x: number, z: number): Place => {
    const gx = Math.floor(x / 24)
    const gz = Math.floor(z / 24)
    const pk = (gx + 32768) * 65536 + (gz + 32768)
    let p = places.get(pk)
    if (!p) {
      const { lat, lon } = proj.unproject(x, z)
      const distKm = Math.hypot((lon - o.lon) * 111.32 * cosO, (lat - o.lat) * 110.574)
      p = { lat, lon, distKm, district: districts.at(x, z)?.id ?? null }
      places.set(pk, p)
    }
    return p
  }

  const lots = findLots(cx, cz, CHUNK_SIZE, inputs)
  for (let i = 0; i < lots.length; i++) {
    const lot = lots[i]!
    const mix = buildings.mixAt(placeAt((lot.x0 + lot.x1) * 0.5, (lot.z0 + lot.z1) * 0.5))
    const style = mix && pick(mix, rng)
    if (style) buildings.styles[style]?.(b, lot, rng, season)
  }

  let treeBoxes: Float32Array | null = null
  const treeColliders: Box[] = []
  if (lod === 0) {
    const spots = streetTreeSpots(src.roads, inputs, buildings.treeSpacing)
    if (spots.length) {
      const tc = new TreeCollector(b, treeColliders)
      for (let i = 0; i < spots.length; i++) {
        const t = spots[i]!
        const mix = buildings.treeMixAt(placeAt(t.x, t.z))
        const species = mix && pick(mix, rng)
        if (species) buildings.trees[species]?.(tc, t.x, t.z, rng, season)
      }
      treeBoxes = tc.finish()
    }
  }

  const built = b.build()
  const colliders = piers.length || treeColliders.length ? [...built.colliders, ...piers, ...treeColliders] : built.colliders
  return {
    cx,
    cz,
    lod,
    parks,
    water,
    roads: groundRoads,
    elevated,
    buildings: built.solid,
    glass: built.glass,
    treeBoxes,
    colliders,
    entrances
  }
}
