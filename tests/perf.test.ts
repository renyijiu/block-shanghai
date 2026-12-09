import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as THREE from 'three/webgpu'
import { expect, test } from 'vitest'
import { buildings } from '../src/cities/shanghai/buildings.ts'
import config from '../src/cities/shanghai/config.ts'
import { GeoBuilder } from '../src/engine/build/geometry.ts'
import { seatWorldPose, VehiclePool } from '../src/engine/transport/VehiclePool.ts'
import { CollisionWorld, orientedBox } from '../src/engine/geo/CollisionWorld.ts'
import { createProjection } from '../src/engine/geo/projection.ts'
import type { MetroData } from '../src/engine/metro/data.ts'
import { applyFilter, hasFilterEffect, type FilterParams } from '../src/engine/photo/filters.ts'
import { ChunkBatcher } from '../src/engine/world/ChunkBatcher.ts'
import { buildChunkData, buildLineColorMap, collectTransferables } from '../src/engine/world/chunkBuild.ts'
import { buildAreas } from '../src/engine/world/chunkMesh.ts'
import { DistrictIndex } from '../src/engine/world/districts.ts'
import { InteractRegistry, type InteractPoint } from '../src/engine/world/interact.ts'
import { createWorldMaterials } from '../src/engine/world/materials.ts'
import { TREE_BOX_STRIDE, TreeInstancer } from '../src/engine/world/TreeInstancer.ts'
import { decodeWorldBinary, encodeWorldBinary, type WorldLayers } from '../src/engine/world/worldBinary.ts'
import { WorldData } from '../src/engine/world/WorldData.ts'

const dataDir = resolve('src/cities/shanghai/data')
const readJson = <T>(name: string): T => JSON.parse(readFileSync(resolve(dataDir, name), 'utf8'))
const toArrayBuffer = (u8: Uint8Array): ArrayBuffer => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer

test('world.bin 二进制编解码：预三角化与 JSON 几何完全一致', () => {
  const binBuf = readFileSync(resolve(dataDir, 'world.bin'))
  const decoded = decodeWorldBinary(toArrayBuffer(binBuf))
  const rawLayers: WorldLayers = {
    meta: readJson('world.json'),
    water: readJson('water.json'),
    parks: readJson('parks.json'),
    roads: readJson('roads.json'),
    districts: readJson('districts.json')
  }
  expect(decoded.meta.chunks).toEqual(rawLayers.meta.chunks)
  expect(decoded.meta.chunkSize).toBe(rawLayers.meta.chunkSize)
  expect(decoded.districts.districts.length).toBe(rawLayers.districts.districts.length)
  // 抽查中心 9 个分块：水体与公园用预烘焙 tris 建出的顶点数和三角形数与实时 earcut 完全一致
  let vertsBin = 0
  let vertsJson = 0
  let trisBin = 0
  let trisJson = 0
  for (let cx = -1; cx <= 1; cx++) {
    for (let cz = -1; cz <= 1; cz++) {
      const k = `${cx},${cz}`
      for (const layer of ['water', 'parks'] as const) {
        const a = buildAreas(decoded[layer].chunks[k] ?? [], 0.02, {}, 0xffffff)
        const b = buildAreas(rawLayers[layer].chunks[k] ?? [], 0.02, {}, 0xffffff)
        vertsBin += a ? a.position.length / 3 : 0
        vertsJson += b ? b.position.length / 3 : 0
        trisBin += a ? a.index.length / 3 : 0
        trisJson += b ? b.index.length / 3 : 0
      }
    }
  }
  expect(vertsBin).toBeGreaterThan(0)
  expect(vertsBin).toBe(vertsJson)
  expect(trisBin).toBe(trisJson)
  // 重新编码再解码也稳定一致
  const reEncoded = encodeWorldBinary(rawLayers)
  const reDecoded = decodeWorldBinary(toArrayBuffer(reEncoded))
  expect(reDecoded.roads.roads.length).toBe(decoded.roads.roads.length)
})

test('buildChunkData 两档 LOD 与可转移缓冲收集', () => {
  const binBuf = readFileSync(resolve(dataDir, 'world.bin'))
  const layers = decodeWorldBinary(toArrayBuffer(binBuf))
  const data = WorldData.fromLayers(layers)
  const metro = readJson<MetroData>('metro.json')
  const env = {
    data,
    buildings,
    districts: new DistrictIndex(layers.districts),
    proj: createProjection(config.projection),
    metro,
    lineColors: buildLineColorMap(metro),
    landmarkObstacles: []
  }
  const near = buildChunkData(0, 0, 0, 'summer', env)
  const far = buildChunkData(0, 0, 1, 'summer', env)
  expect(near.lod).toBe(0)
  expect(far.lod).toBe(1)
  expect(near.treeBoxes).not.toBeNull()
  expect(near.treeBoxes!.length % TREE_BOX_STRIDE).toBe(0)
  expect(far.treeBoxes).toBeNull()
  const xfers = collectTransferables(near)
  expect(xfers.length).toBeGreaterThan(0)
  // 全部去重，且都是 ArrayBuffer
  expect(new Set(xfers).size).toBe(xfers.length)
  for (const b of xfers) expect(b).toBeInstanceOf(ArrayBuffer)
})

test('ChunkBatcher 支持新增、替换、卸载、空洞整理与多页扩容', () => {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true })
  // 刻意设置很小容量以触发 optimize() 与新开页
  const batcher = new ChunkBatcher('test', mat, { maxInstances: 4, maxVertices: 60, maxIndices: 120, sortObjects: true })
  const makeBox = (x: number) => {
    const g = new GeoBuilder()
    g.box(x, 0, 0, x + 2, 3, 2, [0.8, 0.7, 0.6])
    return g.build()!
  }
  batcher.set('a', makeBox(0))
  batcher.set('b', makeBox(5))
  batcher.set('c', makeBox(10)) // 3 * 20 = 60 verts，填满第 0 页
  expect(batcher.root.children.length).toBe(1)
  // 删掉 b 后腾出空洞，再加入 d 应通过 optimize() 复用第 0 页而不是新开页
  batcher.remove('b')
  batcher.set('d', makeBox(15))
  expect(batcher.root.children.length).toBe(1)
  // 替换已存在的 a
  batcher.set('a', makeBox(20))
  // 继续加 e 超过单页 60 顶点上限，自动新开第 1 页
  batcher.set('e', makeBox(25))
  expect(batcher.root.children.length).toBe(2)
  // 全部卸载后隐藏且无异常
  for (const k of ['a', 'c', 'd', 'e']) batcher.remove(k)
  for (const child of batcher.root.children) expect(child.visible).toBe(false)
  batcher.dispose()
  mat.dispose()
})

test('TreeInstancer swap-pop 卸载保持剩余实例矩阵与颜色完整', () => {
  const inst = new TreeInstancer()
  // owner A 有 3 个实例（跨尾部的连续槽位，专门覆盖同 owner 尾元素被 swap-pop 搬移的边界）
  const pack = (items: [number, number, number, number][]) => {
    const f = new Float32Array(items.length * TREE_BOX_STRIDE)
    for (let i = 0; i < items.length; i++) {
      const [cx, cy, cz, r] = items[i]!
      const o = i * TREE_BOX_STRIDE
      f[o] = cx; f[o + 1] = cy; f[o + 2] = cz
      f[o + 3] = 1; f[o + 4] = 2; f[o + 5] = 1
      f[o + 6] = r; f[o + 7] = 0.5; f[o + 8] = 0.25
    }
    return f
  }
  inst.set('A', pack([[1, 1, 1, 0.1], [2, 1, 1, 0.2]]))
  inst.set('B', pack([[10, 1, 1, 0.9], [11, 1, 1, 0.8]]))
  inst.set('C', pack([[20, 1, 1, 0.5]]))
  // 重新设置 A（先删再加，使 A 占到末尾槽位）
  inst.set('A', pack([[3, 1, 1, 0.3], [4, 1, 1, 0.4], [5, 1, 1, 0.45]]))
  const page = inst.root.children[0] as THREE.InstancedMesh
  expect(page.count).toBe(6)
  // 卸载 A：A 在槽位中与末尾重叠，卸载后应精准剩下 B(10,11) 与 C(20) 共 3 个实例
  inst.remove('A')
  expect(page.count).toBe(3)
  const m = new THREE.Matrix4()
  const c = new THREE.Color()
  const xs: number[] = []
  const rs: number[] = []
  for (let i = 0; i < page.count; i++) {
    page.getMatrixAt(i, m)
    page.getColorAt(i, c)
    xs.push(Math.round(m.elements[12]!))
    rs.push(Number(c.r.toFixed(2)))
  }
  expect(xs.sort((a, b) => a - b)).toEqual([10, 11, 20])
  expect(rs.sort((a, b) => a - b)).toEqual([0.5, 0.8, 0.9])
  // 再卸载 B 和 C 后 count 归零且隐藏
  inst.remove('B')
  inst.remove('C')
  expect(page.count).toBe(0)
  expect(page.visible).toBe(false)
  inst.dispose()
})

test('CollisionWorld.anyHit 与 query().some() 完全一致（含 OBB 与跨格）', () => {
  const w = new CollisionWorld()
  w.add('a', [
    { x0: 0, y0: 0, z0: 0, x1: 35, y1: 10, z1: 35 },
    { ...orientedBox(50, 50, Math.PI / 4, 24, 3, 0, 5), soft: true }
  ])
  w.add('b', [{ x0: -20, y0: 0, z0: -20, x1: -10, y1: 4, z1: -10 }])
  const any = () => true
  const queries: [number, number, number, number][] = [
    [10, 10, 12, 12],
    [50, 50, 51, 51],
    [58, 42, 59, 43], // OBB 外接矩形空角
    [-15, -15, -14, -14],
    [100, 100, 102, 102]
  ]
  for (const [x0, z0, x1, z1] of queries) {
    expect(w.anyHit(x0, z0, x1, z1, any)).toBe(w.query(x0, z0, x1, z1).length > 0)
    expect(w.anyHit(x0, z0, x1, z1, (b) => !b.soft)).toBe(w.query(x0, z0, x1, z1).some((b) => !b.soft))
  }
  w.removeOwner('a')
  expect(w.anyHit(10, 10, 12, 12, any)).toBe(false)
  expect(w.anyHit(-15, -15, -14, -14, any)).toBe(true)
})

test('InteractRegistry 网格加速与线性扫描结果完全一致', () => {
  const reg = new InteractRegistry()
  const pts: InteractPoint[] = []
  let s = 42
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
  for (let i = 0; i < 120; i++) {
    pts.push({ x: (rnd() - 0.5) * 400, z: (rnd() - 0.5) * 400, r: 4 + rnd() * 6, label: `p${i}`, action: '看', kind: 'culture' })
  }
  reg.add('g1', pts.slice(0, 60))
  reg.add('g2', pts.slice(60))
  const brute = (x: number, z: number, active: InteractPoint[]) => {
    let best: InteractPoint | null = null
    let bd = Infinity
    for (const p of active) {
      const d = Math.hypot(p.x - x, p.z - z)
      if (d <= p.r && d < bd) { bd = d; best = p }
    }
    return best
  }
  for (let i = 0; i < 100; i++) {
    const x = (rnd() - 0.5) * 400
    const z = (rnd() - 0.5) * 400
    expect(reg.nearest(x, z)?.label ?? null).toBe(brute(x, z, pts)?.label ?? null)
  }
  reg.removeOwner('g1')
  for (let i = 0; i < 50; i++) {
    const x = (rnd() - 0.5) * 400
    const z = (rnd() - 0.5) * 400
    expect(reg.nearest(x, z)?.label ?? null).toBe(brute(x, z, pts.slice(60))?.label ?? null)
  }
})

// 逐步参考实现（不含颗粒，用于校对仿射合并的数值精度）
function referenceFilter(data: Uint8ClampedArray, w: number, h: number, p: FilterParams) {
  const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
  const hex = (c: number): [number, number, number] => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255]
  const sh = p.split ? hex(p.split.shadow) : null
  const hi = p.split ? hex(p.split.highlight) : null
  const cx = w / 2
  const cy = h / 2
  const maxR = Math.hypot(cx, cy) || 1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      let r = data[i]! / 255
      let g = data[i + 1]! / 255
      let b = data[i + 2]! / 255
      if (p.grayscale) {
        const l = 0.299 * r + 0.587 * g + 0.114 * b
        r += (l - r) * p.grayscale; g += (l - g) * p.grayscale; b += (l - b) * p.grayscale
      }
      if (p.sepia) {
        const sr = 0.393 * r + 0.769 * g + 0.189 * b
        const sg = 0.349 * r + 0.686 * g + 0.168 * b
        const sb = 0.272 * r + 0.534 * g + 0.131 * b
        r += (sr - r) * p.sepia; g += (sg - g) * p.sepia; b += (sb - b) * p.sepia
      }
      if (p.saturate !== undefined && p.saturate !== 1) {
        const l = 0.299 * r + 0.587 * g + 0.114 * b
        r = l + (r - l) * p.saturate; g = l + (g - l) * p.saturate; b = l + (b - l) * p.saturate
      }
      if (p.contrast !== undefined && p.contrast !== 1) {
        r = (r - 0.5) * p.contrast + 0.5; g = (g - 0.5) * p.contrast + 0.5; b = (b - 0.5) * p.contrast + 0.5
      }
      if (p.brightness !== undefined && p.brightness !== 1) {
        r *= p.brightness; g *= p.brightness; b *= p.brightness
      }
      if (p.warmth) {
        r += p.warmth * 0.08; g += p.warmth * 0.02; b -= p.warmth * 0.08
      }
      if (p.split && sh && hi) {
        const l = clamp(0.299 * r + 0.587 * g + 0.114 * b)
        const a = p.split.amount
        r += (sh[0] - 0.5) * (1 - l) * a + (hi[0] - 0.5) * l * a
        g += (sh[1] - 0.5) * (1 - l) * a + (hi[1] - 0.5) * l * a
        b += (sh[2] - 0.5) * (1 - l) * a + (hi[2] - 0.5) * l * a
      }
      if (p.fade) {
        const f = p.fade * 0.25
        r = f + r * (1 - f); g = f + g * (1 - f); b = f + b * (1 - f)
      }
      if (p.vignette) {
        const d = Math.hypot(x - cx, y - cy) / maxR
        const k = 1 - p.vignette * d * d * d
        r *= k; g *= k; b *= k
      }
      if (p.posterize && p.posterize > 1) {
        const n = p.posterize - 1
        r = Math.round(clamp(r) * n) / n; g = Math.round(clamp(g) * n) / n; b = Math.round(clamp(b) * n) / n
      }
      data[i] = clamp(r) * 255
      data[i + 1] = clamp(g) * 255
      data[i + 2] = clamp(b) * 255
    }
  }
}

test('仿射合并滤镜对上海全部预设与逐步参考实现误差 <= 1/255', () => {
  expect(hasFilterEffect({})).toBe(false)
  const w = 16
  const h = 16
  const base = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    base[i * 4] = (i * 37) & 255
    base[i * 4 + 1] = (i * 91 + 40) & 255
    base[i * 4 + 2] = (i * 151 + 80) & 255
    base[i * 4 + 3] = 255
  }
  expect(config.photoFilters.length).toBeGreaterThanOrEqual(5)
  for (const f of config.photoFilters) {
    // 去掉随机颗粒后核对颜色数学完全等价
    const p: FilterParams = { ...f.params, grain: undefined }
    const got = base.slice()
    const exp = base.slice()
    applyFilter(got, w, h, p, 1)
    referenceFilter(exp, w, h, p)
    let maxDiff = 0
    for (let i = 0; i < got.length; i++) maxDiff = Math.max(maxDiff, Math.abs(got[i]! - exp[i]!))
    expect(maxDiff, `filter ${f.id}`).toBeLessThanOrEqual(1)
  }
})

test('createWorldMaterials 贴图水波材质可正常初始化和释放', () => {
  const m = createWorldMaterials()
  expect(m.water).toBeDefined()
  expect(m.buildings).toBeDefined()
  m.dispose()
})

test('VehiclePool 复用槽位、切换可见性与 seatWorldPose 旋转计算', () => {
  const root = new THREE.Group()
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true })
  const g = new GeoBuilder()
  g.box(-1, 0, -1, 1, 1, 1, [1, 1, 1])
  const pool = new VehiclePool<'a' | 'b'>()
  pool.addKind(root, 'a', 2, [{ data: g.build(), material: mat }])
  pool.sync([{ kind: 'a', key: 'v1', pose: { x: 10, z: 20, angle: Math.PI / 2 } }], 0.5)
  const visible1 = root.children.filter((c) => c.visible)
  expect(visible1).toHaveLength(1)
  expect(visible1[0]!.position.toArray()).toEqual([10, 0.5, 20])
  // 下一次同步切到新 key，旧槽位释放并被复用
  pool.sync([{ kind: 'a', key: 'v2', pose: { x: -5, z: 3, angle: 0 } }], 0.5)
  const visible2 = root.children.filter((c) => c.visible)
  expect(visible2).toHaveLength(1)
  expect(visible2[0]!.position.toArray()).toEqual([-5, 0.5, 3])
  // seatWorldPose: angle = pi/2 时局部 +x 转到世界 +z，+z 转到世界 -x
  const s = seatWorldPose({ x: 10, z: 20, angle: Math.PI / 2 }, [2, 3, 1], 0.5)
  expect(s.x).toBeCloseTo(9, 5)
  expect(s.y).toBeCloseTo(3.5, 5)
  expect(s.z).toBeCloseTo(22, 5)
  pool.dispose(root)
  mat.dispose()
})
