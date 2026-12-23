import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_SCALE, fitScale, frameOf } from './framing.js'

// A bar held at the left whose tip drops by `drop` meters
const bar = (width, height, drop) => {
  const nodes = [0, 0.5, 1].flatMap((t) => [[t * width, 0], [t * width, height]])
  return { nodes, displacements: nodes.map(([x]) => [0, -drop * (x / width) ** 2]), max_displacement: drop }
}
const cantilever = bar(2, 0.5, 1.337e-4)
const stiffDrawing = bar(1, 3, 1e-6)

test('the cantilever gets the same sane exaggeration before and after a stiff drawing', () => {
  const before = fitScale(cantilever)
  assert.equal(fitScale(stiffDrawing), MAX_SCALE)
  assert.equal(fitScale(cantilever), before)
  assert.ok(before >= 100 && before <= 1000, `×${before}`)
})

test('the frame holds the whole bent shape at any exaggeration', () => {
  for (const scale of [1, fitScale(cantilever), 9556, MAX_SCALE]) {
    const [x0, x1, y0, y1] = frameOf(cantilever, scale)
    cantilever.nodes.forEach(([x, y], i) => {
      const [ux, uy] = cantilever.displacements[i]
      for (const [px, py] of [[x, y], [x + ux * scale, y + uy * scale]]) {
        assert.ok(px >= x0 && px <= x1 && py >= y0 && py <= y1)
      }
    })
  }
})

test('a part that does not move is not exaggerated', () => {
  assert.equal(fitScale(bar(2, 0.5, 0)), 1)
  assert.equal(fitScale(null), 1)
})
