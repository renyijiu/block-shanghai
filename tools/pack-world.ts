// 将现有的 5 个烘焙 JSON（world/water/parks/roads/districts）离线打包为紧凑二进制 world.bin
// （包含预三角化索引 + 去重道路样式表 + Int16 分块相对坐标）。用法：node tools/pack-world.ts
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { AreaLayer, DistrictLayer, RoadLayer, WorldMeta } from '../src/engine/world/data.ts'
import { encodeWorldBinary } from '../src/engine/world/worldBinary.ts'

const dir = join(import.meta.dirname, '..', 'src', 'cities', 'shanghai', 'data')
const read = <T>(n: string) => JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8')) as T

const t0 = performance.now()
const bin = encodeWorldBinary({
  meta: read<WorldMeta>('world'),
  water: read<AreaLayer>('water'),
  parks: read<AreaLayer>('parks'),
  roads: read<RoadLayer>('roads'),
  districts: read<DistrictLayer>('districts')
})
const out = join(dir, 'world.bin')
writeFileSync(out, bin)
const rawSize = statSync(out).size
const gzSize = gzipSync(bin, { level: 9 }).byteLength
console.log(`→ world.bin ${(rawSize / 1048576).toFixed(2)} MB (gzip ${(gzSize / 1024).toFixed(0)} KB)，用时 ${((performance.now() - t0) / 1000).toFixed(2)} 秒`)
