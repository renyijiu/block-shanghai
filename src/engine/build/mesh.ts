// GeometryData → Three.js BufferGeometry / Mesh 的共用转换与资源释放工具（保持 geometry.ts 零 Three.js 依赖供 Worker 使用）
import * as THREE from 'three/webgpu'
import type { GeometryData } from './geometry.ts'

export function toBufferGeometry(d: GeometryData, bounds = false): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(d.position, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3))
  g.setAttribute('color', new THREE.BufferAttribute(d.color, 3))
  if (d.win) g.setAttribute('win', new THREE.BufferAttribute(d.win, 1))
  g.setIndex(new THREE.BufferAttribute(d.index, 1))
  if (bounds) g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

export function toMesh(d: GeometryData | null, material: THREE.Material, name = '', staticMatrix = false): THREE.Mesh | null {
  if (!d) return null
  const m = new THREE.Mesh(toBufferGeometry(d), material)
  if (name) m.name = name
  if (staticMatrix) m.matrixAutoUpdate = false
  return m
}

export function disposeObjectMeshes(root: THREE.Object3D, skip?: (m: THREE.Mesh) => boolean) {
  root.traverse((o) => {
    if (o instanceof THREE.Mesh && !skip?.(o)) o.geometry.dispose()
  })
}
