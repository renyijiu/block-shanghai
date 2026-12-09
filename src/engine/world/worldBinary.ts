// 紧凑二进制世界数据编解码（world.bin）：
// - 道路样式表去重（34,455 条 → ~52 条）
// - 分块坐标按分块原点相对偏移存为 Int16（0.1 格精度，与烘焙 round1 完全无损）
// - 水面与公园离线预三角化并存为 Uint16 索引，运行时直接跳过 ShapeUtils.triangulateShape
// - 体积从 6.66 MB JSON 压到 ~1.3 MB 二进制，且可直接零拷贝传给 Web Worker
import { CHUNK_SIZE, chunkKey } from './chunks.ts'
import { triangulatePolygon } from './chunkMesh.ts'
import { WORLD_DATA_VERSION, type AreaLayer, type AreaPiece, type DistrictLayer, type FlatRing, type RoadInfo, type RoadLayer, type RoadPiece, type WorldMeta } from './data.ts'

const MAGIC = 0x57485342 // 'BSHW'
const BIN_VERSION = 1

export interface WorldLayers {
  meta: WorldMeta
  water: AreaLayer
  parks: AreaLayer
  roads: RoadLayer
  districts: DistrictLayer
}

interface BinaryHeader {
  meta: WorldMeta
  districts: DistrictLayer
  roadInfos: RoadInfo[]
  waterKinds: string[]
  parkKinds: string[]
}

/** 可扩容的二进制写入器（打包工具用） */
class BinWriter {
  private buf = new ArrayBuffer(1024 * 1024)
  private u8 = new Uint8Array(this.buf)
  private dv = new DataView(this.buf)
  pos = 0

  private grow(add: number) {
    const need = this.pos + add
    if (need <= this.buf.byteLength) return
    let cap = this.buf.byteLength
    while (cap < need) cap *= 2
    const next = new ArrayBuffer(cap)
    new Uint8Array(next).set(this.u8.subarray(0, this.pos))
    this.buf = next
    this.u8 = new Uint8Array(next)
    this.dv = new DataView(next)
  }

  align4() {
    const pad = (4 - (this.pos & 3)) & 3
    if (pad) {
      this.grow(pad)
      this.u8.fill(0, this.pos, this.pos + pad)
      this.pos += pad
    }
  }

  u8Write(v: number) {
    this.grow(1)
    this.u8[this.pos++] = v
  }
  u16(v: number) {
    this.grow(2)
    this.dv.setUint16(this.pos, v, true)
    this.pos += 2
  }
  i16(v: number) {
    this.grow(2)
    this.dv.setInt16(this.pos, v, true)
    this.pos += 2
  }
  u32(v: number) {
    this.grow(4)
    this.dv.setUint32(this.pos, v, true)
    this.pos += 4
  }
  bytes(src: Uint8Array) {
    this.grow(src.byteLength)
    this.u8.set(src, this.pos)
    this.pos += src.byteLength
  }

  finish(): Uint8Array {
    return new Uint8Array(this.buf, 0, this.pos)
  }
}

function cleanRing(ring: FlatRing): FlatRing {
  let len = ring.length
  while (len >= 6 && ring[len - 2] === ring[0] && ring[len - 1] === ring[1]) len -= 2
  return len === ring.length ? ring : ring.slice(0, len)
}

function cleanPolygon(poly: FlatRing[]): FlatRing[] {
  const out: FlatRing[] = []
  for (let i = 0; i < poly.length; i++) {
    const r = cleanRing(poly[i]!)
    if (r.length >= 6) out.push(r)
  }
  return out
}
function parseChunkKey(k: string): [number, number] {
  const c = k.indexOf(',')
  return [Number(k.slice(0, c)), Number(k.slice(c + 1))]
}

/** 打包 5 个世界图层为紧凑二进制（含预三角化索引和去重道路样式表） */
export function encodeWorldBinary(layers: WorldLayers): Uint8Array {
  // 1. 道路样式去重（运行时只用 class / width / level / bridge）
  const roadInfos: RoadInfo[] = []
  const roadMap = new Map<string, number>()
  const remap = new Uint16Array(layers.roads.roads.length)
  for (let i = 0; i < layers.roads.roads.length; i++) {
    const r = layers.roads.roads[i]!
    const key = `${r.class}|${r.width}|${r.level}|${r.bridge ? 1 : 0}`
    let id = roadMap.get(key)
    if (id === undefined) {
      id = roadInfos.length
      roadMap.set(key, id)
      roadInfos.push({ name: '', class: r.class, width: r.width, level: r.level, bridge: r.bridge })
    }
    remap[i] = id
  }

  const collectKinds = (layer: AreaLayer) => {
    const kinds: string[] = []
    const map = new Map<string, number>()
    for (const list of Object.values(layer.chunks)) {
      for (const p of list) {
        if (!map.has(p.kind)) {
          map.set(p.kind, kinds.length)
          kinds.push(p.kind)
        }
      }
    }
    return { kinds, map }
  }
  const wk = collectKinds(layers.water)
  const pk = collectKinds(layers.parks)

  const header: BinaryHeader = {
    meta: layers.meta,
    districts: layers.districts,
    roadInfos,
    waterKinds: wk.kinds,
    parkKinds: pk.kinds
  }
  const headerBytes = new TextEncoder().encode(JSON.stringify(header))

  const w = new BinWriter()
  w.u32(MAGIC)
  w.u32(BIN_VERSION)
  w.u32(headerBytes.byteLength)
  w.bytes(headerBytes)
  w.align4()

  const writeAreaLayer = (layer: AreaLayer, kindMap: Map<string, number>) => {
    const entries = Object.entries(layer.chunks).filter(([, v]) => v.length > 0)
    w.u32(entries.length)
    for (const [k, pieces] of entries) {
      const [cx, cz] = parseChunkKey(k)
      const ox = cx * CHUNK_SIZE
      const oz = cz * CHUNK_SIZE
      w.i16(cx)
      w.i16(cz)
      w.u16(pieces.length)
      for (const p of pieces) {
        const poly = cleanPolygon(p.polygon)
        const tris = p.tris ?? triangulatePolygon(poly)
        w.u8Write(kindMap.get(p.kind)!)
        w.u8Write(poly.length)
        w.u32(tris.length)
        for (const ring of poly) {
          const nPts = ring.length >> 1
          w.u16(nPts)
          for (let i = 0; i < ring.length; i += 2) {
            w.i16(Math.round((ring[i]! - ox) * 10))
            w.i16(Math.round((ring[i + 1]! - oz) * 10))
          }
        }
        for (let i = 0; i < tris.length; i++) w.u16(tris[i]!)
      }
    }
    w.align4()
  }

  writeAreaLayer(layers.water, wk.map)
  writeAreaLayer(layers.parks, pk.map)

  // 道路分块
  const roadEntries = Object.entries(layers.roads.chunks).filter(([, v]) => v.length > 0)
  w.u32(roadEntries.length)
  for (const [k, pieces] of roadEntries) {
    const [cx, cz] = parseChunkKey(k)
    const ox = cx * CHUNK_SIZE
    const oz = cz * CHUNK_SIZE
    w.i16(cx)
    w.i16(cz)
    w.u16(pieces.length)
    for (const [idx, pts] of pieces) {
      w.u16(remap[idx]!)
      const nPts = pts.length / 3
      w.u16(nPts)
      for (let i = 0; i < pts.length; i += 3) {
        w.i16(Math.round((pts[i]! - ox) * 10))
        w.i16(Math.round((pts[i + 1]! - oz) * 10))
        w.i16(Math.round(pts[i + 2]! * 10))
      }
    }
  }
  return w.finish()
}

/** 解码紧凑二进制世界包 → 运行时 WorldLayers（直接带预计算包围盒与预三角化索引） */
export function decodeWorldBinary(buffer: ArrayBuffer): WorldLayers {
  const dv = new DataView(buffer)
  let pos = 0
  const magic = dv.getUint32(pos, true); pos += 4
  if (magic !== MAGIC) throw new Error('无效的二进制世界数据头')
  const ver = dv.getUint32(pos, true); pos += 4
  if (ver !== BIN_VERSION) throw new Error(`二进制世界数据版本 ${ver} 与引擎 ${BIN_VERSION} 不一致`)
  const headerLen = dv.getUint32(pos, true); pos += 4
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, pos, headerLen))) as BinaryHeader
  pos += headerLen
  pos = (pos + 3) & ~3
  if (header.meta.version !== WORLD_DATA_VERSION) throw new Error(`地图数据版本 ${header.meta.version} 与引擎 ${WORLD_DATA_VERSION} 不一致，请重新烘焙`)

  const readAreaLayer = (kinds: string[]): AreaLayer => {
    const chunkCount = dv.getUint32(pos, true); pos += 4
    const chunks: Record<string, AreaPiece[]> = {}
    for (let c = 0; c < chunkCount; c++) {
      const cx = dv.getInt16(pos, true); pos += 2
      const cz = dv.getInt16(pos, true); pos += 2
      const pieceCount = dv.getUint16(pos, true); pos += 2
      const ox = cx * CHUNK_SIZE
      const oz = cz * CHUNK_SIZE
      const pieces: AreaPiece[] = new Array(pieceCount)
      for (let p = 0; p < pieceCount; p++) {
        const kind = kinds[dv.getUint8(pos++)]!
        const ringCount = dv.getUint8(pos++)
        const triLen = dv.getUint32(pos, true); pos += 4
        const polygon: FlatRing[] = new Array(ringCount)
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
        for (let r = 0; r < ringCount; r++) {
          const nPts = dv.getUint16(pos, true); pos += 2
          const ring: number[] = new Array(nPts * 2)
          for (let i = 0; i < nPts * 2; i += 2) {
            const x = ox + dv.getInt16(pos, true) * 0.1; pos += 2
            const z = oz + dv.getInt16(pos, true) * 0.1; pos += 2
            ring[i] = x
            ring[i + 1] = z
            if (r === 0) {
              if (x < x0) x0 = x
              if (x > x1) x1 = x
              if (z < z0) z0 = z
              if (z > z1) z1 = z
            }
          }
          polygon[r] = ring
        }
        const tris = new Uint16Array(triLen)
        for (let i = 0; i < triLen; i++) {
          tris[i] = dv.getUint16(pos, true); pos += 2
        }
        pieces[p] = { kind, polygon, tris, bounds: [x0, z0, x1, z1] }
      }
      chunks[chunkKey(cx, cz)] = pieces
    }
    pos = (pos + 3) & ~3
    return { version: WORLD_DATA_VERSION, chunks }
  }

  const water = readAreaLayer(header.waterKinds)
  const parks = readAreaLayer(header.parkKinds)

  const roadChunkCount = dv.getUint32(pos, true); pos += 4
  const roadChunks: Record<string, RoadPiece[]> = {}
  for (let c = 0; c < roadChunkCount; c++) {
    const cx = dv.getInt16(pos, true); pos += 2
    const cz = dv.getInt16(pos, true); pos += 2
    const pieceCount = dv.getUint16(pos, true); pos += 2
    const ox = cx * CHUNK_SIZE
    const oz = cz * CHUNK_SIZE
    const pieces: RoadPiece[] = new Array(pieceCount)
    for (let p = 0; p < pieceCount; p++) {
      const idx = dv.getUint16(pos, true); pos += 2
      const nPts = dv.getUint16(pos, true); pos += 2
      const pts: number[] = new Array(nPts * 3)
      for (let i = 0; i < nPts * 3; i += 3) {
        pts[i] = ox + dv.getInt16(pos, true) * 0.1; pos += 2
        pts[i + 1] = oz + dv.getInt16(pos, true) * 0.1; pos += 2
        pts[i + 2] = dv.getInt16(pos, true) * 0.1; pos += 2
      }
      pieces[p] = [idx, pts]
    }
    roadChunks[chunkKey(cx, cz)] = pieces
  }

  return {
    meta: header.meta,
    water,
    parks,
    roads: { version: WORLD_DATA_VERSION, roads: header.roadInfos, chunks: roadChunks },
    districts: header.districts
  }
}
