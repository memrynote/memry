import {
  SoaPhysicsKernel,
  type PhysicsSettleRequest,
  type PhysicsSettleResponse
} from './graph-physics-kernel'

globalThis.addEventListener('message', (event: MessageEvent<PhysicsSettleRequest>) => {
  const request = event.data
  const kernel = SoaPhysicsKernel.fromSettleRequest(request)
  const ticks = kernel.settle(request.tickLimit)

  const response: PhysicsSettleResponse = {
    requestId: request.requestId,
    x: kernel.x,
    y: kernel.y,
    vx: kernel.vx,
    vy: kernel.vy,
    alpha: kernel.alpha,
    ticks
  }

  globalThis.postMessage(response, {
    transfer: [response.x.buffer, response.y.buffer, response.vx.buffer, response.vy.buffer]
  })
})
