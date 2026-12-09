// 地图查询：某个点是不是水面、是不是在地面道路上。玩家移动时每帧用到，只查所在分块
import { chunkKey, chunkOf } from './chunks.ts'
import type { AreaPiece } from './data.ts'
import { pointInFlatRing } from './districts.ts'
import type { WorldData } from './WorldData.ts'

/** 缓存每个多边形外环的 AABB（避免重复遍历环顶点） */
export function areaBounds(p: AreaPiece): [number, number, number, number] {
  if (p.bounds) return p.bounds
  const r = p.polygon[0]!
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < r.length; i += 2) {
    const x = r[i]!, z = r[i + 1]!
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (z < z0) z0 = z
    if (z > z1) z1 = z
  }
  return (p.bounds = [x0, z0, x1, z1])
}

/** 点是否在某组多边形内（先用外接矩形粗筛，且不分配 slice） */
export function pointInAreas(x: number, z: number, areas: AreaPiece[]): boolean {
  for (let i = 0; i < areas.length; i++) {
    const a = areas[i]!
    const b = areaBounds(a)
    if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue
    const poly = a.polygon
    if (!pointInFlatRing(x, z, poly[0]!)) continue
    let inHole = false
    for (let h = 1; h < poly.length; h++) {
      if (pointInFlatRing(x, z, poly[h]!)) {
        inHole = true
        break
      }
    }
    if (!inHole) return true
  }
  return false
}

export function isWater(data: WorldData, x: number, z: number) {
  const list = data.water.chunks[chunkKey(chunkOf(x), chunkOf(z))]
  return !!list && pointInAreas(x, z, list)
}

/** 是否在地面道路（含过河小桥）的路面上；高架不算 */
export function onGroundRoad(data: WorldData, x: number, z: number) {
  const list = data.roads.chunks[chunkKey(chunkOf(x), chunkOf(z))]
  if (!list) return false
  const roads = data.roads.roads
  for (let k = 0; k < list.length; k++) {
    const [idx, pts] = list[k]!
    const info = roads[idx]!
    if (info.level > 0) continue
    const half = info.width * 0.5
    const half2 = half * half
    for (let i = 3; i < pts.length; i += 3) {
      const ax = pts[i - 3]!, az = pts[i - 2]!, dx = pts[i]! - ax, dz = pts[i + 1]! - az
      const len2 = dx * dx + dz * dz
      const t = len2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0
      const rx = x - (ax + t * dx)
      const rz = z - (az + t * dz)
      if (rx * rx + rz * rz <= half2) return true
    }
  }
  return false
}

/** 玩家能不能站在 (x, z)：世界范围内，不在水里（水上的地面道路、小桥、景点平台可以走）；onDeck 查景点平台 */
export function walkable(data: WorldData, x: number, z: number, onDeck: (x: number, z: number) => boolean = () => false) {
  const c = data.meta.chunks
  const s = data.meta.chunkSize
  if (x < c.minX * s || x >= (c.maxX + 1) * s || z < c.minZ * s || z >= (c.maxZ + 1) * s) return false
  return !isWater(data, x, z) || onGroundRoad(data, x, z) || onDeck(x, z)
}

/**
 * 离 (x, z) 最近的地面道路中心线上的点（查所在分块和周围一圈，最远 maxR 格）：
 * 返回点、到路面边缘还有多远（在路面上为负）、路宽；附近没有路返回 null
 */
export function nearestGroundRoad(data: WorldData, x: number, z: number, maxR = 60) {
  let best: { x: number; z: number; edge: number; width: number; dir: number } | null = null
  const maxR2 = maxR * maxR
  const roads = data.roads.roads
  const cx0 = chunkOf(x - maxR), cx1 = chunkOf(x + maxR)
  const cz0 = chunkOf(z - maxR), cz1 = chunkOf(z + maxR)
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cz = cz0; cz <= cz1; cz++) {
      const list = data.roads.chunks[chunkKey(cx, cz)]
      if (!list) continue
      for (let k = 0; k < list.length; k++) {
        const [idx, pts] = list[k]!
        const info = roads[idx]!
        if (info.level > 0) continue
        const half = info.width * 0.5
        for (let i = 3; i < pts.length; i += 3) {
          const ax = pts[i - 3]!, az = pts[i - 2]!, vx = pts[i]! - ax, vz = pts[i + 1]! - az
          const len2 = vx * vx + vz * vz
          const t = len2 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / len2)) : 0
          const px = ax + t * vx
          const pz = az + t * vz
          const rx = x - px, rz = z - pz
          const d2 = rx * rx + rz * rz
          if (d2 > maxR2) continue
          const d = Math.sqrt(d2)
          const edge = d - half
          if (!best || edge < best.edge) best = { x: px, z: pz, edge, width: info.width, dir: Math.atan2(vz, vx) }
        }
      }
    }
  }
  return best
}

/** 在地面道路或者路边人行道上（离路面边缘 margin 格以内） */
export function nearGroundRoad(data: WorldData, x: number, z: number, margin = 2.5) {
  const r = nearestGroundRoad(data, x, z, margin + 8)
  return !!r && r.edge <= margin
}
