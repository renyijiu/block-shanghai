// GPU 加速摄影滤镜（离屏 WebGL 2 全屏三角形片元着色器）：与 filters.ts 的 CPU 算法完全对齐，
// 1600×1000 照片冲洗从 ~70–200ms 降到 ~1–2ms；浏览器不支持 WebGL 2 时自动回退 CPU applyFilter
import { hasFilterEffect, type FilterParams } from './filters.ts'

const VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uGrayscale;
uniform float uSepia;
uniform float uSaturate;
uniform float uContrast;
uniform float uBrightness;
uniform float uWarmth;
uniform vec3 uSplitShadow;
uniform vec3 uSplitHighlight;
uniform float uSplitAmount;
uniform float uFade;
uniform float uVignette;
uniform float uGrain;
uniform float uLevels;
uniform vec2 uSize;
uniform float uSeed;
in vec2 vUv;
out vec4 fragColor;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec4 tex = texture(uTex, vUv);
  vec3 c = tex.rgb;
  if (uGrayscale > 0.0) {
    c = mix(c, vec3(luma(c)), uGrayscale);
  }
  if (uSepia > 0.0) {
    vec3 s = vec3(
      dot(c, vec3(0.393, 0.769, 0.189)),
      dot(c, vec3(0.349, 0.686, 0.168)),
      dot(c, vec3(0.272, 0.534, 0.131))
    );
    c = mix(c, s, uSepia);
  }
  if (uSaturate != 1.0) {
    c = mix(vec3(luma(c)), c, uSaturate);
  }
  if (uContrast != 1.0) {
    c = (c - 0.5) * uContrast + 0.5;
  }
  if (uBrightness != 1.0) {
    c *= uBrightness;
  }
  if (uWarmth != 0.0) {
    c += vec3(uWarmth * 0.08, uWarmth * 0.02, -uWarmth * 0.08);
  }
  if (uSplitAmount > 0.0) {
    float l = clamp(luma(c), 0.0, 1.0);
    c += (uSplitShadow - 0.5) * ((1.0 - l) * uSplitAmount) + (uSplitHighlight - 0.5) * (l * uSplitAmount);
  }
  if (uFade > 0.0) {
    float f = uFade * 0.25;
    c = f + c * (1.0 - f);
  }
  if (uVignette > 0.0) {
    vec2 d = (vUv - 0.5) * uSize;
    float maxR2 = dot(uSize * 0.5, uSize * 0.5);
    float u = dot(d, d) / max(maxR2, 1.0);
    c *= 1.0 - uVignette * u * sqrt(u);
  }
  if (uGrain > 0.0) {
    float n = (hash12(floor(vUv * uSize) + uSeed) - 0.5) * uGrain * 0.18;
    c += n;
  }
  if (uLevels > 0.0) {
    c = floor(clamp(c, 0.0, 1.0) * uLevels + 0.5) / uLevels;
  }
  fragColor = vec4(clamp(c, 0.0, 1.0), tex.a);
}`

export class GpuFilter {
  private canvas: HTMLCanvasElement | null = null
  private gl: WebGL2RenderingContext | null = null
  private program: WebGLProgram | null = null
  private vao: WebGLVertexArrayObject | null = null
  private tex: WebGLTexture | null = null
  private locs: Record<string, WebGLUniformLocation | null> = {}
  private failed = false

  private init(): boolean {
    if (this.gl) return true
    if (this.failed || typeof document === 'undefined') return false
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false })
    if (!gl) {
      this.failed = true
      return false
    }
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)
      if (!sh) return null
      gl.shaderSource(sh, src)
      gl.compileShader(sh)
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh)
        return null
      }
      return sh
    }
    const vs = compile(gl.VERTEX_SHADER, VS)
    const fs = compile(gl.FRAGMENT_SHADER, FS)
    const prog = gl.createProgram()
    if (!vs || !fs || !prog) {
      if (vs) gl.deleteShader(vs)
      if (fs) gl.deleteShader(fs)
      if (prog) gl.deleteProgram(prog)
      this.failed = true
      return false
    }
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog)
      this.failed = true
      return false
    }
    const vao = gl.createVertexArray()
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    const names = ['uTex', 'uGrayscale', 'uSepia', 'uSaturate', 'uContrast', 'uBrightness', 'uWarmth', 'uSplitShadow', 'uSplitHighlight', 'uSplitAmount', 'uFade', 'uVignette', 'uGrain', 'uLevels', 'uSize', 'uSeed']
    for (const n of names) this.locs[n] = gl.getUniformLocation(prog, n)
    this.canvas = canvas
    this.gl = gl
    this.program = prog
    this.vao = vao
    this.tex = tex
    return true
  }

  /** 在 GPU 上把 src 按 p 处理并回绘到 src；不支持 WebGL 2 时返回 false 由调用方回退 CPU */
  apply(src: HTMLCanvasElement, p: FilterParams, seed: number): boolean {
    if (!hasFilterEffect(p)) return true
    if (!this.init()) return false
    const gl = this.gl!
    const canvas = this.canvas!
    const w = src.width
    const h = src.height
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.program)
    gl.bindVertexArray(this.vao)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
    const L = this.locs
    gl.uniform1i(L.uTex!, 0)
    gl.uniform1f(L.uGrayscale!, p.grayscale ?? 0)
    gl.uniform1f(L.uSepia!, p.sepia ?? 0)
    gl.uniform1f(L.uSaturate!, p.saturate ?? 1)
    gl.uniform1f(L.uContrast!, p.contrast ?? 1)
    gl.uniform1f(L.uBrightness!, p.brightness ?? 1)
    gl.uniform1f(L.uWarmth!, p.warmth ?? 0)
    const sh = p.split?.shadow ?? 0
    const hi = p.split?.highlight ?? 0
    gl.uniform3f(L.uSplitShadow!, ((sh >> 16) & 255) / 255, ((sh >> 8) & 255) / 255, (sh & 255) / 255)
    gl.uniform3f(L.uSplitHighlight!, ((hi >> 16) & 255) / 255, ((hi >> 8) & 255) / 255, (hi & 255) / 255)
    gl.uniform1f(L.uSplitAmount!, p.split?.amount ?? 0)
    gl.uniform1f(L.uFade!, p.fade ?? 0)
    gl.uniform1f(L.uVignette!, p.vignette ?? 0)
    gl.uniform1f(L.uGrain!, p.grain ?? 0)
    gl.uniform1f(L.uLevels!, p.posterize && p.posterize > 1 ? p.posterize - 1 : 0)
    gl.uniform2f(L.uSize!, w, h)
    gl.uniform1f(L.uSeed!, seed % 1024)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    const ctx = src.getContext('2d')!
    ctx.drawImage(canvas, 0, 0)
    return true
  }

  dispose() {
    if (!this.gl) return
    if (this.tex) this.gl.deleteTexture(this.tex)
    if (this.vao) this.gl.deleteVertexArray(this.vao)
    if (this.program) this.gl.deleteProgram(this.program)
    this.gl = null
    this.canvas = null
    this.program = null
    this.vao = null
    this.tex = null
  }
}
