// 通用分块 Web Worker 宿主：由具体城市包的 chunkWorker.ts 调用，把分块几何、地块、行道树生成完全挪出主线程
import type { CityBuildings } from '../city.ts'
import { createProjection, type ProjectionConfig } from '../geo/projection.ts'
import type { MetroData } from '../metro/data.ts'
import type { Season } from '../sky/weather.ts'
import { buildChunkData, buildLineColorMap, collectTransferables, inPierFreeZones, type ChunkBuildEnv, type ChunkBuildResult, type PierFreeZone } from './chunkBuild.ts'
import { DistrictIndex } from './districts.ts'
import type { Lot } from './lots.ts'
import { decodeWorldBinary, type WorldLayers } from './worldBinary.ts'
import { WorldData } from './WorldData.ts'

export type WorkerInitMsg = {
  type: 'init'
  worldBin: ArrayBuffer | null
  worldLayers: WorldLayers | null
  metro: MetroData | null
  landmarkObstacles: Lot[]
  pierFreeZones: PierFreeZone[]
}

export type WorkerBuildMsg = {
  type: 'build'
  id: number
  cx: number
  cz: number
  lod: 0 | 1
  season: Season
}

export type WorkerInMsg = WorkerInitMsg | WorkerBuildMsg

export type WorkerOutMsg = {
  type: 'built'
  id: number
  ms: number
  result: ChunkBuildResult
}

interface WorkerScope {
  addEventListener(type: 'message', listener: (ev: MessageEvent<WorkerInMsg>) => void): void
  postMessage(message: WorkerOutMsg, transfer?: ArrayBuffer[]): void
}

export function startChunkWorker(buildings: CityBuildings, projConfig: ProjectionConfig) {
  const scope = globalThis as unknown as WorkerScope
  const proj = createProjection(projConfig)
  let env: ChunkBuildEnv | null = null

  scope.addEventListener('message', (ev) => {
    const msg = ev.data
    if (msg.type === 'init') {
      const layers = msg.worldBin ? decodeWorldBinary(msg.worldBin) : msg.worldLayers!
      const data = WorldData.fromLayers(layers)
      const districts = new DistrictIndex(layers.districts)
      const zones = msg.pierFreeZones
      env = {
        data,
        buildings,
        districts,
        proj,
        metro: msg.metro,
        lineColors: buildLineColorMap(msg.metro),
        landmarkObstacles: msg.landmarkObstacles,
        pierFree: zones.length ? (x, z) => inPierFreeZones(zones, x, z) : undefined
      }
      return
    }
    if (msg.type === 'build' && env) {
      const t0 = performance.now()
      const result = buildChunkData(msg.cx, msg.cz, msg.lod, msg.season, env)
      const ms = performance.now() - t0
      scope.postMessage({ type: 'built', id: msg.id, ms, result }, collectTransferables(result))
    }
  })
}
