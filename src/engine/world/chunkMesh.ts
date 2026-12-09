// 分块几何生成：烘焙数据 → 顶点数组。纯函数（数据进、TypedArray 出），可在 Web Worker 中运行。
// 坐标是游戏格；道路宽度、高架尺寸按人物尺度（docs/03 第 3 节）
import { ShapeUtils, Vector2 } from 'three/webgpu'
import { GeoBuilder, rgb as hex, type GeometryData, type RGB } from '../build/geometry.ts'
import type { Box } from '../geo/CollisionWorld.ts'
import type { AreaPiece, FlatPolygon, RoadInfo, RoadPiece } from './data.ts'

export type { GeometryData }

// ---------------------------------------------------------------- 面状图层

const toVec = (ring: number[]) => {
  const out: Vector2[] = new Array(ring.length >> 1)
  for (let i = 0, k = 0; i < ring.length; i += 2, k++) out[k] = new Vector2(ring[i], ring[i + 1])
  return out
}

function flatArea(r: number[]) {
  let a = 0
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += (r[j]! - r[i]!) * (r[j + 1]! + r[i + 1]!)
  return a * 0.5
}

/** 离线 / 运行时共用：多边形三角化并统一绕向为 x-z 平面朝上，返回顶点索引 */
export function triangulatePolygon(polygon: FlatPolygon): Uint16Array | Uint32Array {
  const [outer, ...holes] = polygon
  if (!outer || outer.length < 6) return new Uint16Array(0)
  const contour = toVec(outer)
  const holeVecs: Vector2[][] = []
  for (let i = 0; i < holes.length; i++) {
    const h = holes[i]!
    if (h.length >= 6) holeVecs.push(toVec(h))
  }
  const tris = ShapeUtils.triangulateShape(contour, holeVecs)
  const pts: Vector2[] = holeVecs.length ? [...contour, ...holeVecs.flat()] : contour
  const out = pts.length <= 65535 ? new Uint16Array(tris.length * 3) : new Uint32Array(tris.length * 3)
  let k = 0
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i]!
    const a = t[0]!, b = t[1]!, cc = t[2]!
    const ax = pts[a]!, bx = pts[b]!, cx = pts[cc]!
    const cross = (bx.x - ax.x) * (cx.y - ax.y) - (bx.y - ax.y) * (cx.x - ax.x)
    out[k++] = a
    if (cross > 0) {
      out[k++] = cc
      out[k++] = b
    } else {
      out[k++] = b
      out[k++] = cc
    }
  }
  return out
}

/** 公园、水面等贴地多边形：三角化后放在高度 y，按 kind 上色；若带预烘焙 tris 则跳过三角化 */
export function buildAreas(pieces: AreaPiece[], y: number, colors: Record<string, number>, fallback: number): GeometryData | null {
  if (!pieces.length) return null
  const g = new GeoBuilder()
  // 大的先画、小的后画：公园里套绿地这类重叠的面，后画的小块在深度相同时盖住大块
  const sorted = pieces.length > 1 ? pieces.map((p) => ({ p, a: Math.abs(flatArea(p.polygon[0] ?? [])) })).sort((x, y) => y.a - x.a) : [{ p: pieces[0]!, a: 0 }]
  for (let s = 0; s < sorted.length; s++) {
    const p = sorted[s]!.p
    const poly = p.polygon
    const outer = poly[0]
    if (!outer || outer.length < 6) continue
    const c = hex(colors[p.kind] ?? fallback)
    const base = g.vertexCount
    if (p.tris) {
      // 预烘焙路径：零 Vector2 分配、跳过 ShapeUtils 三角化
      for (let r = 0; r < poly.length; r++) {
        const ring = poly[r]!
        if (r > 0 && ring.length < 6) continue
        for (let i = 0; i < ring.length; i += 2) g.vertex(ring[i]!, y, ring[i + 1]!, 0, 1, 0, c)
      }
      const tris = p.tris
      g.reserve(0, tris.length)
      for (let i = 0; i < tris.length; i += 3) g.triIdx(base + tris[i]!, base + tris[i + 1]!, base + tris[i + 2]!)
      continue
    }
    const contour = toVec(outer)
    const holeVecs: Vector2[][] = []
    for (let i = 1; i < poly.length; i++) {
      const h = poly[i]!
      if (h.length >= 6) holeVecs.push(toVec(h))
    }
    const tris = ShapeUtils.triangulateShape(contour, holeVecs)
    const pts = holeVecs.length ? [...contour, ...holeVecs.flat()] : contour
    g.reserve(pts.length, tris.length * 3)
    for (let i = 0; i < pts.length; i++) {
      const v = pts[i]!
      g.vertex(v.x, y, v.y, 0, 1, 0, c)
    }
    // x 向东、z 向南、y 向上：从上往下看，三角形要按顺时针（x-z 平面）才朝上
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i]!
      const a = t[0]!, b = t[1]!, cc = t[2]!
      const ax = pts[a]!, bx = pts[b]!, cx = pts[cc]!
      const cross = (bx.x - ax.x) * (cx.y - ax.y) - (bx.y - ax.y) * (cx.x - ax.x)
      if (cross > 0) g.triIdx(base + a, base + cc, base + b)
      else g.triIdx(base + a, base + b, base + cc)
    }
  }
  return g.build()
}

// ---------------------------------------------------------------- 道路

export const ROAD_STYLE = {
  /** 地面道路比地面高一点（配合材质的深度偏移防闪烁） */
  lift: 0.06,
  deckThickness: 1.2,
  parapetHeight: 0.7,
  parapetWidth: 0.35,
  pierSpacing: 12,
  pierSize: 1.8,
  /** 低于这个高度不放桥墩（匝道落地段） */
  pierMinHeight: 2.5,
  colors: {
    motorway: 0x55585e,
    trunk: 0x55585e,
    primary: 0x5d6066,
    secondary: 0x676a6f,
    link: 0x5a5d62,
    bridge: 0x8f8b84,
    concrete: 0xb9b5ab,
    parapet: 0xd4d0c6
  }
}

export interface Frame {
  /** 中心线顶点 [x, z, h] */
  pts: number[][]
  /** 每个顶点的左右偏移向量（已乘半宽和斜接系数） */
  off: number[][]
}

// 折线 → 每个顶点的左侧偏移（斜接，系数上限 2.5，急弯处不会刺得太长）。地铁轨道也用
export function frame(flat: number[], halfWidth: number): Frame | null {
  const pts: number[][] = []
  for (let i = 0; i < flat.length; i += 3) {
    const x = flat[i]!, z = flat[i + 1]!, h = flat[i + 2]!
    const last = pts[pts.length - 1]
    if (last) {
      const dx = x - last[0]!, dz = z - last[1]!
      if (dx * dx + dz * dz < 1e-6) continue
    }
    pts.push([x, z, h])
  }
  const n = pts.length
  if (n < 2) return null
  const segNx = new Float64Array(n - 1)
  const segNz = new Float64Array(n - 1)
  for (let i = 1; i < n; i++) {
    const dx = pts[i]![0]! - pts[i - 1]![0]!
    const dz = pts[i]![1]! - pts[i - 1]![1]!
    const inv = 1 / Math.hypot(dx, dz)
    // 左侧法线（面向前进方向，x 东 z 南）
    segNx[i - 1] = dz * inv
    segNz[i - 1] = -dx * inv
  }
  const off: number[][] = new Array(n)
  for (let i = 0; i < n; i++) {
    const ai = i > 0 ? i - 1 : 0
    const bi = i < n - 1 ? i : n - 2
    const anx = segNx[ai]!, anz = segNz[ai]!
    const bnx = segNx[bi]!, bnz = segNz[bi]!
    let nx = anx + bnx
    let nz = anz + bnz
    const len = Math.hypot(nx, nz) || 1
    nx /= len
    nz /= len
    const k = Math.min(2.5, 1 / Math.max(0.4, nx * bnx + nz * bnz))
    const m = halfWidth * k
    off[i] = [nx * m, nz * m]
  }
  return { pts, off }
}

function roadColor(info: RoadInfo): RGB {
  const c = ROAD_STYLE.colors
  if (info.bridge) return hex(c.bridge)
  if (info.class.endsWith('_link')) return hex(c.link)
  return hex(c[info.class as 'motorway'] ?? c.secondary)
}

/**
 * 地面道路（含过河小桥）：贴地的路面带。onWater 判断一点在不在水面上，传了才给小桥加护栏：
 * 只在河面上方（两头各伸到岸边一点）、只画外侧（上下行两幅桥并排时中间不画），两头立桥头柱
 */
export function buildGroundRoads(pieces: RoadPiece[], roads: RoadInfo[], onWater?: (x: number, z: number) => boolean, skipRails = false): GeometryData | null {
  if (!pieces.length) return null
  const g = new GeoBuilder()
  const decks: { k: number; flat: number[]; half: number }[] = []
  if (onWater && !skipRails) {
    for (let k = 0; k < pieces.length; k++) {
      const [idx, flat] = pieces[k]!
      const info = roads[idx]!
      if (info.bridge && info.level <= 0) decks.push({ k, flat, half: info.width * 0.5 })
    }
  }
  for (let k = 0; k < pieces.length; k++) {
    const [idx, flat] = pieces[k]!
    const info = roads[idx]!
    if (info.level > 0) continue
    const f = frame(flat, info.width * 0.5)
    if (!f) continue
    const col = roadColor(info)
    const y = ROAD_STYLE.lift + (info.bridge ? 0.04 : 0)
    const pts = f.pts
    const off = f.off
    for (let i = 1; i < pts.length; i++) {
      const pa = pts[i - 1]!, pb = pts[i]!
      const oa = off[i - 1]!, ob = off[i]!
      const ax = pa[0]!, az = pa[1]!, bx = pb[0]!, bz = pb[1]!
      const aox = oa[0]!, aoz = oa[1]!, box = ob[0]!, boz = ob[1]!
      g.quadRaw(ax - aox, y, az - aoz, bx - box, y, bz - boz, bx + box, y, bz + boz, ax + aox, y, az + aoz, 0, 1, 0, col)
    }
    if (info.bridge && onWater && !skipRails) {
      // 护栏外侧这一点落在另一幅桥面上，说明两幅桥并排
      const onOtherDeck = (x: number, z: number) => {
        for (let di = 0; di < decks.length; di++) {
          const d = decks[di]!
          if (d.k !== k && distSqToFlat(d.flat, x, z) <= (d.half + 0.2) * (d.half + 0.2)) return true
        }
        return false
      }
      bridgeRails(g, resample(f, 2), y, onWater, onOtherDeck)
    }
  }
  return g.build()
}

/** 点到折线（[x, z, h, ...]）的平方距离 */
function distSqToFlat(flat: number[], x: number, z: number) {
  let best = Infinity
  for (let i = 3; i < flat.length; i += 3) {
    const ax = flat[i - 3]!, az = flat[i - 2]!, vx = flat[i]! - ax, vz = flat[i + 1]! - az
    const l2 = vx * vx + vz * vz
    const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / l2)) : 0
    const rx = x - ax - t * vx
    const rz = z - az - t * vz
    const d2 = rx * rx + rz * rz
    if (d2 < best) best = d2
  }
  return best
}

/** 把 frame 的每一段切成不超过 step 格的小段（偏移向量线性插值），护栏才能按段决定画不画 */
function resample(f: Frame, step: number): Frame {
  const pts: number[][] = [f.pts[0]!]
  const off: number[][] = [f.off[0]!]
  for (let i = 1; i < f.pts.length; i++) {
    const a = f.pts[i - 1]!, b = f.pts[i]!, oa = f.off[i - 1]!, ob = f.off[i]!
    const n = Math.max(1, Math.ceil(Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!) / step))
    for (let j = 1; j <= n; j++) {
      const t = j / n
      pts.push([a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t, a[2]! + (b[2]! - a[2]!) * t])
      off.push([oa[0]! + (ob[0]! - oa[0]!) * t, oa[1]! + (ob[1]! - oa[1]!) * t])
    }
  }
  return { pts, off }
}

/** 过河小桥的护栏和桥头柱（见 buildGroundRoads） */
function bridgeRails(g: GeoBuilder, f: Frame, deckY: number, onWater: (x: number, z: number) => boolean, onOtherDeck: (x: number, z: number) => boolean) {
  const s = ROAD_STYLE
  const n = f.pts.length - 1
  // 每一小段的中心和两侧外缘，有一点在水面上就算“在河上”；再往两头各延一段（伸到岸边）
  const wet = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const a = f.pts[i]!, b = f.pts[i + 1]!, o = f.off[i]!
    const cx = (a[0]! + b[0]!) * 0.5, cz = (a[1]! + b[1]!) * 0.5
    if (onWater(cx, cz) || onWater(cx + o[0]!, cz + o[1]!) || onWater(cx - o[0]!, cz - o[1]!)) wet[i] = 1
  }
  const over = new Uint8Array(n)
  for (let i = 0; i < n; i++) over[i] = wet[i]! || (i > 0 ? wet[i - 1]! : 0) || (i + 1 < n ? wet[i + 1]! : 0)
  const post = hex(s.colors.parapet)
  const keep = new Uint8Array(n)
  for (const side of [1, -1]) {
    for (let i = 0; i < n; i++) {
      if (!over[i]) {
        keep[i] = 0
        continue
      }
      const a = f.pts[i]!, b = f.pts[i + 1]!, o = f.off[i]!
      const len = Math.hypot(o[0]!, o[1]!) || 1
      const out = (len + s.parapetWidth + 0.8) / len
      keep[i] = onOtherDeck((a[0]! + b[0]!) * 0.5 + o[0]! * side * out, (a[1]! + b[1]!) * 0.5 + o[1]! * side * out) ? 0 : 1
    }
    // 连续要画的段落成一截护栏，两头立桥头柱
    for (let i = 0; i < n; ) {
      if (!keep[i]) {
        i++
        continue
      }
      let j = i
      while (j < n && keep[j]) j++
      addParapets(g, { pts: f.pts.slice(i, j + 1), off: f.off.slice(i, j + 1) }, 0, deckY, [side])
      for (const e of [i, j]) {
        const p = f.pts[e]!, o = f.off[e]!
        const len = Math.hypot(o[0]!, o[1]!) || 1
        const r = (len - s.parapetWidth * 0.5) / len
        const px = p[0]! + o[0]! * side * r
        const pz = p[1]! + o[1]! * side * r
        g.box(px - 0.3, deckY, pz - 0.3, px + 0.3, deckY + s.parapetHeight + 0.45, pz + 0.3, post)
      }
      i = j
    }
  }
}

// 护栏：沿两侧边缘的矮墙（外侧面、内侧面、顶面）
function addParapets(g: GeoBuilder, f: Frame, bottomDrop: number, deckY: number | null, sides = [1, -1]) {
  const s = ROAD_STYLE
  const col = hex(s.colors.parapet)
  const pts = f.pts
  const off = f.off
  for (let si = 0; si < sides.length; si++) {
    const side = sides[si]!
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1]!, p1 = pts[i]!
      const y0 = deckY ?? p0[2]!
      const y1 = deckY ?? p1[2]!
      const o0x = off[i - 1]![0]! * side, o0z = off[i - 1]![1]! * side
      const o1x = off[i]![0]! * side, o1z = off[i]![1]! * side
      const inv0 = 1 / (Math.hypot(o0x, o0z) || 1)
      const inv1 = 1 / (Math.hypot(o1x, o1z) || 1)
      const nx = o0x * inv0, nz = o0z * inv0
      // 外缘、内缘（向路中心缩进护栏宽度）
      const out0x = p0[0]! + o0x, out0z = p0[1]! + o0z
      const out1x = p1[0]! + o1x, out1z = p1[1]! + o1z
      const in0x = out0x - nx * s.parapetWidth, in0z = out0z - nz * s.parapetWidth
      const in1x = out1x - o1x * inv1 * s.parapetWidth, in1z = out1z - o1z * inv1 * s.parapetWidth
      const top0 = y0 + s.parapetHeight
      const top1 = y1 + s.parapetHeight
      if (side === 1) {
        g.quadRaw(out0x, y0 - bottomDrop, out0z, out0x, top0, out0z, out1x, top1, out1z, out1x, y1 - bottomDrop, out1z, nx, 0, nz, col)
        g.quadRaw(in0x, top0, in0z, in0x, y0, in0z, in1x, y1, in1z, in1x, top1, in1z, -nx, 0, -nz, col)
        g.quadRaw(out0x, top0, out0z, in0x, top0, in0z, in1x, top1, in1z, out1x, top1, out1z, 0, 1, 0, col)
      } else {
        g.quadRaw(out1x, y1 - bottomDrop, out1z, out1x, top1, out1z, out0x, top0, out0z, out0x, y0 - bottomDrop, out0z, nx, 0, nz, col)
        g.quadRaw(in1x, top1, in1z, in1x, y1, in1z, in0x, y0, in0z, in0x, top0, in0z, -nx, 0, -nz, col)
        g.quadRaw(out1x, top1, out1z, in1x, top1, in1z, in0x, top0, in0z, out0x, top0, out0z, 0, 1, 0, col)
      }
    }
  }
}

/** 高架：桥面（含厚度、底面）、护栏、桥墩，写入给定 GeoBuilder（可与地铁高架合并进同一网格） */
export function appendElevated(g: GeoBuilder, pieces: RoadPiece[], roads: RoadInfo[], colliders?: Box[], skipPier?: (x: number, z: number) => boolean) {
  const s = ROAD_STYLE
  const concrete = hex(s.colors.concrete)
  for (let k = 0; k < pieces.length; k++) {
    const [idx, flat] = pieces[k]!
    const info = roads[idx]!
    if (info.level === 0) continue
    const f = frame(flat, info.width * 0.5)
    if (!f) continue
    const top = roadColor(info)
    let carried = 0
    const pts = f.pts
    const off = f.off
    for (let i = 1; i < pts.length; i++) {
      const pa = pts[i - 1]!, pb = pts[i]!
      const oa = off[i - 1]!, ob = off[i]!
      const ax = pa[0]!, az = pa[1]!, ah = pa[2]!
      const bx = pb[0]!, bz = pb[1]!, bh = pb[2]!
      const aox = oa[0]!, aoz = oa[1]!, box = ob[0]!, boz = ob[1]!
      const lax = ax + aox, laz = az + aoz
      const rax = ax - aox, raz = az - aoz
      const lbx = bx + box, lbz = bz + boz
      const rbx = bx - box, rbz = bz - boz
      // 路面
      g.quadRaw(rax, ah, raz, rbx, bh, rbz, lbx, bh, lbz, lax, ah, laz, 0, 1, 0, top)
      // 底面
      const da = ah - s.deckThickness
      const db = bh - s.deckThickness
      g.quadRaw(lax, da, laz, lbx, db, lbz, rbx, db, rbz, rax, da, raz, 0, -1, 0, concrete)
      // 桥墩：沿中心线每隔 pierSpacing 一个
      const segLen = Math.hypot(bx - ax, bz - az)
      let d = s.pierSpacing - carried
      while (d <= segLen) {
        const t = d / segLen
        const h = ah + (bh - ah) * t - s.deckThickness
        const px = ax + (bx - ax) * t
        const pz = az + (bz - az) * t
        if (h + s.deckThickness > s.pierMinHeight && !skipPier?.(px, pz)) {
          const hs = s.pierSize * 0.5
          g.box(px - hs, 0, pz - hs, px + hs, h, pz + hs, concrete)
          colliders?.push({ x0: px - hs, y0: 0, z0: pz - hs, x1: px + hs, y1: h, z1: pz + hs })
        }
        d += s.pierSpacing
      }
      carried = (carried + segLen) % s.pierSpacing
    }
    addParapets(g, f, s.deckThickness, null)
  }
}

/** 高架：桥面（含厚度、底面）、护栏、桥墩，合并成一个网格；桥墩的碰撞盒写进 colliders */
export function buildElevated(pieces: RoadPiece[], roads: RoadInfo[], colliders?: Box[], skipPier?: (x: number, z: number) => boolean): GeometryData | null {
  if (!pieces.length) return null
  const g = new GeoBuilder()
  appendElevated(g, pieces, roads, colliders, skipPier)
  return g.build()
}
