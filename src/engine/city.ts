// 城市包契约（类型）。由引擎定义，城市包按它实现；引擎不 import 任何具体城市。
// 字段说明见 docs/02-architecture.md「城市包契约」，后续阶段的字段（buildingProfiles 等）到时再加。
import type { Builder } from './build/Builder.ts'
import type { Rng } from './build/random.ts'
import type { LatLon, ProjectionConfig } from './geo/projection.ts'
import type { PhotoFilter } from './photo/filters.ts'
import type { Season, WeatherKind } from './sky/weather.ts'
import type { Lot } from './world/lots.ts'
import type { WorldDataUrls } from './world/WorldData.ts'

export interface DistrictConfig {
  name: string
  /** 地图底色（占位） */
  color: string
  /** 区域任务主题 */
  theme: string
}

export interface CityConfig {
  id: string
  name: string
  nameEn: string
  projection: ProjectionConfig
  /** 三套尺度，见 docs/03-coordinates-and-data.md */
  scale: {
    mapMetersPerUnit: number
    buildingMetersPerUnit: number
    actorMetersPerUnit: number
  }
  osm: {
    bbox: [south: number, west: number, north: number, east: number]
  }
  districts: Record<string, DistrictConfig>
  /** 摄影滤镜，第一个是原片（P3） */
  photoFilters: PhotoFilter[]
}

export interface SpawnPoint extends LatLon {
  id: string
  name: string
}

/** 地块或行道树所在位置的信息，城市包据此决定盖什么、种什么 */
export interface Place extends LatLon {
  /** 所在区 id；市界外为 null */
  district: string | null
  /** 离城市原点的真实距离（km） */
  distKm: number
}

/** 在地块上盖一组建筑；坐标是游戏格，高度按建筑尺度（docs/03 第 3 节）。season 给院子里的树换季 */
export type BuildingStyle = (b: Builder, lot: Lot, rng: Rng, season: Season) => void
/** 在 (x, z) 种一棵树（人物尺度）；按季节换颜色、冬天落叶。随机数的消耗不能随季节变，换季不改布局 */
export type TreeStyle = (b: Builder, x: number, z: number, rng: Rng, season: Season) => void

/** 程序化建筑和行道树（docs/05 第 3 节） */
export interface CityBuildings {
  /** 某处地块的建筑风格权重（风格 id → 权重）；null 表示不盖（如市界外） */
  mixAt(place: Place): Record<string, number> | null
  styles: Record<string, BuildingStyle>
  /** 某处行道树的树种权重；null 表示不种 */
  treeMixAt(place: Place): Record<string, number> | null
  trees: Record<string, TreeStyle>
  /** 行道树间距（格） */
  treeSpacing: number
}

/** 景点部件的选项 */
export interface PartOptions {
  /** 景观灯：白天普通颜色，18:30–22:00 发光 */
  light?: boolean
  glass?: boolean
  windows?: number
  top?: number
  collide?: boolean | 'camera'
  /** 加上底面：悬在空中、从下面看得见的构件（倒金字塔、挑檐） */
  bottom?: boolean
}

/**
 * 景点建模上下文（docs/02 第 4 节“景点定义”）。坐标是景点的局部坐标（格）：x 沿景点朝向 rot，z 是它的横向，
 * y 向上（建筑尺度）。引擎负责换算到世界坐标、合并网格、登记碰撞和交互
 */
export interface LandmarkContext {
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number, o?: PartOptions): void
  /** 以 (cx, cz) 为中心、宽 w 深 d 的板块，可以额外绕中心转 twist 弧度（扭转塔身） */
  slab(cx: number, cz: number, w: number, d: number, y0: number, y1: number, color: number, twist?: number, o?: PartOptions): void
  /** 方块拼的球 */
  ball(cx: number, cy: number, cz: number, r: number, color: number, o?: PartOptions): void
  /** 八角柱（两个错开 45° 的方柱） */
  column(cx: number, cz: number, r: number, y0: number, y1: number, color: number, o?: PartOptions): void
  /** 沿任意 3D 线段的方梁（斜拉索、拱肋、斜撑）：截面宽 w、高 h；只做样子，不挡人 */
  beam(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, w: number, h: number, color: number, o?: PartOptions): void
  /** 可站立的平台（不渲染，只登记碰撞）：顶面在 y；水面上也能走 */
  platform(x0: number, z0: number, x1: number, z1: number, y: number): void
  /** 观光电梯：在 (x, z) 按 E 上到 (tx, ty, tz)，在顶上按 E 回来；deck 是观光层的名字（“263 米观光层”） */
  elevator(x: number, z: number, tx: number, ty: number, tz: number, deck: string): void
  /** 经纬度 → 本景点的局部坐标（用 OSM 坐标摆放附属建筑） */
  local(lat: number, lon: number): [number, number]
  /**
   * 会动的部件（游乐设施）：build 里照常用局部坐标建模，建出来的部件按 motion 动。
   * 不登记碰撞、没有交互点，只在近景出现；营业时间外停在初始姿态
   */
  moving(motion: Motion, build: (c: LandmarkContext) => void, ride?: RideDef): void
}

/**
 * 能坐的游乐设施（挂在会动的部件上）：在 gate（局部 x, z）按 E 付 fare 元坐上去，人跟着部件动 seconds 秒（现实时间）后回到 gate。
 * seat 是部件建模时座位所在的点（局部坐标）；同一个 id 挂在几个部件上（摩天轮的吊舱）时，挑当时最低的那个坐。
 * face 是人朝的方向（局部 [dx, dz]），不写就朝运动方向（过山车、旋转木马）
 */
export interface RideDef {
  id: string
  name: string
  gate: [x: number, z: number]
  seat: Vec3
  seconds: number
  fare: number
  face?: [dx: number, dz: number]
  /** 坐的时候用第一人称（第三人称的镜头会钻进顶棚、吊舱）；下来后恢复原来的视角 */
  firstPerson?: boolean
}

/** 局部坐标的一点 [x, y, z] */
export type Vec3 = [x: number, y: number, z: number]

/**
 * 会动的部件怎么动（局部坐标，时间是现实秒）：
 * - spin：绕 at、沿 axis 一直转（旋转木马、摩天轮的轮子）
 * - swing：绕 at、沿 axis 来回摆，最大 amp 弧度（秋千船）
 * - orbit：整个部件不转，沿以 at 为圆心、axis 为轴的圆平移（摩天轮的吊舱一直朝上）；anchor 是建模时部件所在的点
 * - path：沿闭合折线 points 跑，车头对着前进方向（过山车）；部件在 anchor 处、车头朝局部 +x 建模，offset 是在折线上错开的距离
 * - drop：慢慢升高 height 再一下子落回来（跳楼机），一个来回 period 秒
 */
export type Motion =
  | { kind: 'spin'; at: Vec3; axis: 'x' | 'y' | 'z'; rpm: number }
  | { kind: 'swing'; at: Vec3; axis: 'x' | 'y' | 'z'; amp: number; period: number }
  | { kind: 'orbit'; at: Vec3; axis: 'x' | 'y' | 'z'; rpm: number; anchor: Vec3 }
  | { kind: 'path'; points: Vec3[]; speed: number; offset?: number; anchor: Vec3 }
  | { kind: 'drop'; height: number; period: number }

export interface LandmarkSub {
  id: string
  name: string
  /** 拍照识别的瞄准点（局部坐标） */
  x: number
  y: number
  z: number
}

export interface LandmarkDef {
  id: string
  name: string
  district: string
  /** S 高度还原 / A 主要建筑 / B 区域氛围 */
  grade: 'S' | 'A' | 'B'
  /** WGS-84，来自 OSM */
  lat: number
  lon: number
  /** 朝向：局部 x 轴的方向（弧度，atan2(dz, dx)） */
  rot: number
  /** 占地范围（局部坐标）：发现检测、远近细节按它算 */
  rect: [x0: number, z0: number, x1: number, z1: number]
  /**
   * 程序化建筑和行道树要避让的范围（局部坐标，可以多块），默认就是 rect。
   * 斜着摆的长条景点（外滩、南京路）分成几段，免得外接矩形占掉旁边一大片
   */
  footprint?: [x0: number, z0: number, x1: number, z1: number][]
  /** 这些范围（局部坐标）里不立高架道路的桥墩：斜拉桥、拱桥的主跨由景点自己的桥塔、拱肋撑着；龙柱一根柱子撑起整座立交 */
  pierFree?: [x0: number, z0: number, x1: number, z1: number][]
  /** 拍照识别：瞄准高度、最远距离（格） */
  focusY: number
  photoR: number
  /** 加载半径（格），默认 900；超高层要远处也能看到 */
  loadR?: number
  /** 可以单独识别的子景点（如外滩的海关大楼、和平饭店） */
  subs?: LandmarkSub[]
  build(ctx: LandmarkContext): void
  desc: string
  tip?: string
}

/** 城市包：配置 + 烘焙数据的地址 + 出生点 + 程序化建筑（docs/02 第 4 节） */
export interface CityPackage {
  config: CityConfig
  /** 烘焙数据的地址：地图图层 + 地铁 */
  data: WorldDataUrls & { metro: string }
  /** 第一个是默认出生点 */
  spawns: SpawnPoint[]
  buildings: CityBuildings
  landmarks: LandmarkDef[]
  /** 渡轮和游船（P3） */
  boats: BoatLineDef[]
  /** 观光巴士（P6） */
  buses: BusLineDef[]
  /** 烟火秀（P6 之后）：每天固定时间在某处放 */
  fireworks?: FireworksDef[]
  /** 成片的园林（P6 之后）：整片铺草坪、种树，比如度假区 */
  landscapes?: LandscapeDef[]
  /** 英文（P6）：中文原文 → 英文。英文模式下开局时把城市包里查得到的文字整体换掉，没有就显示中文 */
  en?: Record<string, string>
  /** 路人：类型、穿着、对白（P5） */
  people: NpcContent
  /** 美食、纪念品、商店、文化图鉴（P5） */
  content: LifeContent
  /** 可选分块生成 Web Worker 工厂（提供时在后台线程并行生成分块） */
  createChunkWorker?: () => Worker
}

/** 景点局部坐标里的一个位置：x、z 是局部坐标；y 是地面高度（摆在平台上时）；face 是转角（弧度，和景点 rot 同向），0 时店面朝局部 +z */
export interface Anchor {
  landmark: string
  x: number
  z: number
  y?: number
  face?: number
}

/** 不挂在景点上的位置（Citywalk 沿途的小店）：经纬度；face 同上，按世界坐标（0 时店面朝南 +z） */
export interface GeoAnchor {
  lat: number
  lon: number
  face?: number
}

export interface FoodDef {
  id: string
  name: string
  /** 价格（元） */
  price: number
  desc: string
  /** 只在这些月份卖（季节限定，按真实日期）；不写就是全年 */
  months?: number[]
  /** 只在这些游戏时刻卖（[开始, 结束) 小时），如早点 */
  hours?: [number, number]
}

export interface SouvenirDef {
  id: string
  name: string
  desc: string
  /** 可以在店里买：价格（元） */
  price?: number
  /** 自动获得：metro 第一次坐地铁、maglev 坐磁浮、cruise 坐完浦江游览、deck:<景点 id> 登上观光层 */
  auto?: string
}

export interface ShopDef {
  id: string
  name: string
  kind: 'food' | 'gift' | 'coffee'
  at: Anchor | GeoAnchor
  /** 在哪一带（咖啡地图上显示）；挂在景点上的不写，用景点名 */
  area?: string
  /** 卖的东西：美食或纪念品 id */
  items: string[]
}

/** 文化图鉴怎么解锁：看展板、和某类路人聊天（wu 是任一说上海话的人）、用某个滤镜拍照、拍到某个景点、买到某件东西、走完一条 Citywalk */
export type CultureUnlock = { plaque: Anchor } | { talk: string } | { filter: string } | { photo: string } | { item: string } | { citywalk: true }

export interface CultureDef {
  id: string
  name: string
  /** 一段 100 字左右的介绍 */
  text: string
  unlock: CultureUnlock
}

/** Citywalk 沿途的打卡点 */
export interface CitywalkStop {
  name: string
  lat: number
  lon: number
  /** 走到这里弹出的一段介绍 */
  text: string
}

/** Citywalk 路线（docs/05 第 11 节）：按顺序走过各个打卡点，走完得徽章 */
export interface CitywalkDef {
  id: string
  name: string
  /** 在哪个区一带：“徐汇 · 梧桐区” */
  area: string
  desc: string
  /** 走完得到的徽章名 */
  badge: string
  /** 沿街的路线（经纬度折线），地上铺一条步道，程序化建筑让开 */
  path: [lat: number, lon: number][]
  /** 打卡点，第一个是起点 */
  stops: CitywalkStop[]
}

/**
 * 任务目标（数据，不写函数）：拍到 / 发现这些景点，计数器达到 n（计数器见 life/progress.ts：talk、photo、groupPhoto、eat、
 * eat:<美食>、eat@<店>、plaque、shot:<景点>、shot:<景点>:night、shot@<站在哪个景点>:<景点>），收集数量，走完某条 Citywalk，
 * 解锁某条文化图鉴，得到某件纪念品，坐地铁次数
 */
export type QuestGoal =
  | { shot: string[] }
  | { found: string[] }
  | { stat: string | string[]; n?: number }
  | { count: 'foods' | 'culture' | 'coffee' | 'walks'; n: number }
  | { walk: string }
  | { culture: string }
  | { item: string }
  | { metro: number }

export interface QuestStep {
  text: string
  goal: QuestGoal
}

/** 任务（docs/05 第 11 节）：新手任务按顺序做；区域、主题任务各步不分先后；每日任务每天从里面挑 3 个 */
export interface QuestDef {
  id: string
  kind: 'novice' | 'area' | 'theme' | 'daily'
  name: string
  /** 区域任务所在的区一带：“黄浦 · 外滩” */
  area?: string
  /** 完成奖励（元） */
  reward: number
  /** 完成得到的徽章 */
  badge?: string
  steps: QuestStep[]
}

export interface LifeContent {
  foods: FoodDef[]
  souvenirs: SouvenirDef[]
  shops: ShopDef[]
  culture: CultureDef[]
  walks: CitywalkDef[]
  quests: QuestDef[]
}

/** 一句对白；方言句子带普通话意思 */
export interface NpcLine {
  text: string
  gloss?: string
}

export interface NpcType {
  id: string
  name: string
  /** 说上海话、普通话还是英文 */
  speech: 'wu' | 'mandarin' | 'english'
  shirts: number[]
  pants: number[]
  hair: number[]
  /** 老年人：走得慢 */
  old?: boolean
  /** 行为：走路（默认）、骑电动车、遛狗、跳广场舞、站着（相亲角） */
  kind?: 'walk' | 'ride' | 'dog' | 'dance' | 'stand'
  lines: NpcLine[]
}

export interface NpcContent {
  types: NpcType[]
  /** 下雨、梅雨、台风、下雪时本地人会说的 */
  weatherLines: Partial<Record<WeatherKind, NpcLine[]>>
  /** 晚上在外滩、陆家嘴附近会说的 */
  nightLines: NpcLine[]
  /** 相亲角的位置（周末出现） */
  matchmaking: LatLon
}

/** 一条船线：渡轮在两个码头之间来回，游船从码头出发开到折返点再开回来 */
/** 观光巴士（docs/05 第 4 节）：沿地面道路开，到头掉头往回开；路线是游戏里设计的，不是真实线路 */
/** 一片园林：polygon 是边界（[纬度, 经度]），lawn 是草坪颜色；树按 treeSpacing 格的网格撒，每格 treeDensity 的概率种一丛 */
export interface LandscapeDef {
  name: string
  polygon: [number, number][]
  lawn: number
  treeSpacing: number
  treeDensity: number
}

/** 一场烟火秀：在 (lat, lon) 一带，每天 start（“20:30”）开始放 minutes 分钟（游戏时间），发射点分散在 spread 格内 */
export interface FireworksDef {
  name: string
  lat: number
  lon: number
  start: string
  minutes: number
  spread: number
}

export interface BusLineDef {
  id: string
  name: string
  /** 票价（元，一站到底一个价） */
  fare: number
  /** 路线（WGS-84 [lat, lon]，沿游戏里的地面道路） */
  path: [lat: number, lon: number][]
  /** 站：按路线顺序，第一站和最后一站是两头的终点 */
  stops: { name: string; at: [lat: number, lon: number] }[]
  /** 车速（格 / 游戏秒） */
  speed: number
  /** 首班、末班（两头同时发车） */
  first: string
  last: string
  headwayMin: number
  /** 每站停多久（游戏秒） */
  dwellSec: number
}

export interface BoatLineDef {
  id: string
  name: string
  /** 渡轮来回两个码头；游船、手摇船从码头出发开到折返点再回来（手摇船在小河里，不偏到右侧、码头只是岸边的石阶） */
  kind: 'ferry' | 'cruise' | 'rowboat'
  /** 游船、手摇船的说明（船票面板上显示）：“黄浦江往返（外滩 · 陆家嘴 · 北外滩）” */
  route?: string
  /** 票价（元） */
  fare: number
  /** 航线（WGS-84 [lat, lon]）：渡轮从码头 0 到码头 1，首尾是码头外的江面；游船从出发码头到折返点 */
  path: [lat: number, lon: number][]
  /** 码头名：渡轮两个，游船一个 */
  piers: string[]
  /** 航速（格 / 游戏秒） */
  speed: number
  /** 首班、末班（游戏时刻“06:00”） */
  first: string
  last: string
  /** 渡轮两头靠岸停留、游船发船前上客的时间（游戏分钟） */
  dwellMin: number
  /** 游船发船间隔（游戏分钟） */
  headwayMin?: number
}
