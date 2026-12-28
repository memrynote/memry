import { Mesh, Program, Renderer, Texture, Triangle, type OGLRenderingContext } from 'ogl'

export interface StageSize {
  readonly width: number
  readonly height: number
}

export interface StageScene {
  /** Draw one frame. Return true while something still moves; the loop sleeps otherwise. */
  frame: (seconds: number, delta: number) => boolean
  resize: (size: StageSize) => void
  dispose: () => void
}

export interface Stage {
  readonly gl: WebGL2RenderingContext & OGLRenderingContext
  readonly renderer: Renderer
  readonly wake: () => void
}

/** Pixel budget for one full-bleed fragment pass; past this the canvas renders below native. */
const MAX_PIXELS = 3_200_000

function isWebGL2(gl: OGLRenderingContext): gl is WebGL2RenderingContext & OGLRenderingContext {
  return 'texStorage2D' in gl
}

export function mountStage(host: HTMLElement, build: (stage: Stage) => StageScene): () => void {
  // A canvas per mount: a context given back on unmount cannot be taken again.
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%'
  host.append(canvas)
  const renderer = new Renderer({
    canvas,
    alpha: true,
    premultipliedAlpha: true,
    depth: false,
    powerPreference: 'high-performance',
    webgl: 2
  })
  const { gl } = renderer
  if (!isWebGL2(gl)) {
    canvas.remove()
    throw new Error('WebGL2 is required')
  }

  let raf = 0
  let last = 0
  let seen = true
  const started = performance.now()

  const tick = (now: number) => {
    raf = 0
    if (!seen || document.hidden) return
    const delta = last === 0 ? 1 / 60 : Math.min((now - last) / 1000, 1 / 20)
    last = now
    if (scene.frame((now - started) / 1000, delta)) raf = requestAnimationFrame(tick)
    else last = 0
  }
  const wake = () => {
    if (raf === 0) raf = requestAnimationFrame(tick)
  }

  const scene = build({ gl, renderer, wake })

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = host
    if (width === 0 || height === 0) return
    renderer.dpr = Math.min(window.devicePixelRatio, 2, Math.sqrt(MAX_PIXELS / (width * height)))
    renderer.setSize(width, height)
    scene.resize({ width, height })
    wake()
  }

  const sizeObserver = new ResizeObserver(resize)
  sizeObserver.observe(host)
  const viewObserver = new IntersectionObserver((entries) => {
    seen = entries.some((entry) => entry.isIntersecting)
    if (seen) wake()
  })
  viewObserver.observe(host)
  document.addEventListener('visibilitychange', wake)

  return () => {
    cancelAnimationFrame(raf)
    sizeObserver.disconnect()
    viewObserver.disconnect()
    document.removeEventListener('visibilitychange', wake)
    scene.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.remove()
  }
}

export interface TextureLook {
  /** Single-channel light passes take a quarter of the memory. */
  readonly gray?: boolean
  readonly mipmaps?: boolean
}

/** Upload an image with its first row at v = 0. Rejects when the file cannot be decoded. */
export async function loadTexture(
  { gl, wake }: Stage,
  src: string,
  { gray = false, mipmaps = false }: TextureLook = {}
): Promise<Texture> {
  const image = new Image()
  image.src = src
  await image.decode()
  const texture = new Texture(gl, {
    image,
    flipY: false,
    format: gray ? gl.RED : gl.RGBA,
    internalFormat: gray ? gl.R8 : gl.RGBA8,
    unpackAlignment: gray ? 1 : 4,
    generateMipmaps: mipmaps,
    minFilter: mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
    anisotropy: mipmaps ? 8 : 0
  })
  wake()
  return texture
}

export interface UniformValue<T> {
  value: T
}

/** One triangle that covers the canvas. `vUv` runs 0..1 from the top left. */
export function fullscreenPass(
  { gl }: Stage,
  fragment: string,
  uniforms: Record<string, UniformValue<unknown>>
): Mesh {
  return new Mesh(gl, {
    geometry: new Triangle(gl),
    program: new Program(gl, {
      vertex: `#version 300 es
        in vec2 uv;
        in vec2 position;
        out vec2 vUv;
        void main() {
          vUv = vec2(uv.x, 1.0 - uv.y);
          gl_Position = vec4(position, 0.0, 1.0);
        }`,
      fragment: `#version 300 es
        precision highp float;
        precision highp sampler2D;
        in vec2 vUv;
        out vec4 outColor;
        vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
        float toLinear(float c) { return pow(c, 2.2); }
        vec3 toDisplay(vec3 c) { return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)); }
        float hash(vec2 p) {
          vec3 q = fract(vec3(p.xyx) * 0.1031);
          q += dot(q, q.yzx + 33.33);
          return fract((q.x + q.y) * q.z);
        }
        // Breaks up 8-bit steps in long soft gradients.
        vec3 dither(vec3 c) {
          return c + (hash(gl_FragCoord.xy) + hash(gl_FragCoord.xy + 17.3) - 1.0) / 255.0;
        }
        ${fragment}`,
      uniforms,
      depthTest: false,
      depthWrite: false
    })
  })
}

/** Frame-rate independent easing toward a target. */
export function approach(from: number, to: number, rate: number, delta: number): number {
  return Math.abs(to - from) < 1e-4 ? to : to + (from - to) * Math.exp(-rate * delta)
}
