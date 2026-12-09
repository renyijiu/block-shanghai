// 方块几何的顶点缓冲：位置、法线、颜色（线性空间）、窗户系数，输出 TypedArray。纯数据，不依赖渲染器
export interface GeometryData {
  position: Float32Array
  normal: Float32Array
  color: Float32Array
  /** 墙面画窗户的强度（0 不画，1 正常）；只有建筑网格有 */
  win?: Float32Array
  index: Uint32Array
}

export type RGB = [number, number, number]

// sRGB 字节 → 线性空间查找表（与 Three.js Color.setHex / SRGBToLinear 完全一致，避免每色 new Color）
const SRGB_LUT = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const c = i / 255
  SRGB_LUT[i] = c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4)
}

const cache = new Map<number, RGB>()
export const rgb = (h: number): RGB => {
  let c = cache.get(h)
  if (!c) {
    c = [SRGB_LUT[(h >> 16) & 255]!, SRGB_LUT[(h >> 8) & 255]!, SRGB_LUT[h & 255]!]
    cache.set(h, c)
  }
  return c
}

export class GeoBuilder {
  private posBuf = new Float32Array(768)
  private norBuf = new Float32Array(768)
  private colBuf = new Float32Array(768)
  private winBuf = new Float32Array(256)
  private idxBuf = new Uint32Array(384)
  private vCount = 0
  private iCount = 0
  /** 之后加的顶点的窗户系数 */
  window = 0

  get vertexCount() {
    return this.vCount
  }

  private ensureVerts(add: number) {
    const need = this.vCount + add
    if (need <= this.winBuf.length) return
    let cap = this.winBuf.length
    while (cap < need) cap <<= 1
    const pos = new Float32Array(cap * 3)
    const nor = new Float32Array(cap * 3)
    const col = new Float32Array(cap * 3)
    const win = new Float32Array(cap)
    pos.set(this.posBuf.subarray(0, this.vCount * 3))
    nor.set(this.norBuf.subarray(0, this.vCount * 3))
    col.set(this.colBuf.subarray(0, this.vCount * 3))
    win.set(this.winBuf.subarray(0, this.vCount))
    this.posBuf = pos
    this.norBuf = nor
    this.colBuf = col
    this.winBuf = win
  }

  private ensureIdx(add: number) {
    const need = this.iCount + add
    if (need <= this.idxBuf.length) return
    let cap = this.idxBuf.length
    while (cap < need) cap <<= 1
    const idx = new Uint32Array(cap)
    idx.set(this.idxBuf.subarray(0, this.iCount))
    this.idxBuf = idx
  }

  /** 预留空间（可选优化，减少扩容拷贝） */
  reserve(verts: number, indices: number) {
    if (verts > 0) this.ensureVerts(verts)
    if (indices > 0) this.ensureIdx(indices)
  }

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, c: RGB) {
    this.ensureVerts(1)
    const v = this.vCount++
    const o = v * 3
    this.posBuf[o] = x
    this.posBuf[o + 1] = y
    this.posBuf[o + 2] = z
    this.norBuf[o] = nx
    this.norBuf[o + 1] = ny
    this.norBuf[o + 2] = nz
    this.colBuf[o] = c[0]
    this.colBuf[o + 1] = c[1]
    this.colBuf[o + 2] = c[2]
    this.winBuf[v] = this.window
    return v
  }

  /** 写入一个三角形的三个顶点索引 */
  triIdx(a: number, b: number, c: number) {
    this.ensureIdx(3)
    const k = this.iCount
    this.idxBuf[k] = a
    this.idxBuf[k + 1] = b
    this.idxBuf[k + 2] = c
    this.iCount = k + 3
  }

  /** 无临时数组的四边形写入（a-b-c-d，从法线一侧看逆时针） */
  quadRaw(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    dx: number,
    dy: number,
    dz: number,
    nx: number,
    ny: number,
    nz: number,
    col: RGB
  ) {
    this.ensureVerts(4)
    this.ensureIdx(6)
    const i = this.vCount
    this.vCount = i + 4
    const p = this.posBuf
    const nr = this.norBuf
    const cl = this.colBuf
    const wn = this.winBuf
    const r = col[0]
    const g = col[1]
    const b = col[2]
    const w = this.window
    let o = i * 3
    p[o] = ax; p[o + 1] = ay; p[o + 2] = az
    p[o + 3] = bx; p[o + 4] = by; p[o + 5] = bz
    p[o + 6] = cx; p[o + 7] = cy; p[o + 8] = cz
    p[o + 9] = dx; p[o + 10] = dy; p[o + 11] = dz
    for (let k = 0; k < 4; k++, o += 3) {
      nr[o] = nx; nr[o + 1] = ny; nr[o + 2] = nz
      cl[o] = r; cl[o + 1] = g; cl[o + 2] = b
      wn[i + k] = w
    }
    const ix = this.idxBuf
    const j = this.iCount
    ix[j] = i; ix[j + 1] = i + 1; ix[j + 2] = i + 2
    ix[j + 3] = i; ix[j + 4] = i + 2; ix[j + 5] = i + 3
    this.iCount = j + 6
  }

  /** 四边形 a-b-c-d，从法线一侧看是逆时针 */
  quad(a: number[], b: number[], c: number[], d: number[], n: number[], col: RGB) {
    this.quadRaw(a[0]!, a[1]!, a[2]!, b[0]!, b[1]!, b[2]!, c[0]!, c[1]!, c[2]!, d[0]!, d[1]!, d[2]!, n[0]!, n[1]!, n[2]!, col)
  }

  /** 轴对齐方块（不含底面）；top 给出时顶面用另一种颜色 */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: RGB, top: RGB = c) {
    this.ensureVerts(20)
    this.ensureIdx(30)
    this.quadRaw(x0, y1, z0, x0, y1, z1, x1, y1, z1, x1, y1, z0, 0, 1, 0, top)
    this.quadRaw(x1, y0, z0, x1, y1, z0, x1, y1, z1, x1, y0, z1, 1, 0, 0, c)
    this.quadRaw(x0, y0, z1, x0, y1, z1, x0, y1, z0, x0, y0, z0, -1, 0, 0, c)
    this.quadRaw(x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, 0, 0, 1, c)
    this.quadRaw(x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, 0, 0, -1, c)
  }

  /** 底面（朝下）：站内的天花板、雨棚从下面看得见 */
  bottom(x0: number, y0: number, z0: number, x1: number, z1: number, c: RGB) {
    this.quadRaw(x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1, 0, -1, 0, c)
  }

  /**
   * 任意朝向的方块（不含底面）：中心 (cx, cz)，沿 angle 方向（atan2(dz, dx)）长 len、横向宽 wid，高度 y0..y1。
   * 用于地铁桥墩盖梁、隧道口、车站等沿轨道方向的构件
   */
  orientedBox(cx: number, cz: number, angle: number, len: number, wid: number, y0: number, y1: number, c: RGB, top: RGB = c) {
    this.ensureVerts(20)
    this.ensureIdx(30)
    const ux = Math.cos(angle)
    const uz = Math.sin(angle)
    // 横向（沿前进方向的左侧）
    const vx = uz
    const vz = -ux
    const hl = len / 2
    const hw = wid / 2
    const ulx = ux * hl
    const ulz = uz * hl
    const vwx = vx * hw
    const vwz = vz * hw
    // 四个角：后左、前左、前右、后右（俯视）
    const blx = cx - ulx + vwx, blz = cz - ulz + vwz
    const flx = cx + ulx + vwx, flz = cz + ulz + vwz
    const frx = cx + ulx - vwx, frz = cz + ulz - vwz
    const brx = cx - ulx - vwx, brz = cz - ulz - vwz
    // 侧面法线：前 +u、后 -u、左 +v、右 -v
    this.quadRaw(flx, y0, flz, flx, y1, flz, frx, y1, frz, frx, y0, frz, ux, 0, uz, c)
    this.quadRaw(brx, y0, brz, brx, y1, brz, blx, y1, blz, blx, y0, blz, -ux, 0, -uz, c)
    this.quadRaw(blx, y0, blz, blx, y1, blz, flx, y1, flz, flx, y0, flz, vx, 0, vz, c)
    this.quadRaw(frx, y0, frz, frx, y1, frz, brx, y1, brz, brx, y0, brz, -vx, 0, -vz, c)
    // 顶面：从上往下看要顺时针（x 东 z 南）
    const cross = (flx - blx) * (frz - blz) - (flz - blz) * (frx - blx)
    if (cross < 0) this.quadRaw(blx, y1, blz, flx, y1, flz, frx, y1, frz, brx, y1, brz, 0, 1, 0, top)
    else this.quadRaw(blx, y1, blz, brx, y1, brz, frx, y1, frz, flx, y1, flz, 0, 1, 0, top)
  }

  /**
   * 沿任意 3D 线段的方梁（含两端）：截面横向宽 w、竖向高 h。用于斜拉索、拱肋、斜撑。
   * 面的绕向按法线自动校正
   */
  beam(a: number[], b: number[], w: number, h: number, c: RGB) {
    const ax = a[0]!, ay = a[1]!, az = a[2]!
    const bx = b[0]!, by = b[1]!, bz = b[2]!
    const dx = bx - ax, dy = by - ay, dz = bz - az
    const len = Math.hypot(dx, dy, dz)
    if (len < 1e-6) return
    const ux = dx / len, uy = dy / len, uz = dz / len
    // 横向：方向 × 竖直；接近竖直的梁改用 x 轴
    let sx = uz, sy = 0, sz = -ux
    let sl = Math.hypot(sx, sz)
    if (sl < 1e-3) {
      sx = 1; sz = 0; sl = 1
    }
    sx /= sl; sz /= sl
    // 竖向：横向 × 方向
    const tx = sy * uz - sz * uy
    const ty = sz * ux - sx * uz
    const tz = sx * uy - sy * ux
    const hsx = (sx * w) / 2, hsy = (sy * w) / 2, hsz = (sz * w) / 2
    const htx = (tx * h) / 2, hty = (ty * h) / 2, htz = (tz * h) / 2
    // 8 个顶点：a±s±t, b±s±t
    const a11x = ax + hsx + htx, a11y = ay + hsy + hty, a11z = az + hsz + htz
    const a10x = ax + hsx - htx, a10y = ay + hsy - hty, a10z = az + hsz - htz
    const a01x = ax - hsx + htx, a01y = ay - hsy + hty, a01z = az - hsz + htz
    const a00x = ax - hsx - htx, a00y = ay - hsy - hty, a00z = az - hsz - htz
    const b11x = bx + hsx + htx, b11y = by + hsy + hty, b11z = bz + hsz + htz
    const b10x = bx + hsx - htx, b10y = by + hsy - hty, b10z = bz + hsz - htz
    const b01x = bx - hsx + htx, b01y = by - hsy + hty, b01z = bz - hsz + htz
    const b00x = bx - hsx - htx, b00y = by - hsy - hty, b00z = bz - hsz - htz
    this.ensureVerts(24)
    this.ensureIdx(36)
    const face = (
      px: number, py: number, pz: number,
      qx: number, qy: number, qz: number,
      rx: number, ry: number, rz: number,
      mx: number, my: number, mz: number,
      nx: number, ny: number, nz: number
    ) => {
      const u1 = qx - px, u2 = qy - py, u3 = qz - pz
      const v1 = rx - px, v2 = ry - py, v3 = rz - pz
      const dot = (u2 * v3 - u3 * v2) * nx + (u3 * v1 - u1 * v3) * ny + (u1 * v2 - u2 * v1) * nz
      if (dot >= 0) this.quadRaw(px, py, pz, qx, qy, qz, rx, ry, rz, mx, my, mz, nx, ny, nz, c)
      else this.quadRaw(px, py, pz, mx, my, mz, rx, ry, rz, qx, qy, qz, nx, ny, nz, c)
    }
    face(a11x, a11y, a11z, b11x, b11y, b11z, b10x, b10y, b10z, a10x, a10y, a10z, sx, sy, sz)
    face(a01x, a01y, a01z, a00x, a00y, a00z, b00x, b00y, b00z, b01x, b01y, b01z, -sx, -sy, -sz)
    face(a11x, a11y, a11z, a01x, a01y, a01z, b01x, b01y, b01z, b11x, b11y, b11z, tx, ty, tz)
    face(a10x, a10y, a10z, b10x, b10y, b10z, b00x, b00y, b00z, a00x, a00y, a00z, -tx, -ty, -tz)
    face(a11x, a11y, a11z, a10x, a10y, a10z, a00x, a00y, a00z, a01x, a01y, a01z, -ux, -uy, -uz)
    face(b11x, b11y, b11z, b01x, b01y, b01z, b00x, b00y, b00z, b10x, b10y, b10z, ux, uy, uz)
  }

  /** 任意朝向方块的底面（朝下），参数同 orientedBox */
  orientedBottom(cx: number, cz: number, angle: number, len: number, wid: number, y0: number, c: RGB) {
    const ux = Math.cos(angle)
    const uz = Math.sin(angle)
    const hl = len / 2
    const hw = wid / 2
    const ulx = ux * hl, ulz = uz * hl
    const vwx = uz * hw, vwz = -ux * hw
    const blx = cx - ulx + vwx, blz = cz - ulz + vwz
    const flx = cx + ulx + vwx, flz = cz + ulz + vwz
    const frx = cx + ulx - vwx, frz = cz + ulz - vwz
    const brx = cx - ulx - vwx, brz = cz - ulz - vwz
    const cross = (flx - blx) * (frz - blz) - (flz - blz) * (frx - blx)
    // 和顶面相反：从下往上看要逆时针
    if (cross < 0) this.quadRaw(blx, y0, blz, brx, y0, brz, frx, y0, frz, flx, y0, flz, 0, -1, 0, c)
    else this.quadRaw(blx, y0, blz, flx, y0, flz, frx, y0, frz, brx, y0, brz, 0, -1, 0, c)
  }

  tri(a: number[], b: number[], c: number[], n: number[], col: RGB) {
    this.ensureVerts(3)
    this.ensureIdx(3)
    const i = this.vertex(a[0]!, a[1]!, a[2]!, n[0]!, n[1]!, n[2]!, col)
    this.vertex(b[0]!, b[1]!, b[2]!, n[0]!, n[1]!, n[2]!, col)
    this.vertex(c[0]!, c[1]!, c[2]!, n[0]!, n[1]!, n[2]!, col)
    this.triIdx(i, i + 1, i + 2)
  }

  build(withWindows = false): GeometryData | null {
    if (!this.iCount) return null
    const vc3 = this.vCount * 3
    const d: GeometryData = {
      position: this.posBuf.slice(0, vc3),
      normal: this.norBuf.slice(0, vc3),
      color: this.colBuf.slice(0, vc3),
      index: this.idxBuf.slice(0, this.iCount)
    }
    if (withWindows) d.win = this.winBuf.slice(0, this.vCount)
    return d
  }
}
