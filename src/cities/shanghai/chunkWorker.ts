// 上海城市包的分块生成 Worker 入口（只引入建筑风格和投影配置，不打包景点和词典）
import { startChunkWorker } from '../../engine/world/chunkWorkerHost.ts'
import { buildings } from './buildings.ts'
import config from './config.ts'

startChunkWorker(buildings, config.projection)
