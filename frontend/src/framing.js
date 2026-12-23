// How far to exaggerate movement, and how much room the bent part needs.
export const MAX_SCALE = 50000

const range = (values) => values.reduce(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)], [Infinity, -Infinity])

// Bends the part by a tenth of its height. Depends only on the part's own
// answer, so the same setup always looks the same.
export function fitScale(mesh) {
  if (!(mesh?.max_displacement > 0)) return 1
  const [lo, hi] = range(mesh.nodes.map((n) => n[1]))
  return Math.max(1, Math.min(Math.round(((hi - lo) * 0.1) / mesh.max_displacement), MAX_SCALE))
}

// The box around both the resting and the bent shape: [x0, x1, y0, y1]
export function frameOf(mesh, scale) {
  return [0, 1].flatMap((k) => range(mesh.nodes.flatMap((n, i) => [n[k], n[k] + mesh.displacements[i][k] * scale])))
}
