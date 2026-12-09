// 加载城市包的烘焙数据（优先单个紧凑二进制 world.bin，兼容旧版 5 个 JSON），常驻内存，按分块键取用
import { WORLD_DATA_VERSION, type AreaLayer, type AreaPiece, type DistrictLayer, type RoadLayer, type RoadPiece, type WorldMeta } from './data.ts'
import { decodeWorldBinary, type WorldLayers } from './worldBinary.ts'

export type WorldDataUrls =
  | {
      /** 紧凑二进制世界包（含预三角化与去重道路表），单次请求加载 */
      bin: string
    }
  | {
      bin?: string
      world: string
      water: string
      parks: string
      roads: string
      districts: string
    }

export class WorldData {
  readonly meta: WorldMeta
  readonly water: AreaLayer
  readonly parks: AreaLayer
  readonly roads: RoadLayer
  readonly districts: DistrictLayer
  /** 二进制原始缓冲（若从 world.bin 加载则保留，用于低开销传给 Web Worker） */
  readonly rawBinary: ArrayBuffer | null

  private constructor(meta: WorldMeta, water: AreaLayer, parks: AreaLayer, roads: RoadLayer, districts: DistrictLayer, rawBinary: ArrayBuffer | null = null) {
    this.meta = meta
    this.water = water
    this.parks = parks
    this.roads = roads
    this.districts = districts
    this.rawBinary = rawBinary
  }

  /** 从已解码的图层直接构建（供 Worker 或测试使用） */
  static fromLayers(layers: WorldLayers, rawBinary: ArrayBuffer | null = null): WorldData {
    return new WorldData(layers.meta, layers.water, layers.parks, layers.roads, layers.districts, rawBinary)
  }

  static async load(urls: WorldDataUrls, onProgress?: (done: number, total: number) => void): Promise<WorldData> {
    if ('bin' in urls && urls.bin) {
      const res = await fetch(urls.bin)
      if (!res.ok) throw new Error(`加载地图数据失败：${res.status} ${urls.bin}`)
      const buf = await res.arrayBuffer()
      const layers = decodeWorldBinary(buf)
      onProgress?.(1, 1)
      return WorldData.fromLayers(layers, buf)
    }
    const jsonUrls = urls as Exclude<WorldDataUrls, { bin: string }>
    let done = 0
    const get = async <T extends { version: number }>(url: string): Promise<T> => {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`加载地图数据失败：${res.status} ${url}`)
      const json = (await res.json()) as T
      if (json.version !== WORLD_DATA_VERSION) throw new Error(`地图数据版本 ${json.version} 与引擎 ${WORLD_DATA_VERSION} 不一致，请重新烘焙`)
      onProgress?.(++done, 5)
      return json
    }
    const [meta, water, parks, roads, districts] = await Promise.all([
      get<WorldMeta>(jsonUrls.world),
      get<AreaLayer>(jsonUrls.water),
      get<AreaLayer>(jsonUrls.parks),
      get<RoadLayer>(jsonUrls.roads),
      get<DistrictLayer>(jsonUrls.districts)
    ])
    return new WorldData(meta, water, parks, roads, districts)
  }

  /** 分块是否在世界范围内 */
  inBounds(cx: number, cz: number) {
    const c = this.meta.chunks
    return cx >= c.minX && cx <= c.maxX && cz >= c.minZ && cz <= c.maxZ
  }

  chunk(key: string): { water: AreaPiece[]; parks: AreaPiece[]; roads: RoadPiece[] } {
    return { water: this.water.chunks[key] ?? [], parks: this.parks.chunks[key] ?? [], roads: this.roads.chunks[key] ?? [] }
  }
}
