// Small pictures of every output of the stage's Hydras, for the debug window (WebGPU only).
//
// The outputs live on the stage's GPU device, and the debug window is another window. So the
// pictures are drawn here, in the stage's page, into one offscreen canvas on the same device (a
// grid: a row a Hydra, a column an output), and handed over as a bitmap the window's own 2D
// canvases draw their cell from. Nothing is read back to the CPU by us, and the outputs are only
// sampled: a frame is shown as the stage's canvas would show it, rgb x alpha over black.

const SHADER = `
struct V { @builtin(position) position : vec4f, @location(0) uv : vec2f };
@group(0) @binding(0) var samp : sampler;
@group(0) @binding(1) var tex : texture_2d<f32>;
@vertex fn vs (@builtin(vertex_index) i : u32) -> V {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o : V;
  o.position = vec4f(p[i], 0.0, 1.0);
  o.uv = p[i] * 0.5 + 0.5;   // as hyv's own blit to the canvas (FBOToCanvas.js)
  return o;
}
@fragment fn fs (v : V) -> @location(0) vec4f {
  let c = textureSample(tex, samp, v.uv);
  return vec4f(c.rgb * clamp(c.a, 0.0, 1.0), 1.0);
}`

/**
 * createPictures(device, { cellW, cellH, cols, rows }) -> { draw(cells), cellW, cellH, dispose() }
 * draw(cells): cells is [{ col, row, view }], view a GPUTextureView (an output's getTexture()).
 * Returns an ImageBitmap of the whole grid (the caller closes it), or null when it could not be made.
 */
export function createPictures (device, { cellW = 192, cellH = 108, cols = 4, rows = 3 } = {}) {
  const canvas = new OffscreenCanvas(cols * cellW, rows * cellH)
  const ctx = canvas.getContext('webgpu')
  const format = navigator.gpu.getPreferredCanvasFormat()
  ctx.configure({ device, format, alphaMode: 'opaque' })
  const module = device.createShaderModule({ label: 'debug pictures', code: SHADER })
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
    ],
  })
  const pipeline = device.createRenderPipeline({
    label: 'debug pictures',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  })
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
  let dead = false

  return {
    cellW, cellH, cols, rows,
    draw (cells) {
      if (dead) return null
      try {
        const enc = device.createCommandEncoder()
        const pass = enc.beginRenderPass({
          colorAttachments: [{ view: ctx.getCurrentTexture().createView(), clearValue: { r: 0.12, g: 0.12, b: 0.12, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
        })
        pass.setPipeline(pipeline)
        for (const c of cells) {
          if (!c || !c.view || c.col >= cols || c.row >= rows) continue
          pass.setViewport(c.col * cellW, c.row * cellH, cellW, cellH, 0, 1)
          pass.setBindGroup(0, device.createBindGroup({ layout, entries: [{ binding: 0, resource: sampler }, { binding: 1, resource: c.view }] }))
          pass.draw(3)
        }
        pass.end()
        device.queue.submit([enc.finish()])
        return canvas.transferToImageBitmap()
      } catch (err) {
        if (!this.said) { this.said = true; console.warn('debug: no pictures:', err) }
        return null
      }
    },
    dispose () { dead = true; try { ctx.unconfigure() } catch { /* gone already */ } },
  }
}
