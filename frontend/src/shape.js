// A drawn part is a closed outline of canvas points (pixels, y down).
// Conditions say how each edge or corner is held or loaded, keyed
// 'edge:0' (from point 0 to point 1) or 'corner:0':
// Holes are { x, y, r } and can be held or loaded too, as 'hole:0'.
//   { 'edge:3': 'fixed', 'corner:1': 'sliding', 'edge:1': 'load' }

export const LOAD_DIRECTIONS = { down: [0, -1], up: [0, 1], left: [-1, 0], right: [1, 0] }

export const parseKey = (key) => {
  const [kind, index] = key.split(':')
  return { kind, index: Number(index) }
}

export const edgeEnds = (points, i) => [points[i], points[(i + 1) % points.length]]

// Unit vector pointing out of the part, in canvas coordinates
export function outwardNormal(points, { kind, index }) {
  const n = points.length
  if (kind === 'hole') return [0, 1]
  if (kind === 'corner') {
    const a = outwardNormal(points, { kind: 'edge', index: (index + n - 1) % n })
    const b = outwardNormal(points, { kind: 'edge', index })
    const len = Math.hypot(a[0] + b[0], a[1] + b[1])
    return len < 1e-6 ? a : [(a[0] + b[0]) / len, (a[1] + b[1]) / len]
  }
  const area = points.reduce((s, [x, y], i) => {
    const [x2, y2] = points[(i + 1) % n]
    return s + x * y2 - x2 * y
  }, 0)
  const [[x1, y1], [x2, y2]] = edgeEnds(points, index)
  const len = Math.hypot(x2 - x1, y2 - y1) || 1
  const side = area > 0 ? 1 : -1
  return [(side * (y2 - y1)) / len, (-side * (x2 - x1)) / len]
}

// Starting point most people want: held on the left, loaded on the right
export function defaultConditions(points) {
  const midX = points.map((_, i) => edgeEnds(points, i).reduce((s, p) => s + p[0], 0) / 2)
  return {
    [`edge:${midX.indexOf(Math.min(...midX))}`]: 'fixed',
    [`edge:${midX.indexOf(Math.max(...midX))}`]: 'load',
  }
}

export const countConditions = (conditions, type) => Object.values(conditions).filter((t) => t === type).length

// A flat part can shift two ways and spin. It is held only if the supports
// block all three, so look for three independent restraints.
export function isHeld(points, holes, conditions) {
  const rows = []
  const block = ([x, y], [nx, ny]) => rows.push([nx, ny, (x * ny - y * nx) / 100])
  for (const [key, type] of Object.entries(conditions)) {
    if (type === 'load') continue
    const place = parseKey(key)
    if (place.kind === 'hole') {
      // A pin stops shifting but not turning; a fixed rim stops both
      const { x, y, r } = holes[place.index]
      block([x, y], [1, 0])
      block([x, y], [0, 1])
      if (type === 'fixed') block([x + Math.max(r, 20), y], [0, 1])
      continue
    }
    const at = place.kind === 'edge' ? edgeEnds(points, place.index) : [points[place.index]]
    const normals = type === 'fixed' ? [[1, 0], [0, 1]]
      : [place.kind === 'edge' ? outwardNormal(points, place) : [0, 1]]
    at.forEach((p) => normals.forEach((n) => block(p, n)))
  }
  return rows.some((a, i) => rows.some((b, j) => j > i && rows.some((c, k) => k > j && Math.abs(
    a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]),
  ) > 1e-4)))
}

// Adds a corner on an edge. Both halves keep a support, but a load is dropped
// because its force applies per edge and would silently double.
export function splitEdge(points, conditions, index, point) {
  const next = {}
  for (const [key, type] of Object.entries(conditions)) {
    const place = parseKey(key)
    if (place.kind === 'hole') {
      next[key] = type
    } else if (place.kind === 'edge' && place.index === index) {
      if (type !== 'load') {
        next[`edge:${index}`] = type
        next[`edge:${index + 1}`] = type
      }
    } else {
      next[`${place.kind}:${place.index > index ? place.index + 1 : place.index}`] = type
    }
  }
  return { points: [...points.slice(0, index + 1), point, ...points.slice(index + 1)], conditions: next }
}

// Room between a point and the nearest edge or other hole; negative outside
export function clearance(points, holes, x, y, skip = -1) {
  let inside = false
  let gap = Infinity
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside
    const d = [b[0] - a[0], b[1] - a[1]]
    const t = Math.max(0, Math.min(1, ((x - a[0]) * d[0] + (y - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2 || 1)))
    gap = Math.min(gap, Math.hypot(x - a[0] - t * d[0], y - a[1] - t * d[1]))
  })
  holes.forEach((h, i) => { if (i !== skip) gap = Math.min(gap, Math.hypot(x - h.x, y - h.y) - h.r) })
  return inside ? gap : -1
}

export function removeHole(holes, conditions, index) {
  const next = {}
  for (const [key, type] of Object.entries(conditions)) {
    const place = parseKey(key)
    if (place.kind !== 'hole') next[key] = type
    else if (place.index !== index) next[`hole:${place.index > index ? place.index - 1 : place.index}`] = type
  }
  return { holes: holes.filter((_, i) => i !== index), conditions: next }
}

export function toSolverConditions(conditions, newtons, direction) {
  const [dx, dy] = LOAD_DIRECTIONS[direction] ?? [0, 0]
  const places = Object.entries(conditions).map(([key, type]) => ({ ...parseKey(key), type }))
  return {
    supports: places.filter((p) => p.type !== 'load'),
    loads: places.filter((p) => p.type === 'load')
      .map(({ kind, index }) => (direction === 'into'
        ? { kind, index, push: newtons } : { kind, index, fx: dx * newtons, fy: dy * newtons })),
  }
}

export function shapeBounds(points) {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1])
  const [x, y] = [Math.min(...xs), Math.min(...ys)]
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

// Area in drawing units, with the holes taken out
export const shapeArea = (points, holes) => Math.abs(points.reduce((s, [x, y], i) => {
  const [x2, y2] = points[(i + 1) % points.length]
  return s + (x * y2 - x2 * y) / 2
}, 0)) - holes.reduce((s, h) => s + Math.PI * h.r ** 2, 0)

// Stretches the outline to a new width and height, keeping its lower left
// corner. Holes stay round and only shrink where they would no longer fit.
export function resizeShape(points, holes, w, h) {
  const b = shapeBounds(points)
  const move = ([x, y]) => [b.x + ((x - b.x) * w) / b.w, b.y + b.h - ((b.y + b.h - y) * h) / b.h]
  const next = points.map(move)
  const moved = holes.map((hole) => { const [x, y] = move([hole.x, hole.y]); return { ...hole, x, y } })
  moved.forEach((hole, i) => { hole.r = Math.min(hole.r, 0.9 * clearance(next, moved, hole.x, hole.y, i)) })
  return { points: next, holes: moved }
}
