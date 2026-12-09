// 分块流式加载：按焦点（相机或玩家）位置加载视距内的分块、卸载远处的分块。
// - Web Worker 池后台并行生成分块几何与地块，主线程只做轻量 BatchedMesh / InstancedMesh 提交
// - 所有分块按材质合批进 BatchedMesh（~6–8 次绘制替代数百次）+ 行道树全局 InstancedMesh + 近/远两档 LOD
// - plan() 仅在位置移动超过阈值或视距变化时重算，静止/局部漫步时零开销
import * as THREE from 'three/webgpu'
import type { CityBuildings } from '../city.ts'
import type { CollisionWorld } from '../geo/CollisionWorld.ts'
import type { Projection } from '../geo/projection.ts'
import type { MetroData } from '../metro/data.ts'
import type { Season } from '../sky/weather.ts'
import { nameOf, tr } from '../../i18n/core.ts'
import { ChunkBatcher } from './ChunkBatcher.ts'
import { buildChunkData, buildLineColorMap, elevatedStations, inPierFreeZones, type ChunkBuildEnv, type ChunkBuildResult, type PierFreeZone } from './chunkBuild.ts'
import { CHUNK_SIZE, chunkKey } from './chunks.ts'
import type { WorkerBuildMsg, WorkerInitMsg, WorkerOutMsg } from './chunkWorkerHost.ts'
import type { DistrictIndex } from './districts.ts'
import type { InteractPoint, InteractRegistry } from './interact.ts'
import type { Lot } from './lots.ts'
import type { WorldMaterials } from './materials.ts'
import { TreeInstancer } from './TreeInstancer.ts'
import type { WorldData } from './WorldData.ts'

export { elevatedStations }

/** 超过此距离的分块使用远景 LOD（跳过行道树与小桥护栏），滞回区间避免反复切换 */
const LOD_FAR = 560
const LOD_UPGRADE = 500
const LOD_DOWNGRADE = 640
/** 焦点移动超过此距离才重算分块队列 */
const PLAN_MOVE = 16
/** 并行 Worker 数量（兼顾多核预建加速与手机内存占用） */
const WORKER_COUNT = 2

/** 生成分块需要的外部依赖 */
export interface ChunkContext {
  data: WorldData
  materials: WorldMaterials
  buildings: CityBuildings
  districts: DistrictIndex
  collision: CollisionWorld
  proj: Projection
  metro: MetroData | null
  interact: InteractRegistry
  /** 景点占地：程序化建筑和行道树避开 */
  landmarks: Lot[]
  /** 当前季节（行道树换季） */
  season: () => Season
  /** 这个位置不立高架桥墩（景点自己撑着桥面） */
  pierFree?: (x: number, z: number) => boolean
  /** 可序列化的无桥墩区域（传给 Web Worker 使用） */
  pierFreeZones?: PierFreeZone[]
  /** 可选分块生成 Worker 工厂；不支持 Worker 的环境自动回退主线程同步构建 */
  createChunkWorker?: () => Worker
}

export interface ChunkManagerOptions {
  /** 加载半径（格），一般等于视距 */
  radius: number
  /** 每帧建块 / 提交的时间预算（毫秒） */
  budgetMs: number
}

interface LoadedChunk {
  key: string
  cx: number
  cz: number
  lod: 0 | 1
}

interface QueueItem {
  key: string
  cx: number
  cz: number
  lod: 0 | 1
  d: number
}

interface WorkerSlot {
  worker: Worker
  busy: number
}

export class ChunkManager {
  readonly root = new THREE.Group()
  private readonly loaded = new Map<string, LoadedChunk>()
  private readonly ctx: ChunkContext
  private readonly data: WorldData
  private readonly env: ChunkBuildEnv
  private readonly batches: {
    parks: ChunkBatcher
    water: ChunkBatcher
    roads: ChunkBatcher
    elevated: ChunkBatcher
    buildings: ChunkBatcher
    glass: ChunkBatcher
  }
  private readonly trees = new TreeInstancer()
  private opts: ChunkManagerOptions
  private queue: QueueItem[] = []
  private lastPlanX = Infinity
  private lastPlanZ = Infinity
  private lastPlanR = -1

  // Worker 池状态
  private readonly workers: WorkerSlot[] = []
  /** key → 在途请求 id 与目标 lod */
  private readonly inFlight = new Map<string, { id: number; lod: 0 | 1 }>()
  private readonly completed: { id: number; key: string; ms: number; result: ChunkBuildResult }[] = []
  private nextJobId = 1
  private prebuildWake: (() => void) | null = null
  private disposed = false

  constructor(ctx: ChunkContext, opts: ChunkManagerOptions) {
    this.ctx = ctx
    this.data = ctx.data
    this.opts = opts
    this.root.name = 'chunks'

    const landmarkObstacles = ctx.landmarks.map((l) => ({ x0: l.x0 - 2, z0: l.z0 - 2, x1: l.x1 + 2, z1: l.z1 + 2 }))
    const zones = ctx.pierFreeZones ?? []
    this.env = {
      data: ctx.data,
      buildings: ctx.buildings,
      districts: ctx.districts,
      proj: ctx.proj,
      metro: ctx.metro,
      lineColors: buildLineColorMap(ctx.metro),
      landmarkObstacles,
      pierFree: ctx.pierFree ?? (zones.length ? (x, z) => inPierFreeZones(zones, x, z) : undefined)
    }

    const m = ctx.materials
    this.batches = {
      parks: new ChunkBatcher('parks', m.parks, { maxInstances: 160, maxVertices: 32768, maxIndices: 65536, sortObjects: false }),
      water: new ChunkBatcher('water', m.water, { maxInstances: 160, maxVertices: 32768, maxIndices: 65536, sortObjects: false }),
      roads: new ChunkBatcher('roads', m.roads, { maxInstances: 160, maxVertices: 131072, maxIndices: 262144, sortObjects: false }),
      elevated: new ChunkBatcher('elevated', m.elevated, { maxInstances: 160, maxVertices: 131072, maxIndices: 262144, sortObjects: true }),
      buildings: new ChunkBatcher('buildings', m.buildings, { maxInstances: 160, maxVertices: 327680, maxIndices: 524288, sortObjects: true }),
      glass: new ChunkBatcher('glass', m.glass, { maxInstances: 160, maxVertices: 65536, maxIndices: 131072, sortObjects: true })
    }
    this.root.add(
      this.batches.parks.root,
      this.batches.water.root,
      this.batches.roads.root,
      this.batches.elevated.root,
      this.batches.buildings.root,
      this.batches.glass.root,
      this.trees.root
    )

    if (ctx.createChunkWorker && typeof Worker !== 'undefined') {
      this.initWorkers(ctx.createChunkWorker, landmarkObstacles, zones)
    }
  }

  private initWorkers(factory: () => Worker, landmarkObstacles: Lot[], pierFreeZones: PierFreeZone[]) {
    const count = Math.min(WORKER_COUNT, Math.max(1, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency - 1 : 2)))
    for (let i = 0; i < count; i++) {
      let w: Worker
      try {
        w = factory()
      } catch {
        break
      }
      const slot: WorkerSlot = { worker: w, busy: 0 }
      w.addEventListener('message', (ev: MessageEvent<WorkerOutMsg>) => {
        if (this.disposed) return
        slot.busy = Math.max(0, slot.busy - 1)
        const msg = ev.data
        if (msg.type !== 'built') return
        const key = chunkKey(msg.result.cx, msg.result.cz)
        const pending = this.inFlight.get(key)
        if (!pending || pending.id !== msg.id) return
        this.inFlight.delete(key)
        this.completed.push({ id: msg.id, key, ms: msg.ms, result: msg.result })
        this.prebuildWake?.()
      })
      w.addEventListener('error', () => {
        if (this.disposed) return
        // Worker 异常时自动回退主线程同步构建，避免卡死加载流程
        for (const s of this.workers) s.worker.terminate()
        this.workers.length = 0
        this.inFlight.clear()
        this.lastPlanR = -1
        this.prebuildWake?.()
      })
      const worldBin = this.data.rawBinary ? this.data.rawBinary.slice(0) : null
      const init: WorkerInitMsg = {
        type: 'init',
        worldBin,
        worldLayers: worldBin
          ? null
          : { meta: this.data.meta, water: this.data.water, parks: this.data.parks, roads: this.data.roads, districts: this.data.districts },
        metro: this.ctx.metro,
        landmarkObstacles,
        pierFreeZones
      }
      w.postMessage(init, worldBin ? [worldBin] : [])
      this.workers.push(slot)
    }
  }

  get loadedCount() {
    return this.loaded.size
  }

  get pendingCount() {
    return this.queue.length + this.inFlight.size + this.completed.length
  }

  /** 建块耗时（毫秒）：最近 60 个分块的平均值和最大值 */
  readonly buildMs: number[] = []

  setRadius(radius: number) {
    if (this.opts.radius === radius) return
    this.opts = { ...this.opts, radius }
    this.lastPlanR = -1
  }

  /** 每帧调用：必要时更新分块队列，在预算内派发 / 提交分块 */
  update(x: number, z: number, budgetMs = this.opts.budgetMs) {
    const dx = x - this.lastPlanX
    const dz = z - this.lastPlanZ
    if (this.lastPlanR !== this.opts.radius || dx * dx + dz * dz > PLAN_MOVE * PLAN_MOVE) {
      this.plan(x, z)
    }
    const t0 = performance.now()
    if (this.workers.length) {
      // 提交已完成的 Worker 结果（每块主线程仅 ~0.1–0.4ms）
      while (this.completed.length && performance.now() - t0 < budgetMs) {
        const done = this.completed.shift()!
        this.commit(done.result, done.ms)
      }
      this.pumpWorkers(2)
      return
    }
    while (this.queue.length && performance.now() - t0 < budgetMs) {
      const item = this.queue.shift()!
      this.buildSync(item.cx, item.cz, item.lod)
    }
  }

  /** 出生、传送时：把焦点周围的分块一次建完（Worker 池并行构建，同步路径分批让出主线程） */
  async prebuild(x: number, z: number, onProgress?: (done: number, total: number) => void) {
    this.plan(x, z)
    const total = this.pendingCount
    if (!total) {
      this.buildMs.length = 0
      return
    }
    if (this.workers.length) {
      while (this.workers.length && (this.queue.length || this.inFlight.size || this.completed.length) && !this.disposed) {
        this.pumpWorkers(4)
        const t0 = performance.now()
        while (this.completed.length && performance.now() - t0 < 24) {
          const done = this.completed.shift()!
          this.commit(done.result, done.ms)
        }
        onProgress?.(Math.max(0, total - this.pendingCount), total)
        if (!this.workers.length || (!this.queue.length && !this.inFlight.size && !this.completed.length)) break
        if (!this.completed.length) {
          await new Promise<void>((resolve) => {
            this.prebuildWake = () => {
              this.prebuildWake = null
              resolve()
            }
          })
        } else {
          await new Promise((r) => setTimeout(r, 0))
        }
      }
      if (!this.workers.length && !this.disposed) {
        this.plan(x, z)
      } else {
        this.buildMs.length = 0
        return
      }
    }
    while (this.queue.length && !this.disposed) {
      const t0 = performance.now()
      while (this.queue.length && performance.now() - t0 < 30) {
        const item = this.queue.shift()!
        this.buildSync(item.cx, item.cz, item.lod)
      }
      onProgress?.(total - this.queue.length, total)
      await new Promise((r) => setTimeout(r, 0))
    }
    // 耗时统计只看之后移动中的流式建块（预建时还有 JIT 预热）
    this.buildMs.length = 0
  }

  private pumpWorkers(maxPerWorker: number) {
    if (!this.queue.length) return
    const season = this.ctx.season()
    for (;;) {
      if (!this.queue.length) break
      // 选当前负载最低的 Worker
      let best: WorkerSlot | null = null
      for (let i = 0; i < this.workers.length; i++) {
        const s = this.workers[i]!
        if (s.busy < maxPerWorker && (!best || s.busy < best.busy)) best = s
      }
      if (!best) break
      const item = this.queue.shift()!
      const cur = this.loaded.get(item.key)
      if (cur && cur.lod === item.lod) continue
      const existing = this.inFlight.get(item.key)
      if (existing && existing.lod === item.lod) continue
      const id = this.nextJobId++
      this.inFlight.set(item.key, { id, lod: item.lod })
      best.busy++
      const msg: WorkerBuildMsg = { type: 'build', id, cx: item.cx, cz: item.cz, lod: item.lod, season }
      best.worker.postMessage(msg)
    }
  }

  private plan(x: number, z: number) {
    this.lastPlanX = x
    this.lastPlanZ = z
    this.lastPlanR = this.opts.radius
    const r = this.opts.radius
    const keep = r + CHUNK_SIZE // 卸载留一圈余量，来回走动时不反复建拆
    const keep2 = keep * keep
    const r2 = r * r
    const fx = x / CHUNK_SIZE - 0.5
    const fz = z / CHUNK_SIZE - 0.5
    // 卸载超距分块
    for (const c of this.loaded.values()) {
      const dx = (c.cx - fx) * CHUNK_SIZE
      const dz = (c.cz - fz) * CHUNK_SIZE
      if (dx * dx + dz * dz > keep2) this.unload(c)
    }
    // 取消已经跑出视距的在途任务与已完成未提交结果
    for (const [k] of this.inFlight) {
      const comma = k.indexOf(',')
      const cx = Number(k.slice(0, comma))
      const cz = Number(k.slice(comma + 1))
      const dx = (cx - fx) * CHUNK_SIZE
      const dz = (cz - fz) * CHUNK_SIZE
      if (dx * dx + dz * dz > keep2) this.inFlight.delete(k)
    }
    for (let i = this.completed.length - 1; i >= 0; i--) {
      const c = this.completed[i]!.result
      const dx = (c.cx - fx) * CHUNK_SIZE
      const dz = (c.cz - fz) * CHUNK_SIZE
      if (dx * dx + dz * dz > keep2) this.completed.splice(i, 1)
    }
    // 需要建或需要升降级 LOD 的分块，近的先建
    const n = Math.ceil(r / CHUNK_SIZE) + 1
    const ccx = Math.floor(x / CHUNK_SIZE)
    const ccz = Math.floor(z / CHUNK_SIZE)
    const queue: QueueItem[] = []
    for (let cx = ccx - n; cx <= ccx + n; cx++) {
      for (let cz = ccz - n; cz <= ccz + n; cz++) {
        if (!this.data.inBounds(cx, cz)) continue
        const dx = (cx - fx) * CHUNK_SIZE
        const dz = (cz - fz) * CHUNK_SIZE
        const d2 = dx * dx + dz * dz
        if (d2 > r2) continue
        const d = Math.sqrt(d2)
        const key = chunkKey(cx, cz)
        const existing = this.loaded.get(key)
        let lod: 0 | 1
        if (existing) {
          // 滞回区间：近→远 640，远→近 500，避免在边界反复重绘
          if (existing.lod === 1 && d <= LOD_UPGRADE) lod = 0
          else if (existing.lod === 0 && d >= LOD_DOWNGRADE) lod = 1
          else continue
        } else {
          lod = d <= LOD_FAR ? 0 : 1
        }
        const fly = this.inFlight.get(key)
        if (fly && fly.lod === lod) continue
        if (this.completed.some((c) => c.key === key && c.result.lod === lod)) continue
        queue.push({ key, cx, cz, lod, d })
      }
    }
    queue.sort((a, b) => a.d - b.d)
    this.queue = queue
  }

  private buildSync(cx: number, cz: number, lod: 0 | 1) {
    const key = chunkKey(cx, cz)
    const cur = this.loaded.get(key)
    if (cur && cur.lod === lod) return
    const t0 = performance.now()
    const result = buildChunkData(cx, cz, lod, this.ctx.season(), this.env)
    this.commit(result, performance.now() - t0)
  }

  private commit(r: ChunkBuildResult, workerMs: number) {
    const key = chunkKey(r.cx, r.cz)
    const prev = this.loaded.get(key)
    if (prev) {
      this.ctx.collision.removeOwner(key)
      this.ctx.interact.removeOwner(key)
    }
    this.batches.parks.set(key, r.parks)
    this.batches.water.set(key, r.water)
    this.batches.roads.set(key, r.roads)
    this.batches.elevated.set(key, r.elevated)
    this.batches.buildings.set(key, r.buildings)
    this.batches.glass.set(key, r.glass)
    this.trees.set(key, r.treeBoxes)
    this.ctx.collision.add(key, r.colliders)
    const metro = this.ctx.metro
    if (metro && r.entrances.length) {
      const points: InteractPoint[] = new Array(r.entrances.length)
      for (let i = 0; i < r.entrances.length; i++) {
        const e = r.entrances[i]!
        const ent = metro.entrances[e]!
        const st = metro.stations[ent.station]!
        const exit = ent.ref ? tr('{ref} 号口', { ref: ent.ref }) : tr('出入口')
        points[i] = { x: ent.pos[0], z: ent.pos[1], r: 5, label: tr('{station}站 · {exit}', { station: nameOf(st), exit }), action: '进站', kind: 'metro', station: ent.station, entrance: e }
      }
      this.ctx.interact.add(key, points)
    }
    this.loaded.set(key, { key, cx: r.cx, cz: r.cz, lod: r.lod })
    this.buildMs.push(workerMs)
    if (this.buildMs.length > 60) this.buildMs.shift()
  }

  private unload(c: LoadedChunk) {
    const key = c.key
    this.ctx.collision.removeOwner(key)
    this.ctx.interact.removeOwner(key)
    this.batches.parks.remove(key)
    this.batches.water.remove(key)
    this.batches.roads.remove(key)
    this.batches.elevated.remove(key)
    this.batches.buildings.remove(key)
    this.batches.glass.remove(key)
    this.trees.remove(key)
    this.loaded.delete(key)
  }

  dispose() {
    this.disposed = true
    for (const s of this.workers) s.worker.terminate()
    this.workers.length = 0
    this.inFlight.clear()
    this.completed.length = 0
    this.prebuildWake?.()
    for (const c of [...this.loaded.values()]) this.unload(c)
    this.batches.parks.dispose()
    this.batches.water.dispose()
    this.batches.roads.dispose()
    this.batches.elevated.dispose()
    this.batches.buildings.dispose()
    this.batches.glass.dispose()
    this.trees.dispose()
    this.queue = []
  }
}
