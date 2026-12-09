// 摄影滤镜：城市包给参数（名称、色调），引擎按参数处理照片；取景时用 CSS filter 近似预览（docs/02 第 5 节 PhotoSystem）。
// 纯函数，不依赖浏览器 API，Node 里也能测；将前置线性色彩变换合并为单一 3×4 仿射矩阵减少每像素运算量

/** 一款滤镜的参数，都是可选的；处理顺序就是下面的书写顺序 */
export interface FilterParams {
  /** 去色 0–1 */
  grayscale?: number
  /** 复古棕褐 0–1 */
  sepia?: number
  /** 饱和度倍数，1 不变 */
  saturate?: number
  /** 对比度倍数，1 不变 */
  contrast?: number
  /** 亮度倍数，1 不变 */
  brightness?: number
  /** 冷暖：正数偏暖（红黄），负数偏冷 */
  warmth?: number
  /** 分离色调：暗部、亮部各叠一种颜色（0xRRGGBB），amount 0–1 */
  split?: { shadow: number; highlight: number; amount: number }
  /** 褪色：抬起黑位 0–1 */
  fade?: number
  /** 暗角 0–1 */
  vignette?: number
  /** 胶片颗粒 0–1 */
  grain?: number
  /** 色阶数（像素风），如 6 */
  posterize?: number
  /** 像素风：取景画面横向多少个像素（低分辨率渲染后放大） */
  pixel?: number
}

export interface PhotoFilter {
  id: string
  name: string
  params: FilterParams
  /** 相纸边框颜色（月份牌那种），没有就不加框 */
  border?: number
}

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** 取景时的 CSS filter 近似（分离色调、暗角、颗粒、像素化不在这里） */
export function previewCss(p: FilterParams): string {
  const parts: string[] = []
  if (p.grayscale) parts.push(`grayscale(${p.grayscale})`)
  if (p.sepia) parts.push(`sepia(${p.sepia})`)
  if (p.warmth && p.warmth > 0) parts.push(`sepia(${(p.warmth * 0.25).toFixed(2)})`)
  if (p.saturate !== undefined && p.saturate !== 1) parts.push(`saturate(${p.saturate})`)
  if (p.contrast !== undefined && p.contrast !== 1) parts.push(`contrast(${p.contrast})`)
  if (p.brightness !== undefined && p.brightness !== 1) parts.push(`brightness(${p.brightness})`)
  return parts.join(' ') || 'none'
}

/** 是否有需要逐像素计算的滤镜参数 */
export function hasFilterEffect(p: FilterParams): boolean {
  return !!(
    p.grayscale ||
    p.sepia ||
    (p.saturate !== undefined && p.saturate !== 1) ||
    (p.contrast !== undefined && p.contrast !== 1) ||
    (p.brightness !== undefined && p.brightness !== 1) ||
    p.warmth ||
    (p.split && p.split.amount) ||
    p.fade ||
    p.vignette ||
    p.grain ||
    (p.posterize && p.posterize > 1)
  )
}

/** 把 grayscale → sepia → saturate → contrast → brightness → warmth 合并为单一 3×3 矩阵 + 偏移 */
function buildPreSplitAffine(p: FilterParams) {
  // 初始单位矩阵 + 0 偏移（按行存储 m[row*3 + col]）
  let m00 = 1, m01 = 0, m02 = 0
  let m10 = 0, m11 = 1, m12 = 0
  let m20 = 0, m21 = 0, m22 = 1
  let b0 = 0, b1 = 0, b2 = 0
  const mulMat = (a00: number, a01: number, a02: number, a10: number, a11: number, a12: number, a20: number, a21: number, a22: number) => {
    const n00 = a00 * m00 + a01 * m10 + a02 * m20
    const n01 = a00 * m01 + a01 * m11 + a02 * m21
    const n02 = a00 * m02 + a01 * m12 + a02 * m22
    const n10 = a10 * m00 + a11 * m10 + a12 * m20
    const n11 = a10 * m01 + a11 * m11 + a12 * m21
    const n12 = a10 * m02 + a11 * m12 + a12 * m22
    const n20 = a20 * m00 + a21 * m10 + a22 * m20
    const n21 = a20 * m01 + a21 * m11 + a22 * m21
    const n22 = a20 * m02 + a21 * m12 + a22 * m22
    const nb0 = a00 * b0 + a01 * b1 + a02 * b2
    const nb1 = a10 * b0 + a11 * b1 + a12 * b2
    const nb2 = a20 * b0 + a21 * b1 + a22 * b2
    m00 = n00; m01 = n01; m02 = n02
    m10 = n10; m11 = n11; m12 = n12
    m20 = n20; m21 = n21; m22 = n22
    b0 = nb0; b1 = nb1; b2 = nb2
  }
  if (p.grayscale) {
    const g = p.grayscale
    const ig = 1 - g
    mulMat(ig + 0.299 * g, 0.587 * g, 0.114 * g, 0.299 * g, ig + 0.587 * g, 0.114 * g, 0.299 * g, 0.587 * g, ig + 0.114 * g)
  }
  if (p.sepia) {
    const s = p.sepia
    const is = 1 - s
    mulMat(is + 0.393 * s, 0.769 * s, 0.189 * s, 0.349 * s, is + 0.686 * s, 0.168 * s, 0.272 * s, 0.534 * s, is + 0.131 * s)
  }
  if (p.saturate !== undefined && p.saturate !== 1) {
    const k = p.saturate
    const ik = 1 - k
    mulMat(0.299 * ik + k, 0.587 * ik, 0.114 * ik, 0.299 * ik, 0.587 * ik + k, 0.114 * ik, 0.299 * ik, 0.587 * ik, 0.114 * ik + k)
  }
  if (p.contrast !== undefined && p.contrast !== 1) {
    const c = p.contrast
    m00 *= c; m01 *= c; m02 *= c; b0 = (b0 - 0.5) * c + 0.5
    m10 *= c; m11 *= c; m12 *= c; b1 = (b1 - 0.5) * c + 0.5
    m20 *= c; m21 *= c; m22 *= c; b2 = (b2 - 0.5) * c + 0.5
  }
  if (p.brightness !== undefined && p.brightness !== 1) {
    const br = p.brightness
    m00 *= br; m01 *= br; m02 *= br; b0 *= br
    m10 *= br; m11 *= br; m12 *= br; b1 *= br
    m20 *= br; m21 *= br; m22 *= br; b2 *= br
  }
  if (p.warmth) {
    b0 += p.warmth * 0.08
    b1 += p.warmth * 0.02
    b2 -= p.warmth * 0.08
  }
  return { m00, m01, m02, m10, m11, m12, m20, m21, m22, b0, b1, b2 }
}

/** 就地处理 RGBA 像素（宽 w、高 h） */
export function applyFilter(data: Uint8ClampedArray, w: number, h: number, p: FilterParams, seed = 1) {
  if (!hasFilterEffect(p)) return
  const aff = buildPreSplitAffine(p)
  const inv255 = 1 / 255
  const m00 = aff.m00 * inv255, m01 = aff.m01 * inv255, m02 = aff.m02 * inv255, b0 = aff.b0
  const m10 = aff.m10 * inv255, m11 = aff.m11 * inv255, m12 = aff.m12 * inv255, b1 = aff.b1
  const m20 = aff.m20 * inv255, m21 = aff.m21 * inv255, m22 = aff.m22 * inv255, b2 = aff.b2

  const hasSplit = !!(p.split && p.split.amount)
  const spAmt = p.split?.amount ?? 0
  const sh0 = p.split ? (((p.split.shadow >> 16) & 255) * inv255 - 0.5) * spAmt : 0
  const sh1 = p.split ? (((p.split.shadow >> 8) & 255) * inv255 - 0.5) * spAmt : 0
  const sh2 = p.split ? ((p.split.shadow & 255) * inv255 - 0.5) * spAmt : 0
  const hi0 = p.split ? (((p.split.highlight >> 16) & 255) * inv255 - 0.5) * spAmt : 0
  const hi1 = p.split ? (((p.split.highlight >> 8) & 255) * inv255 - 0.5) * spAmt : 0
  const hi2 = p.split ? ((p.split.highlight & 255) * inv255 - 0.5) * spAmt : 0

  const fade = p.fade ? p.fade * 0.25 : 0
  const invFade = 1 - fade
  const vig = p.vignette ?? 0
  const cx = w * 0.5
  const cy = h * 0.5
  const invMaxR2 = 1 / (cx * cx + cy * cy || 1)
  const grainScale = p.grain ? p.grain * 0.18 : 0
  const levels = p.posterize && p.posterize > 1 ? p.posterize - 1 : 0
  const invLevels = levels ? 1 / levels : 0

  // 内联 xorshift32 状态，避免每像素闭包调用
  let rngState = seed >>> 0 || 1
  for (let y = 0; y < h; y++) {
    const dy = y - cy
    const dy2 = dy * dy
    let i = y * w * 4
    for (let x = 0; x < w; x++, i += 4) {
      const sr = data[i]!
      const sg = data[i + 1]!
      const sb = data[i + 2]!
      let r = m00 * sr + m01 * sg + m02 * sb + b0
      let g = m10 * sr + m11 * sg + m12 * sb + b1
      let b = m20 * sr + m21 * sg + m22 * sb + b2
      if (hasSplit) {
        const l = clamp(0.299 * r + 0.587 * g + 0.114 * b)
        const il = 1 - l
        r += sh0 * il + hi0 * l
        g += sh1 * il + hi1 * l
        b += sh2 * il + hi2 * l
      }
      if (fade) {
        r = fade + r * invFade
        g = fade + g * invFade
        b = fade + b * invFade
      }
      if (vig) {
        const dx = x - cx
        const u = (dx * dx + dy2) * invMaxR2
        const k = 1 - vig * u * Math.sqrt(u)
        r *= k
        g *= k
        b *= k
      }
      if (grainScale) {
        rngState ^= rngState << 13
        rngState ^= rngState >>> 17
        rngState ^= rngState << 5
        const n = ((rngState >>> 0) / 4294967296 - 0.5) * grainScale
        r += n
        g += n
        b += n
      }
      if (levels) {
        r = Math.round(clamp(r) * levels) * invLevels
        g = Math.round(clamp(g) * levels) * invLevels
        b = Math.round(clamp(b) * levels) * invLevels
      }
      data[i] = clamp(r) * 255
      data[i + 1] = clamp(g) * 255
      data[i + 2] = clamp(b) * 255
    }
  }
}
