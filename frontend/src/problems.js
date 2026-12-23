// Beams are solved on a grid of equal rectangles. The other models are meshed
// from their outline with triangles, so holes and rounded corners are smooth.
// loadAxis: 'vertical' loads can point down (negative) or up (positive);
// 'pull' models are always loaded in tension, so only the magnitude matters.
// Every model starts 100 mm thick, in steel, without its own weight
const COMMON = { thickness: 0.1, density: 7850, self_weight: false }

export const PROBLEMS = {
  cantilever: {
    label: 'Cantilever',
    desc: 'Fixed at the left, free at the right',
    loadAxis: 'vertical',
    defaults: { nx: 24, ny: 10, width: 2, height: 0.5, E: 200e9, nu: 0.3, load: -10000, ...COMMON },
  },
  simply_supported: {
    label: 'Supported',
    desc: 'Resting on a support at each end',
    loadAxis: 'vertical',
    defaults: { nx: 60, ny: 20, width: 3, height: 0.5, E: 200e9, nu: 0.3, load: -10000, ...COMMON },
  },
  fixed_fixed: {
    label: 'Fixed ends',
    desc: 'Clamped at both ends',
    loadAxis: 'vertical',
    defaults: { nx: 20, ny: 8, width: 2, height: 0.5, E: 200e9, nu: 0.3, load: -10000, ...COMMON },
  },
  plate_hole: {
    label: 'Plate, hole',
    desc: 'Square plate with a round hole, pulled from the right',
    loadAxis: 'pull',
    defaults: { nx: 30, ny: 30, mesh_density: 16, hole_diameter: 0.4, width: 1, height: 1, E: 200e9, nu: 0.3, load: 100000, ...COMMON },
  },
  l_bracket: {
    label: 'L-bracket',
    desc: 'Fixed at the top, loaded at the end of the arm',
    loadAxis: 'vertical',
    defaults: { nx: 24, ny: 24, mesh_density: 16, fillet: 0.05, width: 1, height: 1, E: 200e9, nu: 0.3, load: -8000, ...COMMON },
  },
  t_beam: {
    label: 'T-beam',
    desc: 'Supported under the web, loaded along the top',
    loadAxis: 'vertical',
    defaults: { nx: 28, ny: 18, mesh_density: 16, fillet: 0.05, width: 2, height: 1, E: 200e9, nu: 0.3, load: -20000, ...COMMON },
  },
  beam_hole: {
    label: 'Beam, hole',
    desc: 'Cantilever with a hole through the middle',
    loadAxis: 'vertical',
    defaults: { nx: 24, ny: 12, mesh_density: 16, hole_diameter: 0.28, width: 2, height: 0.5, E: 200e9, nu: 0.3, load: -10000, ...COMMON },
  },
}

export const GRID_MODELS = ['cantilever', 'simply_supported', 'fixed_fixed']

// The mesh choices, and the mesh each one means for a model
export const DETAIL = [
  { id: 'coarse', label: 'Coarse', factor: 0.5 },
  { id: 'standard', label: 'Standard', factor: 1 },
  { id: 'fine', label: 'Fine', factor: 1.5 },
]
export function meshFor(problemType, factor, byGrid = GRID_MODELS.includes(problemType)) {
  const base = PROBLEMS[problemType].defaults
  return byGrid
    ? { nx: Math.min(80, Math.round(base.nx * factor)), ny: Math.min(40, Math.round(base.ny * factor)) }
    : { mesh_density: Math.round(base.mesh_density * factor) }
}

// Typical room-temperature values; real grades vary, so users can edit them.
// Yield is in MPa and density in kg/m³. Concrete is brittle and has no yield
// point, so its limit is left for the user to choose.
export const MATERIALS = [
  { label: 'Steel',           E: 200e9, nu: 0.30, density: 7850, yieldMPa: '250' },
  { label: 'Stainless steel', E: 193e9, nu: 0.29, density: 8000, yieldMPa: '207' },
  { label: 'Aluminum',        E: 70e9,  nu: 0.33, density: 2700, yieldMPa: '276' },
  { label: 'Titanium',        E: 116e9, nu: 0.34, density: 4430, yieldMPa: '880' },
  { label: 'Brass',           E: 106e9, nu: 0.32, density: 8490, yieldMPa: '255' },
  { label: 'Copper',          E: 110e9, nu: 0.343, density: 8940, yieldMPa: '33' },
  { label: 'ABS plastic',     E: 2.1e9, nu: 0.35, density: 1040, yieldMPa: '35' },
  { label: 'PLA (3D print)',  E: 3.5e9, nu: 0.36, density: 1240, yieldMPa: '55' },
  { label: 'Nylon',           E: 2.8e9, nu: 0.40, density: 1140, yieldMPa: '65' },
  { label: 'Concrete',        E: 30e9,  nu: 0.20, density: 2400, yieldMPa: '' },
]

// Why the safety factor means less for some materials
const CAVEATS = {
  'Concrete': 'Concrete is about ten times weaker in tension than in compression and cracks instead of yielding, so one safety factor can’t describe it. Compare “Tension” and “Compression” with separate limits.',
  'PLA (3D print)': 'Printed PLA is much weaker between layers and softens near 55 °C. Treat the safety factor as a rough guide.',
  'ABS plastic': 'Plastics weaken with heat and under long-lasting loads. Treat the safety factor as a rough guide.',
  'Nylon': 'Nylon weakens with moisture, heat and long-lasting loads. Treat the safety factor as a rough guide.',
}
export const materialCaveat = (params) => CAVEATS[matchMaterial(params)?.label]

// Nominal stresses from hand formulas, to set beside the computed peak
export function handCheck(problemType, p, loadType) {
  const { width: L, height: h, thickness: t } = p
  const P = p.load, q = p.self_weight ? -p.density * 9.81 * h * t : 0
  const Z = (t * h ** 2) / 6
  if (loadType === 'custom') return null
  const spread = loadType === 'distributed'
  const moment = {
    cantilever: P * L * (spread ? 0.5 : 1) + (q * L ** 2) / 2,
    simply_supported: (P * L) / (spread ? 8 : 4) + (q * L ** 2) / 8,
    fixed_fixed: (P * L) / (spread ? 12 : 8) + (q * L ** 2) / 12,
  }[problemType]
  return moment === undefined ? null : Math.abs(moment) / Z
}

// Average stress at the hole, before and after taking the hole away, and how
// many times higher the stress on the rim is (Kt)
export function holeStresses(problemType, mesh, p) {
  const hole = mesh.holes?.[0]
  if (!hole || !['plate_hole', 'beam_hole'].includes(problemType)) return null
  const { width: w, height: h, thickness: t } = p
  const d = 2 * hole.r
  const rim = mesh.node_vm.filter((_, i) => Math.abs(Math.hypot(mesh.nodes[i][0] - hole.cx, mesh.nodes[i][1] - hole.cy) - hole.r) < hole.r * 1e-3)
  const peak = Math.max(...rim)
  if (!(peak > 0)) return null
  if (problemType === 'plate_hole') {
    const P = Math.abs(p.load)
    return { peak, gross: P / (h * t), net: P / ((h - d) * t) }
  }
  const M = Math.abs(p.load * (w / 2) + (p.self_weight ? (-p.density * 9.81 * h * t * w ** 2) / 8 : 0))
  return { peak, gross: (6 * M) / (t * h ** 2), net: (6 * M * h) / (t * (h ** 3 - d ** 3)) }
}

// Zero keeps its direction: +0 is up, -0 is down
export const pointsUp = (load) => load > 0 || Object.is(load, 0)

export const matchMaterial = (params) => MATERIALS.find(
  (m) => Math.abs(m.E / params.E - 1) < 0.005 && Math.abs(m.nu - params.nu) < 0.002,
)

export const yieldPascals = (yieldStrength) => {
  const v = parseFloat(yieldStrength)
  return v > 0 ? v * 1e6 : null
}

// Hosted, the solver shares the page's address
export const API = import.meta.env.DEV ? 'http://localhost:8000' : ''

export async function postJson(path, body, signal) {
  let res
  try {
    res = await fetch(`${API}${path}`, body === undefined ? { signal } : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  } catch (e) {
    if (e.name === 'AbortError') throw e
    throw new Error(import.meta.env.DEV
      ? 'Can’t reach the solver. Start the backend on port 8000, then try again.'
      : 'Can’t reach the solver. Check your connection, then try again in a minute.')
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(typeof err.detail === 'string'
      ? err.detail
      : 'The solver couldn’t use these values. Check the inputs and try again.')
  }
  return res.json()
}

export const reactionName = (r) => r.name
  ?? `${r.type === 'fixed' ? 'Fixed' : r.kind === 'hole' ? 'Pinned' : 'Sliding'} ${r.kind} ${r.index + 1}`
