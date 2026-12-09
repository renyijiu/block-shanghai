// 景点共用的构件与选项常量：瓦色、灯光、中式屋顶/殿堂、围墙/护栏、路灯、牌坊、滨水步道、观景平台
import type { LandmarkContext, PartOptions } from '../../engine/city.ts'

export const TILE = 0x3a3b40
export const WARM = 0xffd79a
export const GOLD = 0xe0a82e
export const TEMPLE_RED = 0x9e2f22
export const YELLOW_WALL = 0xe4c46e
export const PAVE = 0x8d8a83
export const STEEL = 0xd0d4d8
export const NEON = [0xff3d6e, 0x37c8ff, 0xffd23a, 0x7cff6b, 0xff7a2f, 0xc77dff]
export const BRICK_GREY = [0x9c978d, 0xa8a297, 0x938e85, 0xaea89c]
export const PASTEL = [0xf2c6c2, 0xf7e3a6, 0xbfe0d0, 0xc8d6f0, 0xf4d6a8, 0xe0c8f0]

export const W0 = { windows: 0 } as const
export const FLAT = { windows: 0, collide: false } as const
export const SOLID = { windows: 0, collide: true } as const
export const UNDER = { windows: 0, collide: false, bottom: true } as const
export const LIGHT = { light: true } satisfies PartOptions
export const GLOW = { light: true, collide: false } as const

/** 以 (cx, cz) 为中心、宽 w 深 d 的轴对齐方块 */
export function boxAt(c: LandmarkContext, cx: number, cz: number, w: number, d: number, y0: number, y1: number, color: number, o: PartOptions = {}) {
  c.box(cx - w / 2, y0, cz - d / 2, cx + w / 2, y1, cz + d / 2, color, o)
}

/** 矩形四边围栏 / 墙体 / 灯带（inside=true 往里缩厚 t；skip 可跳过任意一边，用于三面栏杆或敞口） */
export function rectRing(
  c: LandmarkContext,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y0: number,
  y1: number,
  t: number,
  color: number,
  o: PartOptions = W0,
  skip?: 'x-' | 'x+' | 'z-' | 'z+'
) {
  if (skip !== 'z-') c.box(x0, y0, z0, x1, y1, z0 + t, color, o)
  if (skip !== 'z+') c.box(x0, y0, z1 - t, x1, y1, z1, color, o)
  if (skip !== 'x-') c.box(x0, y0, z0 + t, x0 + t, y1, z1 - t, color, o)
  if (skip !== 'x+') c.box(x1 - t, y0, z0 + t, x1, y1, z1 - t, color, o)
}

/** 带压顶的围墙段列表（寺庙黄墙、园林白墙等） */
export function wallCourse(
  c: LandmarkContext,
  segs: readonly (readonly [number, number, number, number])[],
  h: number,
  wallColor: number,
  cap?: { color: number; h: number; overhang?: number }
) {
  const ov = cap?.overhang ?? 0.15
  for (const [x0, z0, x1, z1] of segs) {
    c.box(x0, 0, z0, x1, h, z1, wallColor, W0)
    if (cap) c.box(x0 - ov, h, z0 - ov, x1 + ov, h + cap.h, z1 + ov, cap.color, FLAT)
  }
}

/** 观景平台 + 可选护栏（登记可走 platform 并在四周立护栏防掉落） */
export function deckRail(
  c: LandmarkContext,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y: number,
  railH: number,
  railColor: number,
  o: PartOptions = SOLID,
  t = 0.3,
  skip?: 'x-' | 'x+' | 'z-' | 'z+'
) {
  c.platform(x0, z0, x1, z1, y)
  rectRing(c, x0, z0, x1, z1, y, y + railH, t, railColor, o, skip)
}

/** 路灯：灯杆 + 顶部暖光灯头 */
export function lamp(c: LandmarkContext, x: number, z: number, h = 3.5, y0 = 0, r = 0.35, poleR = 0.12) {
  boxAt(c, x, z, poleR * 2, poleR * 2, y0, y0 + h, 0x4a4d52, W0)
  boxAt(c, x, z, r * 2, r * 2, y0 + h, y0 + h + Math.min(0.6, r), 0xfff1c9, GLOW)
}

/** 滨水步道：地面铺装 + 临水栏杆 + 沿线一排路灯（可选长椅） */
export function promenade(
  c: LandmarkContext,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  o: { rail?: number; lampZ?: number; lampH?: number; step?: number; benchZ?: number; glow?: boolean } = {}
) {
  c.box(x0, 0, z0, x1, 0.05, z1, 0xb9a98e, FLAT)
  c.box(x0, 0, z1, x1, 1, z1 + 0.3, o.rail ?? 0x5a5d62, W0)
  if (o.lampZ !== undefined) {
    const step = o.step ?? 8
    for (let x = x0 + 2; x <= x1 - 2; x += step) {
      if (o.glow === false) boxAt(c, x, o.lampZ, 0.24, 0.24, 0, o.lampH ?? 3.6, 0x4a4d52, W0)
      else lamp(c, x, o.lampZ, o.lampH ?? 3.5)
      if (o.benchZ !== undefined) c.box(x + 2, 0, o.benchZ, x + 4, 0.6, o.benchZ + 0.6, 0x8a6a4a, W0)
    }
  }
}

/** 街口牌坊：双柱 + 横额 + 可选红色匾额 / 飞檐瓦顶 */
export function paifang(c: LandmarkContext, cx: number, cz: number, span: number, h: number, along: 'x' | 'z', o: { roof?: boolean; sign?: boolean } = {}) {
  const half = span / 2
  const lintelY = h - 0.6
  for (const s of [-1, 1]) {
    const [px, pz] = along === 'x' ? [cx + s * half, cz] : [cx, cz + s * half]
    boxAt(c, px, pz, 0.55, 0.55, 0, h, 0x6b6560, W0)
  }
  const [w, d] = along === 'x' ? [span + 1, 0.7] : [1, span + 1]
  boxAt(c, cx, cz, w, d, lintelY, h + 0.3, 0x5a5550, UNDER)
  if (o.sign) {
    const [sw, sd] = along === 'x' ? [span * 0.8, 0.12] : [0.12, span * 0.7]
    boxAt(c, along === 'x' ? cx : cx + 0.55, along === 'x' ? cz + 0.4 : cz, sw, sd, lintelY + 0.15, h + 0.1, 0xc8282a, GLOW)
  }
  if (o.roof) chineseRoof(c, cx, cz, along === 'x' ? span + 1.8 : 2, along === 'x' ? 1.6 : span + 1.4, h + 0.3, 2)
}

/** 悬挂红灯笼 */
export function lantern(c: LandmarkContext, x: number, y: number, z: number, r = 0.15, h = 0.4) {
  boxAt(c, x, z, r * 2, r * 2, y, y + h, 0xff4a3a, GLOW)
}

/** 车站雨棚：一排顶棚加等距立柱 */
export function canopy(c: LandmarkContext, axis: 'x' | 'z', pos: number, from: number, to: number, hw: number, y: number, step: number, roof: number, post: number, y0 = 0) {
  if (axis === 'x') {
    c.box(from, y, pos - hw, to, y + 0.35, pos + hw, roof, UNDER)
    for (let u = from + 4; u <= to - 4; u += step) boxAt(c, u, pos, 0.3, 0.3, y0, y, post, W0)
  } else {
    c.box(pos - hw, y, from, pos + hw, y + 0.35, to, roof, UNDER)
    for (let u = from + 4; u <= to - 4; u += step) boxAt(c, pos, u, 0.3, 0.3, y0, y, post, W0)
  }
}

// 中式屋顶：几层逐渐收小的瓦顶，最下一层四角起翘（飞檐）
export function chineseRoof(c: LandmarkContext, cx: number, cz: number, w: number, d: number, y: number, tiers: number, color = TILE) {
  for (let i = 0; i < tiers; i++) {
    const k = 1 - i * 0.28
    boxAt(c, cx, cz, w * k, d * k, y + i * 0.7, y + i * 0.7 + 0.45, color, FLAT)
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const x = cx + sx * (w / 2)
      const z = cz + sz * (d / 2)
      c.box(Math.min(x, x + sx * 0.7), y + 0.3, Math.min(z, z + sz * 0.7), Math.max(x, x + sx * 0.7), y + 0.9, Math.max(z, z + sz * 0.7), color, FLAT)
    }
  }
  boxAt(c, cx, cz, w * (1 - (tiers - 1) * 0.28), 0.4, y + tiers * 0.7 - 0.25, y + tiers * 0.7 + 0.2, color, FLAT)
}

/** 中式殿堂：台基、红柱墙身、重檐（eaves 层屋顶） */
export function hall(c: LandmarkContext, cx: number, cz: number, w: number, d: number, h: number, wall: number, eaves = 1, roof = TILE) {
  boxAt(c, cx, cz, w + 1.2, d + 1.2, 0, 0.4, 0xb5ad9e, W0)
  boxAt(c, cx, cz, w, d, 0.4, h, wall, { windows: 0.35 })
  for (let e = 0; e < eaves; e++) chineseRoof(c, cx, cz, w + 3 - e * 3, d + 3 - e * 3, h + e * 2.2, 3, roof)
}

/** 阶梯式双坡顶：屋脊沿 x 或 z */
export function stepRoof(c: LandmarkContext, x0: number, z0: number, x1: number, z1: number, y: number, h: number, color: number, along: 'x' | 'z', n = 3) {
  for (let i = 0; i < n; i++) {
    const k = (0.5 * i) / n
    const y0 = y + (h * i) / n
    const y1 = y + (h * (i + 1)) / n
    if (along === 'x') {
      const d = (z1 - z0) * k
      c.box(x0 - 0.15, y0, z0 + d - 0.15, x1 + 0.15, y1, z1 - d + 0.15, color, FLAT)
    } else {
      const d = (x1 - x0) * k
      c.box(x0 + d - 0.15, y0, z0 - 0.15, x1 - d + 0.15, y1, z1 + 0.15, color, FLAT)
    }
  }
}

export type Face = 'x+' | 'x-' | 'z+' | 'z-'

/** 一排石库门：青砖墙夹红砖腰线、石门框、乌漆门、黑瓦双坡顶 */
export function shikumenRow(c: LandmarkContext, x0: number, z0: number, x1: number, z1: number, face: Face, seed: number, o: { signs?: boolean } = {}) {
  const alongX = face[0] === 'z'
  const sgn = face[1] === '+' ? 1 : -1
  const [a0, a1] = alongX ? [x0, x1] : [z0, z1]
  const n = Math.max(1, Math.round((a1 - a0) / 3))
  const step = (a1 - a0) / n
  const front = alongX ? (sgn > 0 ? z1 : z0) : sgn > 0 ? x1 : x0
  for (let i = 0; i < n; i++) {
    const r = (seed * 7 + i * 13) % 17
    const h = 3.6 + (r % 4) * 0.45
    const b0 = a0 + i * step
    const b1 = b0 + step
    const mid = (b0 + b1) / 2
    const [ux0, uz0, ux1, uz1] = alongX ? [b0 + 0.05, z0, b1 - 0.05, z1] : [x0, b0 + 0.05, x1, b1 - 0.05]
    c.box(ux0, 0, uz0, ux1, h, uz1, BRICK_GREY[r % BRICK_GREY.length]!, { windows: 0.5 })
    const facePart = (u0: number, u1: number, y0: number, y1: number, d: number, color: number, opt: PartOptions = {}) => {
      const [p0, p1] = sgn > 0 ? [front, front + d] : [front - d, front]
      if (alongX) c.box(mid + u0, y0, p0, mid + u1, y1, p1, color, { ...FLAT, ...opt })
      else c.box(p0, y0, mid + u0, p1, y1, mid + u1, color, { ...FLAT, ...opt })
    }
    facePart(-step / 2 + 0.05, step / 2 - 0.05, 1.25, 1.45, 0.06, 0xa5523a)
    facePart(-step / 2 + 0.05, step / 2 - 0.05, h - 0.55, h - 0.35, 0.06, 0xa5523a)
    facePart(-0.7, 0.7, 0, 2.3, 0.12, 0xd8cfbe)
    facePart(-0.45, 0.45, 0, 2.0, 0.18, 0x1d1b19)
    facePart(-0.85, 0.85, 2.3, 2.75, 0.2, 0xcfc4ae)
    if (o.signs && r % 3 !== 0) facePart(-1.15, -0.8, 1.6, 3.0, 0.35, NEON[r % NEON.length]!, LIGHT)
    stepRoof(c, ux0, uz0, ux1, uz1, h, 1.1, 0x4a4c52, alongX ? 'x' : 'z')
  }
}

/** 敞开的门殿：台基、两排红柱、檐枋和中式屋顶 */
export function gatePavilion(c: LandmarkContext, cx: number, cz: number, w: number, d: number, h: number, roof: number) {
  boxAt(c, cx, cz, w + 0.8, d + 0.8, 0, 0.3, 0xb5ad9e, W0)
  for (const sx of [-1, 1]) for (const k of [-1, -1 / 3, 1 / 3, 1]) boxAt(c, cx + (sx * w) / 2, cz + (k * d) / 2, 0.5, 0.5, 0.3, h, TEMPLE_RED, SOLID)
  boxAt(c, cx, cz, w + 0.2, d + 0.2, h - 0.6, h, TEMPLE_RED, UNDER)
  chineseRoof(c, cx, cz, w + 2.4, d + 2.4, h, 3, roof)
}

/** 一棵方块树：树干 + 树冠；tall 时是水杉那样的细高树 */
export function tree(c: LandmarkContext, x: number, z: number, h = 4, crown = 0x3f7d3a, tall = false) {
  boxAt(c, x, z, 0.4, 0.4, 0, h * 0.45, 0x6b4a32, W0)
  const opt = { windows: 0, collide: 'camera' as const }
  if (tall) {
    for (let i = 0; i < 3; i++) boxAt(c, x, z, 2.2 - i * 0.6, 2.2 - i * 0.6, h * (0.35 + i * 0.22), h * (0.6 + i * 0.22), crown, opt)
    return
  }
  boxAt(c, x, z, 2.6, 2.6, h * 0.45, h * 0.8, crown, opt)
  boxAt(c, x, z, 1.6, 1.6, h * 0.8, h, crown, opt)
}

/** 草坪、水池：贴地的一层颜色（水池四周矮池沿挡人） */
export function lawn(c: LandmarkContext, x0: number, z0: number, x1: number, z1: number, color = 0x7fb069) {
  c.box(x0, 0, z0, x1, 0.04, z1, color, FLAT)
}

export function pond(c: LandmarkContext, x0: number, z0: number, x1: number, z1: number) {
  c.box(x0, 0, z0, x1, 0.06, z1, 0x4f8f8a, FLAT)
  rectRing(c, x0 - 0.3, z0 - 0.3, x1 + 0.3, z1 + 0.3, 0, 0.6, 0.3, 0xb5ad9e, W0)
}

/** 一尊人像（铜像、石像）：底座 + 身体 + 头，sitting 是坐像 */
export function statue(c: LandmarkContext, x: number, z: number, color = 0x6b5a3a, base = 1, sitting = false) {
  boxAt(c, x, z, 1.4, 1.4, 0, base, 0xb5ad9e, W0)
  const y = base
  if (sitting) {
    c.box(x - 0.4, y, z - 0.35, x + 0.4, y + 0.6, z + 0.45, color, FLAT)
    c.box(x - 0.35, y + 0.6, z - 0.35, x + 0.35, y + 1.3, z + 0.05, color, FLAT)
    c.box(x - 0.22, y + 1.3, z - 0.3, x + 0.22, y + 1.75, z + 0.1, color, FLAT)
    return
  }
  boxAt(c, x, z, 0.6, 0.36, y, y + 1, color, FLAT)
  boxAt(c, x, z, 0.7, 0.4, y + 1, y + 1.7, color, FLAT)
  boxAt(c, x, z, 0.44, 0.4, y + 1.7, y + 2.15, color, FLAT)
}
