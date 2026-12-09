// 运行时的地铁系统：加载 metro.json，建线网图、行车轨迹和时刻表，提供路线规划和列车位置查询
import { METRO_DATA_VERSION, type MetroData, type MetroLine, type MetroService } from './data.ts'
import { buildGraph, planRoute, type MetroGraph, type Route, type RouteMode } from './network.ts'
import { ServicePath } from './path.ts'
import { departures, forEachTrainAt, serviceTimes, type ServiceTimes, type TrainState } from './timetable.ts'

export interface ServiceRuntime {
  line: MetroLine
  service: MetroService
  path: ServicePath
  times: ServiceTimes
  deps: number[]
}

export interface VisibleTrain {
  key: string
  rt: ServiceRuntime
  state: TrainState
  /** 车头所在的游戏弧长 */
  arc: number
  /** 车头离焦点的距离（格） */
  dist: number
}

const posScratch = { x: 0, z: 0, h: 0, arc: 0 }

export class MetroSystem {
  readonly data: MetroData
  readonly graph: MetroGraph
  readonly services: ServiceRuntime[]
  readonly lineById: Map<string, MetroLine>

  private constructor(data: MetroData) {
    this.data = data
    this.graph = buildGraph(data)
    this.lineById = new Map(data.lines.map((l) => [l.id, l]))
    this.services = data.lines.flatMap((line) =>
      line.services.map((service) => ({ line, service, path: new ServicePath(service), times: serviceTimes(service, line.kind, data.rules), deps: departures(service, data.rules) }))
    )
  }

  static async load(url: string): Promise<MetroSystem> {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`加载地铁数据失败：${res.status} ${url}`)
    const data = (await res.json()) as MetroData
    if (data.version !== METRO_DATA_VERSION) throw new Error(`地铁数据版本 ${data.version} 与引擎 ${METRO_DATA_VERSION} 不一致，请重新烘焙`)
    return new MetroSystem(data)
  }

  /** 直接用已经读好的数据（测试用） */
  static fromData(data: MetroData): MetroSystem {
    return new MetroSystem(data)
  }

  /** 离 (x, z) 最近的车站 */
  nearestStation(x: number, z: number) {
    let best = 0
    let bestD2 = Infinity
    const sts = this.data.stations
    for (let i = 0; i < sts.length; i++) {
      const p = sts[i]!.pos
      const dx = p[0] - x
      const dz = p[1] - z
      const d2 = dx * dx + dz * dz
      if (d2 < bestD2) {
        bestD2 = d2
        best = i
      }
    }
    return best
  }

  plan(from: number, to: number, mode: RouteMode = 'fastest'): Route | null {
    return planRoute(this.graph, from, to, mode)
  }

  /**
   * 游戏时刻 t 在 (x, z) 附近 radius 格内的列车，按距离排序，最多 max 列。
   * onSurface 过滤掉在隧道里的车（看不见）
   */
  trainsNear(t: number, x: number, z: number, radius: number, max: number, onSurface: (h: number) => boolean): VisibleTrain[] {
    const out: VisibleTrain[] = []
    const r2 = radius * radius
    const onlyAboveGround = !onSurface(-0.5)
    for (let si = 0; si < this.services.length; si++) {
      const rt = this.services[si]!
      const path = rt.path
      // 高度与水平包围盒 O(1) 粗筛：纯地下交路或地上段全部在视距外直接跳过
      if (onlyAboveGround) {
        if (path.surfaceKm.length === 0) continue
        if (x < path.sMinX - radius || x > path.sMaxX + radius || z < path.sMinZ - radius || z > path.sMaxZ + radius) continue
      } else if (x < path.minX - radius || x > path.maxX + radius || z < path.minZ - radius || z > path.maxZ + radius) continue
      const spans = onlyAboveGround ? path.surfaceKm : null
      forEachTrainAt(rt.service, rt.times, rt.deps, t, (run, km, atStop, next) => {
        if (spans) {
          let inSpan = false
          for (let j = 0; j < spans.length; j += 2) {
            if (km >= spans[j]! && km <= spans[j + 1]!) {
              inSpan = true
              break
            }
          }
          if (!inSpan) return
        }
        path.posAtKm(km, posScratch)
        if (!onSurface(posScratch.h)) return
        const dx = posScratch.x - x
        const dz = posScratch.z - z
        const d2 = dx * dx + dz * dz
        if (d2 > r2) return
        out.push({ key: `${rt.service.id}#${run}`, rt, state: { run, km, atStop, next }, arc: posScratch.arc, dist: Math.sqrt(d2) })
      })
    }
    out.sort((a, b) => a.dist - b.dist)
    return out.length > max ? out.slice(0, max) : out
  }
}
