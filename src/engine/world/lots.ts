// 地块：分块按固定间距划成地块，避开道路、水面、公园，给城市包盖房子；沿道路两侧找行道树的位置。纯函数
import type { AreaPiece, RoadInfo, RoadPiece } from './data.ts'
import { pointInAreas } from './queries.ts'

export interface Lot {
  /** 可用的地块范围（格），已留出退界 */
  x0: number
  z0: number
  x1: number
  z1: number
}

export interface LotInputs {
  /** 本分块及相邻分块的道路（道路贴着分块边界时也要避让）；idx = -1 时取 metroCorridor */
  roads: RoadPiece[]
  roadInfo: RoadInfo[]
  /** 地铁高架/地面轨道的走廊参数（避免每次拷贝整张 roadInfo 表） */
  metroCorridor?: RoadInfo
  water: AreaPiece[]
  parks: AreaPiece[]
  /** 其他要避开的矩形（地铁口、风亭、高架车站） */
  obstacles?: Lot[]
  /** 道路线段的网格索引，第一次查询时建立 */
  index?: SegmentIndex
}

/** 道路线段：端点 + 包围盒 + 半宽 + 去重戳 */
interface Seg {
  ax: number
  az: number
  bx: number
  bz: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  half: number
  stamp: number
}

const CELL = 16
const INV_CELL = 1 / CELL
const cellKey = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768)

/** 道路线段按网格分桶（数值 key + 整型去重戳，查询零分配） */
class SegmentIndex {
  private readonly cells = new Map<number, Seg[]>()
  private stamp = 0

  constructor(inp: LotInputs) {
    const roadInfo = inp.roadInfo
    const metro = inp.metroCorridor
    for (let k = 0; k < inp.roads.length; k++) {
      const [idx, pts] = inp.roads[k]!
      const info = idx < 0 ? metro! : roadInfo[idx]!
      const half = info.width * 0.5
      const pad = half + ROAD_CLEARANCE
      for (let i = 3; i < pts.length; i += 3) {
        const ax = pts[i - 3]!, az = pts[i - 2]!, bx = pts[i]!, bz = pts[i + 1]!
        const minX = ax < bx ? ax : bx
        const maxX = ax > bx ? ax : bx
        const minZ = az < bz ? az : bz
        const maxZ = az > bz ? az : bz
        const s: Seg = { ax, az, bx, bz, minX, maxX, minZ, maxZ, half, stamp: 0 }
        const cx0 = Math.floor((minX - pad) * INV_CELL)
        const cx1 = Math.floor((maxX + pad) * INV_CELL)
        const cz0 = Math.floor((minZ - pad) * INV_CELL)
        const cz1 = Math.floor((maxZ + pad) * INV_CELL)
        for (let cx = cx0; cx <= cx1; cx++) {
          for (let cz = cz0; cz <= cz1; cz++) {
            const key = cellKey(cx, cz)
            let arr = this.cells.get(key)
            if (!arr) {
              arr = []
              this.cells.set(key, arr)
            }
            arr.push(s)
          }
        }
      }
    }
  }

  /** 检查矩形 r 是否距任意道路线段不足 clearance 格（零分配） */
  hits(r: Lot, clearance: number): boolean {
    const stamp = ++this.stamp
    const cx0 = Math.floor(r.x0 * INV_CELL)
    const cx1 = Math.floor(r.x1 * INV_CELL)
    const cz0 = Math.floor(r.z0 * INV_CELL)
    const cz1 = Math.floor(r.z1 * INV_CELL)
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const arr = this.cells.get(cellKey(cx, cz))
        if (!arr) continue
        for (let i = 0; i < arr.length; i++) {
          const s = arr[i]!
          if (s.stamp === stamp) continue
          s.stamp = stamp
          const reach = s.half + clearance
          if (s.maxX < r.x0 - reach || s.minX > r.x1 + reach || s.maxZ < r.z0 - reach || s.minZ > r.z1 + reach) continue
          if (segRectDistSq(s.ax, s.az, s.bx, s.bz, r) < reach * reach) return true
        }
      }
    }
    return false
  }
}

export const LOT_SIZE = 24
/** 建筑离道路边缘至少留的距离（格） */
const ROAD_CLEARANCE = 2.5
/** 地块四周退界（格），地块之间自然形成小路 */
const SETBACK = 2

// 点到线段的平方距离
function segDistSq(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax
  const dz = bz - az
  const len2 = dx * dx + dz * dz
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2)) : 0
  const rx = px - (ax + t * dx)
  const rz = pz - (az + t * dz)
  return rx * rx + rz * rz
}

// 线段与水平边 z = ez, x ∈ [x0, x1] 是否相交（快速解析判定）
function segHitsHoriz(ax: number, az: number, bx: number, bz: number, x0: number, x1: number, ez: number) {
  if ((az < ez && bz < ez) || (az > ez && bz > ez)) return false
  const dz = bz - az
  if (dz === 0) return Math.max(ax, bx) >= x0 && Math.min(ax, bx) <= x1
  const x = ax + ((ez - az) * (bx - ax)) / dz
  return x >= x0 && x <= x1
}

// 线段与竖直边 x = ex, z ∈ [z0, z1] 是否相交
function segHitsVert(ax: number, az: number, bx: number, bz: number, z0: number, z1: number, ex: number) {
  if ((ax < ex && bx < ex) || (ax > ex && bx > ex)) return false
  const dx = bx - ax
  if (dx === 0) return Math.max(az, bz) >= z0 && Math.min(az, bz) <= z1
  const z = az + ((ex - ax) * (bz - az)) / dx
  return z >= z0 && z <= z1
}

// 点到轴对齐矩形的平方距离
function ptRectDistSq(px: number, pz: number, x0: number, z0: number, x1: number, z1: number) {
  const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0
  const dz = pz < z0 ? z0 - pz : pz > z1 ? pz - z1 : 0
  return dx * dx + dz * dz
}

// 线段到轴对齐矩形的平方距离（无临时数组、无 sqrt）
function segRectDistSq(ax: number, az: number, bx: number, bz: number, r: Lot): number {
  const { x0, z0, x1, z1 } = r
  if ((ax >= x0 && ax <= x1 && az >= z0 && az <= z1) || (bx >= x0 && bx <= x1 && bz >= z0 && bz <= z1)) return 0
  if (
    segHitsHoriz(ax, az, bx, bz, x0, x1, z0) ||
    segHitsHoriz(ax, az, bx, bz, x0, x1, z1) ||
    segHitsVert(ax, az, bx, bz, z0, z1, x0) ||
    segHitsVert(ax, az, bx, bz, z0, z1, x1)
  )
    return 0
  // 不相交时最近距离必在某端点到矩形，或矩形四角到线段处取得
  let d = ptRectDistSq(ax, az, x0, z0, x1, z1)
  let t = ptRectDistSq(bx, bz, x0, z0, x1, z1)
  if (t < d) d = t
  t = segDistSq(x0, z0, ax, az, bx, bz); if (t < d) d = t
  t = segDistSq(x1, z0, ax, az, bx, bz); if (t < d) d = t
  t = segDistSq(x1, z1, ax, az, bx, bz); if (t < d) d = t
  t = segDistSq(x0, z1, ax, az, bx, bz); if (t < d) d = t
  return d
}

// 线段到矩形的距离（相交为 0）
export function segRectDist(ax: number, az: number, bx: number, bz: number, r: Lot) {
  return Math.sqrt(segRectDistSq(ax, az, bx, bz, r))
}

/** 地块（或任意矩形）离道路边缘是否不足 clearance 格（clearance 不超过 ROAD_CLEARANCE） */
export function blockedByRoad(r: Lot, inp: LotInputs, clearance = ROAD_CLEARANCE) {
  inp.index ??= new SegmentIndex(inp)
  return inp.index.hits(r, clearance)
}

export function overlapsObstacle(r: Lot, inp: LotInputs) {
  const obs = inp.obstacles
  if (!obs) return false
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i]!
    if (o.x1 > r.x0 && o.x0 < r.x1 && o.z1 > r.z0 && o.z0 < r.z1) return true
  }
  return false
}

/** 分块 (cx, cz) 里可以盖房子的地块 */
export function findLots(cx: number, cz: number, chunkSize: number, inp: LotInputs): Lot[] {
  const lots: Lot[] = []
  const n = Math.floor(chunkSize / LOT_SIZE)
  const bx = cx * chunkSize
  const bz = cz * chunkSize
  const hasWater = inp.water.length > 0
  const hasParks = inp.parks.length > 0
  const obs = inp.obstacles?.length ? inp.obstacles.filter((o) => o.x1 > bx && o.x0 < bx + chunkSize && o.z1 > bz && o.z0 < bz + chunkSize) : null
  for (let i = 0; i < n; i++) {
    const x0 = bx + i * LOT_SIZE + SETBACK
    const x1 = bx + (i + 1) * LOT_SIZE - SETBACK
    const mx = (x0 + x1) * 0.5
    for (let j = 0; j < n; j++) {
      const z0 = bz + j * LOT_SIZE + SETBACK
      const z1 = bz + (j + 1) * LOT_SIZE - SETBACK
      const mz = (z0 + z1) * 0.5
      if (
        hasWater &&
        (pointInAreas(mx, mz, inp.water) ||
          pointInAreas(x0, z0, inp.water) ||
          pointInAreas(x1, z0, inp.water) ||
          pointInAreas(x0, z1, inp.water) ||
          pointInAreas(x1, z1, inp.water))
      )
        continue
      if (
        hasParks &&
        (pointInAreas(mx, mz, inp.parks) ||
          pointInAreas(x0, z0, inp.parks) ||
          pointInAreas(x1, z0, inp.parks) ||
          pointInAreas(x0, z1, inp.parks) ||
          pointInAreas(x1, z1, inp.parks))
      )
        continue
      if (obs) {
        let hit = false
        for (let k = 0; k < obs.length; k++) {
          const o = obs[k]!
          if (o.x1 > x0 && o.x0 < x1 && o.z1 > z0 && o.z0 < z1) {
            hit = true
            break
          }
        }
        if (hit) continue
      }
      const lot = { x0, z0, x1, z1 }
      if (blockedByRoad(lot, inp)) continue
      lots.push(lot)
    }
  }
  return lots
}

export interface TreeSpot {
  x: number
  z: number
}

/**
 * 行道树位置：地面道路（不含快速路、匝道、桥）两侧，离路边 1.2 格，按间距排；
 * 落在水面、公园里或压到其他道路的不种。spacing 是间距（格）
 */
export function streetTreeSpots(own: RoadPiece[], inp: LotInputs, spacing: number): TreeSpot[] {
  const spots: TreeSpot[] = []
  const hasWater = inp.water.length > 0
  const hasParks = inp.parks.length > 0
  const obs = inp.obstacles
  const roadInfo = inp.roadInfo
  const tmp: Lot = { x0: 0, z0: 0, x1: 0, z1: 0 }
  for (let p = 0; p < own.length; p++) {
    const [idx, pts] = own[p]!
    const info = roadInfo[idx]!
    if (info.level > 0 || info.bridge || info.class === 'motorway' || info.class.endsWith('_link')) continue
    const off = info.width * 0.5 + 1.2
    let carry = spacing * 0.5
    for (let i = 3; i < pts.length; i += 3) {
      const ax = pts[i - 3]!, az = pts[i - 2]!, bx = pts[i]!, bz = pts[i + 1]!
      const vx = bx - ax, vz = bz - az
      const len = Math.hypot(vx, vz)
      if (!len) continue
      const invLen = 1 / len
      const nx = vz * invLen * off
      const nz = -vx * invLen * off
      for (let d = carry; d < len; d += spacing) {
        const f = d * invLen
        const cx = ax + vx * f
        const cz = az + vz * f
        for (let s = 1; s >= -1; s -= 2) {
          const x = cx + nx * s
          const z = cz + nz * s
          if ((hasWater && pointInAreas(x, z, inp.water)) || (hasParks && pointInAreas(x, z, inp.parks))) continue
          tmp.x0 = x - 0.6; tmp.z0 = z - 0.6; tmp.x1 = x + 0.6; tmp.z1 = z + 0.6
          if (obs && overlapsObstacle(tmp, inp)) continue
          if (blockedByRoad(tmp, inp, 0.4)) continue
          spots.push({ x, z })
        }
      }
      carry = (carry - len) % spacing
      if (carry < 0) carry += spacing
    }
  }
  return spots
}
