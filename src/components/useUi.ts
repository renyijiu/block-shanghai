// 组件共用的轻量组合式工具：键盘监听、自动隐藏提示、全屏画布 DPR 同步
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

/** 绑定全局 keydown，组件卸载时自动解绑 */
export function useKeydown(handler: (e: KeyboardEvent) => void) {
  onMounted(() => addEventListener('keydown', handler))
  onBeforeUnmount(() => removeEventListener('keydown', handler))
}

/** 按 Esc（或额外按键）触发关闭回调 */
export function useEscape(onClose: () => void, extraCodes?: readonly string[]) {
  useKeydown((e) => {
    if (e.code === 'Escape' || extraCodes?.includes(e.code)) onClose()
  })
}

/** 监听值变化后展示 ms 毫秒，再自动隐藏 */
export function useAutoHide<T>(source: () => T, ms: number, immediate = false) {
  const visible = ref(false)
  let timer = 0
  watch(
    source,
    (v) => {
      if (!v) return
      visible.value = true
      clearTimeout(timer)
      timer = window.setTimeout(() => (visible.value = false), ms)
    },
    { immediate }
  )
  onBeforeUnmount(() => clearTimeout(timer))
  return visible
}

/** 同步全屏 Canvas 的物理像素尺寸，返回 dpr */
export function syncCanvasDpr(c: HTMLCanvasElement): number {
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = innerWidth * dpr
  const h = innerHeight * dpr
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
  }
  return dpr
}
