// 行车轨迹：真实里程 ↔ 游戏坐标。列车按里程定位车头，车厢按游戏里的弧长往后排
import type { MetroService } from './data.ts'

export interface PathPoint {
  x: number
  z: number
  h: number
  /** 前进方向（弧度，atan2(dz, dx)） */
  angle: number
}

export class ServicePath {
  private readonly x: Float64Array
  private readonly z: Float64Array
  private readonly h: Float64Array
  private readonly km: Float64Array
  /** 游戏坐标下的累计弧长（格） */
  private readonly arc: Float64Array
  readonly length: number
  /** 整条轨迹的水平外接矩形和高度范围（用于 trainsNear 快速剔除） */
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
  readonly minH: number
  readonly maxH: number
  /** 地上段（h > -0.5）的水平外接矩形和里程区间 [km0, km1, ...]；纯地下交路为空 */
  readonly sMinX: number
  readonly sMaxX: number
  readonly sMinZ: number
  readonly sMaxZ: number
  readonly surfaceKm: Float64Array

  constructor(s: MetroService) {
    const n = s.path.length / 4
    this.x = new Float64Array(n)
    this.z = new Float64Array(n)
    this.h = new Float64Array(n)
    this.km = new Float64Array(n)
    this.arc = new Float64Array(n)
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    let sMinX = Infinity, sMaxX = -Infinity, sMinZ = Infinity, sMaxZ = -Infinity
    let minH = Infinity, maxH = -Infinity
    const spans: number[] = []
    let openStart = -1
    for (let i = 0; i < n; i++) {
      const px = s.path[i * 4]!
      const pz = s.path[i * 4 + 1]!
      const ph = s.path[i * 4 + 2]!
      const pk = s.path[i * 4 + 3]!
      this.x[i] = px
      this.z[i] = pz
      this.h[i] = ph
      this.km[i] = pk
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (pz < minZ) minZ = pz
      if (pz > maxZ) maxZ = pz
      if (ph < minH) minH = ph
      if (ph > maxH) maxH = ph
      if (i) this.arc[i] = this.arc[i - 1]! + Math.hypot(px - this.x[i - 1]!, pz - this.z[i - 1]!)
      const above = ph > -0.5
      if (above) {
        if (px < sMinX) sMinX = px
        if (px > sMaxX) sMaxX = px
        if (pz < sMinZ) sMinZ = pz
        if (pz > sMaxZ) sMaxZ = pz
        if (openStart < 0) {
          openStart = i > 0 ? this.km[i - 1]! : pk
          if (i > 0) {
            const bx = this.x[i - 1]!, bz = this.z[i - 1]!
            if (bx < sMinX) sMinX = bx
            if (bx > sMaxX) sMaxX = bx
            if (bz < sMinZ) sMinZ = bz
            if (bz > sMaxZ) sMaxZ = bz
          }
        }
      } else if (openStart >= 0) {
        if (px < sMinX) sMinX = px
        if (px > sMaxX) sMaxX = px
        if (pz < sMinZ) sMinZ = pz
        if (pz > sMaxZ) sMaxZ = pz
        spans.push(openStart, pk)
        openStart = -1
      }
    }
    if (openStart >= 0 && n > 0) spans.push(openStart, this.km[n - 1]!)
    this.length = this.arc[n - 1] ?? 0
    this.minX = minX
    this.maxX = maxX
    this.minZ = minZ
    this.maxZ = maxZ
    this.sMinX = sMinX
    this.sMaxX = sMaxX
    this.sMinZ = sMinZ
    this.sMaxZ = sMaxZ
    this.minH = minH
    this.maxH = maxH
    this.surfaceKm = new Float64Array(spans)
  }

  /** 真实里程 → 游戏弧长 */
  kmToArc(km: number) {
    return this.lerp(this.km, this.arc, km)
  }

  /** 真实里程 → 仅取位置与高度（免 atan2 与对象分配，供 trainsNear 热路径使用） */
  posAtKm(km: number, out: { x: number; z: number; h: number; arc: number }) {
    const n = this.km.length
    if (n === 0) {
      out.x = out.z = out.h = out.arc = 0
      return
    }
    if (km <= this.km[0]!) {
      out.x = this.x[0]!
      out.z = this.z[0]!
      out.h = this.h[0]!
      out.arc = this.arc[0]!
      return
    }
    if (km >= this.km[n - 1]!) {
      out.x = this.x[n - 1]!
      out.z = this.z[n - 1]!
      out.h = this.h[n - 1]!
      out.arc = this.arc[n - 1]!
      return
    }
    const i = search(this.km, km)
    const span = this.km[i + 1]! - this.km[i]!
    const f = span > 0 ? (km - this.km[i]!) / span : 0
    out.x = this.x[i]! + (this.x[i + 1]! - this.x[i]!) * f
    out.z = this.z[i]! + (this.z[i + 1]! - this.z[i]!) * f
    out.h = this.h[i]! + (this.h[i + 1]! - this.h[i]!) * f
    out.arc = this.arc[i]! + (this.arc[i + 1]! - this.arc[i]!) * f
  }

  /** 游戏弧长处的位置、高度、方向 */
  at(arc: number): PathPoint {
    const n = this.arc.length
    const a = Math.max(0, Math.min(this.length, arc))
    let i = search(this.arc, a)
    if (i >= n - 1) i = n - 2
    const span = this.arc[i + 1]! - this.arc[i]!
    const f = span > 0 ? (a - this.arc[i]!) / span : 0
    const dx = this.x[i + 1]! - this.x[i]!
    const dz = this.z[i + 1]! - this.z[i]!
    return { x: this.x[i]! + dx * f, z: this.z[i]! + dz * f, h: this.h[i]! + (this.h[i + 1]! - this.h[i]!) * f, angle: Math.atan2(dz, dx) }
  }

  // 在单调数组 from 里找 v，按同样比例插值 to
  private lerp(from: Float64Array, to: Float64Array, v: number) {
    const n = from.length
    if (v <= from[0]!) return to[0]!
    if (v >= from[n - 1]!) return to[n - 1]!
    const i = search(from, v)
    const span = from[i + 1]! - from[i]!
    return to[i]! + (span > 0 ? (v - from[i]!) / span : 0) * (to[i + 1]! - to[i]!)
  }
}

// 最后一个 <= v 的下标
function search(a: Float64Array, v: number) {
  let lo = 0
  let hi = a.length - 1
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1
    if (a[m]! <= v) lo = m
    else hi = m - 1
  }
  return lo
}
