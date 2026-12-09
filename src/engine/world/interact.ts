// 交互点：按 owner（分块、景点）登记，卸载时一并清理（docs/02 第 5 节）。玩家走近时提示，按 E 或点按钮触发
export interface InteractPoint {
  x: number
  z: number
  /** 触发半径（格） */
  r: number
  /** 高处的交互点（观光层的电梯口）：玩家脚底高度相差 3 格以内才触发 */
  y?: number
  /** 提示文字，如“进站 · 人民广场 · 2 号口” */
  label: string
  /** 按钮上的短文字，如“进站” */
  action: string
  kind: 'metro' | 'elevator' | 'boat' | 'interior' | 'npc' | 'shop' | 'culture' | 'bus' | 'ride'
  /** 地铁口：车站序号、出入口序号 */
  station?: number
  entrance?: number
  /** 电梯：目标位置（世界坐标，y 是脚底高度）和到达后的提示 */
  target?: { x: number; y: number; z: number }
  arrive?: string
  /** 电梯属于哪个景点（登顶纪念品用） */
  landmark?: string
  /** 船：码头名 */
  pier?: string
  /** 路人：NPCManager 里的编号 */
  npc?: number
  /** 观光巴士：线路 id、站序号 */
  bus?: string
  stop?: number
  /** 游乐设施：景点里的设施 id（landmark 是哪个景点） */
  ride?: string
  /** 小店 id、文化牌对应的文化图鉴 id */
  shop?: string
  culture?: string
  /** 站内：要做的事（“gate:in”“platform:L2”“exit:12”“board:0”“alight”…），由 InteriorManager 处理 */
  go?: string
}

const CELL = 32
const INV_CELL = 1 / CELL
const cellKey = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768)

export class InteractRegistry {
  private readonly cells = new Map<number, InteractPoint[]>()
  private readonly owners = new Map<string, { p: InteractPoint; cells: number[] }[]>()

  add(owner: string, points: InteractPoint[]) {
    if (!points.length) return
    let list = this.owners.get(owner)
    if (!list) {
      list = []
      this.owners.set(owner, list)
    }
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!
      const cx0 = Math.floor((p.x - p.r) * INV_CELL)
      const cx1 = Math.floor((p.x + p.r) * INV_CELL)
      const cz0 = Math.floor((p.z - p.r) * INV_CELL)
      const cz1 = Math.floor((p.z + p.r) * INV_CELL)
      const keys: number[] = []
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cz = cz0; cz <= cz1; cz++) {
          const k = cellKey(cx, cz)
          let arr = this.cells.get(k)
          if (!arr) {
            arr = []
            this.cells.set(k, arr)
          }
          arr.push(p)
          keys.push(k)
        }
      }
      list.push({ p, cells: keys })
    }
  }

  removeOwner(owner: string) {
    const list = this.owners.get(owner)
    if (!list) return
    for (let j = 0; j < list.length; j++) {
      const { p, cells } = list[j]!
      for (let c = 0; c < cells.length; c++) {
        const k = cells[c]!
        const arr = this.cells.get(k)
        if (!arr) continue
        const i = arr.indexOf(p)
        if (i >= 0) {
          const last = arr.pop()!
          if (i < arr.length) arr[i] = last
        }
        if (!arr.length) this.cells.delete(k)
      }
    }
    this.owners.delete(owner)
  }

  /** 离 (x, z) 最近、且在触发半径内的交互点；y 是玩家脚底高度 */
  nearest(x: number, z: number, y = 0): InteractPoint | null {
    const arr = this.cells.get(cellKey(Math.floor(x * INV_CELL), Math.floor(z * INV_CELL)))
    if (!arr) return null
    let best: InteractPoint | null = null
    let bestD2 = Infinity
    for (let i = 0; i < arr.length; i++) {
      const p = arr[i]!
      if (Math.abs((p.y ?? 0) - y) > 3) continue
      const dx = p.x - x
      const dz = p.z - z
      const d2 = dx * dx + dz * dz
      if (d2 <= p.r * p.r && d2 < bestD2) {
        bestD2 = d2
        best = p
      }
    }
    return best
  }
}
