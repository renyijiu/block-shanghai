// 按材质合批的 BatchedMesh 管理：把几十上百个分块的静态网格合并进极少数 BatchedMesh，
// 保留逐分块视锥裁剪（perObjectFrustumCulled），显著压低 Draw Call 和 WebGPURenderer 单物体开销
import * as THREE from 'three/webgpu'
import type { GeometryData } from '../build/geometry.ts'
import { toBufferGeometry } from '../build/mesh.ts'

const IDENTITY = new THREE.Matrix4()

interface Page {
  mesh: THREE.BatchedMesh
  active: number
  dirty: boolean
  maxInst: number
}

interface Entry {
  page: Page
  geoId: number
  instId: number
}

export interface BatcherOptions {
  /** 单页 BatchedMesh 的容量（超出时自动整理空洞或开新页，不在已上传 GPU 缓冲上直接扩容） */
  maxInstances: number
  maxVertices: number
  maxIndices: number
  /** 地面贴图图层（公园、水面、道路）不需要按深度排序；立体建筑开启前到后排序减少过绘 */
  sortObjects: boolean
}

export class ChunkBatcher {
  readonly root = new THREE.Group()
  private readonly material: THREE.Material
  private readonly opts: BatcherOptions
  private readonly pages: Page[] = []
  private readonly entries = new Map<string, Entry>()

  constructor(name: string, material: THREE.Material, opts: BatcherOptions) {
    this.root.name = `batch:${name}`
    this.material = material
    this.opts = opts
  }

  private createPage(minVerts: number, minIndices: number): Page {
    const maxV = Math.max(this.opts.maxVertices, minVerts)
    const maxI = Math.max(this.opts.maxIndices, minIndices)
    const mesh = new THREE.BatchedMesh(this.opts.maxInstances, maxV, maxI, this.material)
    mesh.name = `${this.root.name}#${this.pages.length}`
    // 整个批次跨越全城不做整体裁剪，改为逐分块实例视锥裁剪
    mesh.frustumCulled = false
    mesh.perObjectFrustumCulled = true
    mesh.sortObjects = this.opts.sortObjects
    mesh.visible = false
    this.root.add(mesh)
    const page: Page = { mesh, active: 0, dirty: false, maxInst: this.opts.maxInstances }
    this.pages.push(page)
    return page
  }

  private findPage(verts: number, indices: number): Page {
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i]!
      if (p.active < p.maxInst && p.mesh.unusedVertexCount >= verts && p.mesh.unusedIndexCount >= indices) return p
    }
    // 先整理已有空洞再考虑新开页，避免流式卸载后内存碎片膨胀
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i]!
      if (!p.dirty || p.active >= p.maxInst) continue
      p.mesh.optimize()
      p.dirty = false
      if (p.mesh.unusedVertexCount >= verts && p.mesh.unusedIndexCount >= indices) return p
    }
    return this.createPage(verts, indices)
  }

  set(key: string, data: GeometryData | null) {
    if (this.entries.has(key)) this.remove(key)
    if (!data || !data.index.length) return
    const verts = data.position.length / 3
    const indices = data.index.length
    const page = this.findPage(verts, indices)
    const temp = toBufferGeometry(data, true)
    const geoId = page.mesh.addGeometry(temp)
    const instId = page.mesh.addInstance(geoId)
    page.mesh.setMatrixAt(instId, IDENTITY)
    page.active++
    page.mesh.visible = true
    temp.dispose()
    this.entries.set(key, { page, geoId, instId })
  }

  remove(key: string) {
    const e = this.entries.get(key)
    if (!e) return
    this.entries.delete(key)
    const { page, geoId, instId } = e
    page.mesh.deleteInstance(instId)
    page.mesh.deleteGeometry(geoId)
    page.active--
    page.dirty = true
    if (page.active <= 0) {
      page.active = 0
      page.mesh.visible = false
      page.mesh.optimize()
      page.dirty = false
    }
  }

  dispose() {
    for (const p of this.pages) {
      p.mesh.dispose()
      p.mesh.removeFromParent()
    }
    this.pages.length = 0
    this.entries.clear()
  }
}
