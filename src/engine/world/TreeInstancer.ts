// 全局行道树实例化渲染器：把近景分块里所有行道树的树干、树冠、冬枝合并到极少数 InstancedMesh（通常 1–2 次绘制），
// 卸载分块时 O(K) swap-pop 回收槽位，免去把上万棵树烘进静态网格的顶点和显存膨胀
import * as THREE from 'three/webgpu'
import { GeoBuilder } from '../build/geometry.ts'

const PAGE_CAPACITY = 8192
/** 每个实例在扁平数组里占 9 个 float：[cx, cy, cz, sx, sy, sz, r, g, b] */
export const TREE_BOX_STRIDE = 9

function unitTreeBoxGeometry(): THREE.BufferGeometry {
  // 5 面无底面的单位方块 [-0.5, 0.5]^3，和 GeoBuilder.box 完全一致
  const g = new GeoBuilder()
  g.box(-0.5, -0.5, -0.5, 0.5, 0.5, 0.5, [1, 1, 1])
  const d = g.build()!
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(d.position, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3))
  geo.setIndex(new THREE.BufferAttribute(d.index, 1))
  geo.computeBoundingSphere()
  return geo
}

interface SlotRef {
  owner: string
  /** 在 owner 列表里的下标 */
  ownerIdx: number
}

interface TreePage {
  mesh: THREE.InstancedMesh
  count: number
  refs: SlotRef[]
  dirty: boolean
}

export class TreeInstancer {
  readonly root = new THREE.Group()
  private readonly geometry: THREE.BufferGeometry
  private readonly material: THREE.MeshLambertMaterial
  private readonly pages: TreePage[] = []
  /** owner → 该分块占用的实例槽位（页对象 + 槽位下标） */
  private readonly owners = new Map<string, { page: TreePage; slot: number }[]>()
  private readonly m = new THREE.Matrix4()
  private readonly c = new THREE.Color()

  constructor() {
    this.root.name = 'street trees'
    this.geometry = unitTreeBoxGeometry()
    this.material = new THREE.MeshLambertMaterial({ color: 0xffffff })
  }

  private createPage(): TreePage {
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, PAGE_CAPACITY)
    mesh.name = `trees#${this.pages.length}`
    mesh.count = 0
    mesh.frustumCulled = false
    mesh.visible = false
    // 初始化 instanceColor 缓冲（WebGPURenderer 要求首帧前已创建）
    mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
    this.root.add(mesh)
    const page: TreePage = { mesh, count: 0, refs: new Array(PAGE_CAPACITY), dirty: false }
    this.pages.push(page)
    return page
  }

  private allocSlot(owner: string, ownerIdx: number): { page: TreePage; slot: number } {
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i]!
      if (p.count < PAGE_CAPACITY) {
        const slot = p.count++
        p.refs[slot] = { owner, ownerIdx }
        return { page: p, slot }
      }
    }
    const p = this.createPage()
    const slot = p.count++
    p.refs[slot] = { owner, ownerIdx }
    return { page: p, slot }
  }

  /** 设置某个分块的行道树实例数据（boxes 每 9 个数为一个方块） */
  set(owner: string, boxes: Float32Array | null) {
    if (this.owners.has(owner)) this.remove(owner)
    if (!boxes || !boxes.length) return
    const n = boxes.length / TREE_BOX_STRIDE
    const list: { page: TreePage; slot: number }[] = new Array(n)
    const m = this.m
    const c = this.c
    for (let i = 0; i < n; i++) {
      const o = i * TREE_BOX_STRIDE
      const entry = this.allocSlot(owner, i)
      list[i] = entry
      const { page, slot } = entry
      const me = m.elements
      me[0] = boxes[o + 3]!; me[1] = 0; me[2] = 0; me[3] = 0
      me[4] = 0; me[5] = boxes[o + 4]!; me[6] = 0; me[7] = 0
      me[8] = 0; me[9] = 0; me[10] = boxes[o + 5]!; me[11] = 0
      me[12] = boxes[o]!; me[13] = boxes[o + 1]!; me[14] = boxes[o + 2]!; me[15] = 1
      page.mesh.setMatrixAt(slot, m)
      // boxes 里已经是线性空间 RGB，直接写入 Color 避免再次 sRGB 转换
      c.r = boxes[o + 6]!
      c.g = boxes[o + 7]!
      c.b = boxes[o + 8]!
      page.mesh.setColorAt(slot, c)
      page.dirty = true
    }
    this.owners.set(owner, list)
    this.flush()
  }

  /** 卸载分块：用页尾实例 swap-pop 填补空位，保持实例数组紧凑 */
  remove(owner: string) {
    const list = this.owners.get(owner)
    if (!list) return
    const m = this.m
    const c = this.c
    for (let i = 0; i < list.length; i++) {
      const { page, slot } = list[i]!
      const last = --page.count
      if (slot !== last) {
        page.mesh.getMatrixAt(last, m)
        page.mesh.setMatrixAt(slot, m)
        page.mesh.getColorAt(last, c)
        page.mesh.setColorAt(slot, c)
        const moved = page.refs[last]!
        page.refs[slot] = moved
        const movedList = this.owners.get(moved.owner)
        if (movedList) movedList[moved.ownerIdx]!.slot = slot
      }
      page.refs[last] = undefined!
      page.dirty = true
    }
    this.owners.delete(owner)
    this.flush()
  }

  private flush() {
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i]!
      if (!p.dirty) continue
      p.dirty = false
      p.mesh.count = p.count
      p.mesh.visible = p.count > 0
      if (p.count > 0) {
        p.mesh.instanceMatrix.needsUpdate = true
        if (p.mesh.instanceColor) p.mesh.instanceColor.needsUpdate = true
      }
    }
  }

  dispose() {
    for (const p of this.pages) {
      p.mesh.dispose()
      p.mesh.removeFromParent()
    }
    this.pages.length = 0
    this.owners.clear()
    this.geometry.dispose()
    this.material.dispose()
  }
}
