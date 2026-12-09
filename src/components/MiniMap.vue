<template>
  <button class="minimap" :title="t('打开地图（M）')" @click="emit('open')">
    <canvas ref="canvas"></canvas>
    <div class="arrow" :style="{ transform: `translate(-50%, -50%) rotate(${-facing}rad)` }"></div>
    <div class="north">{{ t('北') }}</div>
  </button>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { Game } from '../engine/Game.ts'
import { drawMap } from '../engine/map/drawMap.ts'
import { t } from '../i18n/index.ts'
import { drawWalks } from '../engine/map/drawWalks.ts'

const props = defineProps<{ game: Game; size: number }>()
const emit = defineEmits<{ open: [] }>()
const canvas = ref<HTMLCanvasElement | null>(null)
const facing = ref(0)
// 小地图比例：1 CSS 像素 ≈ 1.6 格，半径约 120 格（核心区约 600 米）
const SCALE = 0.62
let raf = 0
let last = 0
let lastX = Infinity
let lastZ = Infinity
let lastSize = 0
let lastWalkKey = ''

function frame(now: number) {
  raf = requestAnimationFrame(frame)
  // 10 Hz 检查：箭头照常旋转，位置和路线没变时不重绘地图
  if (now - last < 100) return
  last = now
  const c = canvas.value
  const g = props.game
  const world = g.world
  if (!c || !world) return
  const p = g.player.pos
  facing.value = g.player.facing
  const walkId = g.life.activeWalk ?? ''
  const walkKey = walkId ? `${walkId}:${g.life.walks[walkId]?.next ?? -1}` : ''
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const sizePx = props.size * dpr
  if (sizePx === lastSize && walkKey === lastWalkKey && Math.abs(p.x - lastX) < 0.4 && Math.abs(p.z - lastZ) < 0.4) return
  lastX = p.x
  lastZ = p.z
  lastSize = sizePx
  lastWalkKey = walkKey
  if (c.width !== sizePx) {
    c.width = c.height = sizePx
  }
  const view = { x: p.x, z: p.z, scale: SCALE, width: props.size, height: props.size, dpr }
  const ctx = c.getContext('2d')!
  drawMap(ctx, world, view)
  // 正在走的 Citywalk：路线和下一站
  if (g.walks && walkId) drawWalks(ctx, view, { routes: g.walks.routes, progress: g.life.walks, only: walkId })
}

onMounted(() => (raf = requestAnimationFrame(frame)))
onBeforeUnmount(() => cancelAnimationFrame(raf))
</script>

<style scoped>
.minimap {
  position: fixed;
  top: max(12px, env(safe-area-inset-top));
  right: max(12px, env(safe-area-inset-right));
  width: v-bind('props.size + "px"');
  height: v-bind('props.size + "px"');
  padding: 0;
  border-radius: 50%;
  overflow: hidden;
  border: 3px solid rgba(255, 255, 255, 0.85);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
  background: #efe9dc;
  cursor: pointer;
}

canvas {
  width: 100%;
  height: 100%;
  display: block;
}

.arrow {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 0;
  height: 0;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-bottom: 16px solid #c8282a;
  filter: drop-shadow(0 0 1px #fff);
}

.north {
  position: absolute;
  top: 3px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 11px;
  font-weight: 700;
  color: #c8282a;
  text-shadow: 0 0 2px #fff;
}
</style>
