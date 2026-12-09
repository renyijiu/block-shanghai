// 交通载具对象池（渡轮、游船、观光巴士共用）：预创建共享几何体的分组池，每帧按 key 复原 / 复用槽位并计算座位世界坐标
import * as THREE from 'three/webgpu'
import type { GeometryData } from '../build/geometry.ts'
import { disposeObjectMeshes, toBufferGeometry } from '../build/mesh.ts'

export interface VehiclePose {
  x: number
  z: number
  angle: number
}

export interface PooledVehicle<K extends string> {
  kind: K
  key: string
  pose: VehiclePose
}

interface Slot<K extends string> {
  kind: K
  group: THREE.Group
  key: string | null
}

/** 载具上局部座位 [lx, ly, lz]（x 朝车/船头）换算到世界坐标 */
export function seatWorldPose(pose: VehiclePose, local: readonly [number, number, number], yOffset = 0) {
  const [lx, ly, lz] = local
  const c = Math.cos(pose.angle)
  const s = Math.sin(pose.angle)
  return { x: pose.x + lx * c - lz * s, y: yOffset + ly, z: pose.z + lx * s + lz * c, angle: pose.angle }
}

export class VehiclePool<K extends string> {
  private readonly slots: Slot<K>[] = []
  private readonly sharedGeos = new Set<THREE.BufferGeometry>()
  private readonly activeKeys = new Set<string>()

  /** 为某一型号预创建 count 个共享本体/灯光几何体的载具节点 */
  addKind(
    parent: THREE.Object3D,
    kind: K,
    count: number,
    parts: { data: GeometryData | null; material: THREE.Material }[]
  ) {
    const meshes = parts.flatMap((p) => {
      if (!p.data) return []
      const geo = toBufferGeometry(p.data)
      this.sharedGeos.add(geo)
      return [{ geo, material: p.material }]
    })
    for (let i = 0; i < count; i++) {
      const group = new THREE.Group()
      for (const m of meshes) group.add(new THREE.Mesh(m.geo, m.material))
      group.visible = false
      parent.add(group)
      this.slots.push({ kind, group, key: null })
    }
  }

  /** 按当前可见载具列表同步显示和位置（无每帧 Set 分配） */
  sync(want: PooledVehicle<K>[], yOffset = 0) {
    const keys = this.activeKeys
    keys.clear()
    for (let i = 0; i < want.length; i++) keys.add(want[i]!.key)
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]!
      if (s.key && !keys.has(s.key)) {
        s.key = null
        s.group.visible = false
      }
    }
    for (let i = 0; i < want.length; i++) {
      const w = want[i]!
      let slot: Slot<K> | undefined
      let free: Slot<K> | undefined
      for (let j = 0; j < this.slots.length; j++) {
        const s = this.slots[j]!
        if (s.key === w.key) {
          slot = s
          break
        }
        if (!free && !s.key && s.kind === w.kind) free = s
      }
      slot ??= free
      if (!slot) continue
      slot.key = w.key
      slot.group.visible = true
      slot.group.position.set(w.pose.x, yOffset, w.pose.z)
      slot.group.rotation.y = -w.pose.angle
    }
  }

  dispose(root: THREE.Object3D) {
    disposeObjectMeshes(root, (m) => this.sharedGeos.has(m.geometry))
    for (const g of this.sharedGeos) g.dispose()
    this.sharedGeos.clear()
    this.slots.length = 0
  }
}
