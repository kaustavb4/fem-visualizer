import * as d3 from 'd3'
import { fmtDisp, fmtFactor, fmtStress, minus } from './units'

// What the colors can show. `peak` names the callout for the largest value.
export const RESULT_TYPES = [
  { id: 'vm',    label: 'Overall stress (von Mises)', peak: 'Peak stress (von Mises)', title: 'All stress combined into one number to compare with the yield strength' },
  { id: 'disp',  label: 'Displacement (movement)', title: 'How far each point moves' },
  { id: 'p1',    label: 'Tension (principal)',     peak: 'Peak tension',     title: 'Largest principal stress: positive where the material is pulled apart' },
  { id: 'p2',    label: 'Compression (principal)', peak: 'Peak compression', title: 'Smallest principal stress: negative where the material is squeezed' },
  { id: 'sx',    label: 'Horizontal stress (σx)',  peak: 'Peak horizontal stress', title: 'Stress along X. Positive is tension' },
  { id: 'sy',    label: 'Vertical stress (σy)',    peak: 'Peak vertical stress',   title: 'Stress along Y. Positive is tension' },
  { id: 'txy',   label: 'Shear stress (τxy)',      peak: 'Peak shear stress',      title: 'Sideways sliding stress' },
]

// Why the reported peak may not be exact, or null if it can be trusted
export function peakWarning(mesh) {
  if (mesh.sharp?.includes(mesh.max_vm_node_idx)) {
    return 'Peak is at a sharp corner and grows with mesh refinement. Treat as approximate.'
  }
  if (mesh.peak_beside_point) {
    return 'Peak is at a load or support point and grows with mesh refinement. Treat as approximate.'
  }
  if (mesh.near_point_vm > mesh.max_von_mises) {
    return `Stress right at a load or support point (${fmtStress(mesh.near_point_vm)} here) grows with mesh refinement, so it is left out of the peak.`
  }
  return null
}

// Elements with any corner above a stress, using the same node values as every view
export const elementsOver = (mesh, limit) => {
  const skip = new Set(mesh.near_point)
  return mesh.elements.filter((e) => e.some((n) => mesh.node_vm[n] > limit && !skip.has(n)))
}

const STRESS = d3.interpolateRgbBasis([
  '#1a237e', '#1565c0', '#0288d1', '#00bcd4', '#26a69a', '#66bb6a', '#d4e157', '#ffca28', '#ffa726', '#ef5350', '#b71c1c',
])
// Signed results: blue is squeezed, red is pulled
const SIGNED = d3.piecewise(d3.interpolateRgb, ['#1e3a9e', '#4f83e0', '#b8cdf3', '#f3f3f5', '#f5b8a8', '#e0573f', '#9c1410'])

const signedStress = (v) => minus(fmtStress(Math.abs(v)), v)

const STRESS_PARTS = {
  sx: ([x]) => x,
  sy: ([, y]) => y,
  txy: ([, , t]) => t,
  p1: ([x, y, t]) => (x + y) / 2 + Math.hypot((x - y) / 2, t),
  p2: ([x, y, t]) => (x + y) / 2 - Math.hypot((x - y) / 2, t),
}

// One value per node, its color range, and how to print it. Everything on
// screen reads from these node values, so all views agree. `top` fixes the end
// of the color scale; without it, the colors stretch to the largest value.
export function resultField(mesh, typeId, top) {
  const type = RESULT_TYPES.find((t) => t.id === typeId)
  if (typeId === 'vm') {
    return { ...type, values: mesh.node_vm, lo: 0, hi: top || mesh.max_von_mises || 1, color: STRESS, format: fmtStress, peakNode: mesh.max_vm_node_idx, peakValue: mesh.max_von_mises }
  }
  if (typeId === 'disp') {
    return { ...type, values: mesh.displacements.map(([x, y]) => Math.hypot(x, y)), lo: 0, hi: top || mesh.max_displacement || 1, color: STRESS, format: fmtDisp, peakNode: -1, peakValue: mesh.max_displacement }
  }
  const values = mesh.node_stress.map(STRESS_PARTS[typeId])
  const skip = new Set(mesh.near_point)
  const size = typeId === 'p1' ? (v) => v : typeId === 'p2' ? (v) => -v : Math.abs
  const peakNode = d3.maxIndex(values, (v, i) => (skip.has(i) ? -Infinity : size(v)))
  const m = top || d3.max(values, (v, i) => (skip.has(i) ? 0 : Math.abs(v))) || 1
  return { ...type, values, lo: -m, hi: m, color: SIGNED, format: signedStress, peakNode, peakValue: values[peakNode] }
}

// Safety factor on a log scale from 0.5 to 1,000, so strong parts still show detail
export const SAFETY_TICKS = [0.5, 1, 2, 5, 20, 100, 1000]
const SAFETY_RANGE = [Math.log(0.5), Math.log(1000)]
const SAFETY = d3.scaleLinear()
  .domain([0.5, 1, 1.5, 2.5, 5, 20, 100, 1000].map((f) => (Math.log(f) - SAFETY_RANGE[0]) / (SAFETY_RANGE[1] - SAFETY_RANGE[0])))
  .range(['#8f1010', '#ef4444', '#f97316', '#fbbf24', '#a3d635', '#22a55e', '#1496a8', '#2b4fa8']).clamp(true)

export function safetyField(mesh, yieldPa) {
  const [lo, hi] = SAFETY_RANGE
  return {
    id: 'safety', label: 'Safety factor', lo, hi, color: SAFETY,
    values: mesh.node_vm.map((v) => Math.max(lo, Math.min(hi, Math.log(yieldPa / Math.max(v, 1e-9))))),
    format: (v) => (v >= hi - 1e-9 ? '1,000+' : fmtFactor(Math.exp(v))), peakNode: -1,
  }
}

// Smooth filled contours: one band per color level, each covering everything at
// or above that level, to be painted in order. Values vary linearly inside each
// triangle; four-sided elements are split at their middle. The plan depends only
// on the mesh and values, so a moving part reuses it and only its points change.
// Whole triangles are merged into their shared outline, which keeps paths short.
export function planContours(elements, nodeCount, { values, lo, hi, color }, levels) {
  const vals = values.slice(0, nodeCount)
  const quads = []
  const tris = []
  for (const e of elements) {
    if (e.length === 3) { tris.push(e); continue }
    const mid = vals.length
    vals.push((values[e[0]] + values[e[1]] + values[e[2]] + values[e[3]]) / 4)
    quads.push(e)
    for (let i = 0; i < 4; i++) tris.push([e[i], e[(i + 1) % 4], mid])
  }

  const size = vals.length
  const owner = new Map()
  tris.forEach((t, ti) => { for (let i = 0; i < 3; i++) owner.set(t[i] * size + t[(i + 1) % 3], ti) })
  const min = tris.map((t) => Math.min(vals[t[0]], vals[t[1]], vals[t[2]]))
  const max = tris.map((t) => Math.max(vals[t[0]], vals[t[1]], vals[t[2]]))

  const bands = []
  for (let k = 0; k < levels; k++) {
    const level = k === 0 ? -Infinity : lo + ((hi - lo) * k) / levels
    const loops = [] // points are a node, or [a, b, f]: the fraction f from a to b
    const next = new Map()
    tris.forEach((t, ti) => {
      if (max[ti] < level) return
      if (min[ti] >= level) {
        for (let i = 0; i < 3; i++) {
          const a = t[i], b = t[(i + 1) % 3]
          const across = owner.get(b * size + a)
          if (across !== undefined && min[across] >= level) continue
          if (next.has(a)) next.get(a).push(b)
          else next.set(a, [b])
        }
        return
      }
      const pts = []
      for (let i = 0; i < 3; i++) {
        const a = t[i], b = t[(i + 1) % 3]
        if (vals[a] >= level) pts.push(a)
        if ((vals[a] >= level) !== (vals[b] >= level)) pts.push([a, b, (level - vals[a]) / (vals[b] - vals[a])])
      }
      loops.push(pts)
    })
    for (const [start, ends] of next) {
      while (ends.length) {
        const loop = [start]
        let at = ends.pop()
        while (at !== start) { loop.push(at); at = next.get(at).pop() }
        loops.push(loop)
      }
    }
    if (loops.length) bands.push({ loops, fill: color((k + 0.5) / levels) })
  }
  return { quads, bands }
}

export function contourPaths({ quads, bands }, nodePos) {
  const pos = nodePos.concat(quads.map((e) => [0, 1].map((k) => (nodePos[e[0]][k] + nodePos[e[1]][k] + nodePos[e[2]][k] + nodePos[e[3]][k]) / 4)))
  const at = (p) => {
    if (typeof p === 'number') return `${pos[p][0].toFixed(1)},${pos[p][1].toFixed(1)}`
    const [a, b, f] = p
    return `${(pos[a][0] + (pos[b][0] - pos[a][0]) * f).toFixed(1)},${(pos[a][1] + (pos[b][1] - pos[a][1]) * f).toFixed(1)}`
  }
  return bands.map(({ loops, fill }) => ({ fill, d: loops.map((l) => `M${l.map(at).join('L')}Z`).join('') }))
}
