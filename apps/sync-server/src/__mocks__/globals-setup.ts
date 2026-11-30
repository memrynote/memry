import { timingSafeEqual } from 'node:crypto'
import { MockWebSocketPair, WebSocketRequestResponsePair } from './cloudflare-workers'
;(globalThis as Record<string, unknown>).WebSocketPair = MockWebSocketPair
;(globalThis as Record<string, unknown>).WebSocketRequestResponsePair = WebSocketRequestResponsePair

const toBytes = (input: ArrayBuffer | ArrayBufferView): Uint8Array =>
  ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input)

if (!('timingSafeEqual' in crypto.subtle)) {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
    value: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView): boolean => {
      const viewA = toBytes(a)
      const viewB = toBytes(b)
      if (viewA.byteLength !== viewB.byteLength) return false
      return timingSafeEqual(viewA, viewB)
    }
  })
}

const OriginalResponse = globalThis.Response

class CFResponse extends OriginalResponse {
  override webSocket: WebSocket | null = null

  constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: WebSocket | null }) {
    const status = init?.status
    if (status === 101) {
      super(null, { ...init, status: 200 })
      Object.defineProperty(this, 'status', { value: 101 })
      this.webSocket = init?.webSocket ?? null
    } else {
      super(body, init)
    }
  }
}

;(globalThis as Record<string, unknown>).Response = CFResponse
