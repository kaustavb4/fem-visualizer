// loadAxis: 'vertical' loads can point down (negative) or up (positive);
// 'pull' models are always loaded in tension, so only the magnitude matters.
// Every model starts 100 mm thick, in steel, without its own weight
const COMMON = { thickness: 0.1, density: 7850, self_weight: false }

export const PROBLEMS = {
  cantilever: {
    label: 'Cantilever',
    desc: 'Fixed at the left, free at the right',
    loadAxis: 'vertical',
    defaults: { nx: 16, ny: 8, width: 2, height: 0.5, E: 200e9, nu: 0.3, load: -10000, ...COMMON },
  },
  simply_supported: {
    label: 'Supported',
    desc: 'Resting on a support at each end',
    loadAxis: 'vertical',
    defaults: { nx: 20, ny: 8, width: 3, height: 0.5, E: 200e9, nu: 0.3, load: -10000, ...COMMON },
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
    defaults: { nx: 30, ny: 30, width: 1, height: 1, E: 200e9, nu: 0.3, load: 100000, ...COMMON },
  },
  l_bracket: {
    label: 'L-bracket',
    desc: 'Fixed at the top, loaded at the end of the arm',
    loadAxis: 'vertical',
    defaults: { nx: 24, ny: 24, width: 1, height: 1, E: 200e9, nu: 0.3, load: -8000, ...COMMON },
  },
  t_beam: {
    label: 'T-beam',
    desc: 'Supported under the web, loaded along the top',
    loadAxis: 'vertical',
    defaults: { nx: 28, ny: 18, width: 2, height: 1, E: 200e9, nu: 0.3, load: -20000, ...COMMON },
  },
  beam_hole: {
    label: 'Beam, hole',
    desc: 'Cantilever with a hole through the middle',
    loadAxis: 'vertical',
    defaults: { nx: 24, ny: 12, width: 2, height: 0.5, E: 200e9, nu: 0.3, load: -10000, ...COMMON },
  },
}

export const RECT_BEAMS = ['cantilever', 'simply_supported', 'fixed_fixed']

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

export const matchMaterial = (params) => MATERIALS.find(
  (m) => Math.abs(m.E / params.E - 1) < 0.005 && Math.abs(m.nu - params.nu) < 0.002,
)

export const yieldPascals = (yieldStrength) => {
  const v = parseFloat(yieldStrength)
  return v > 0 ? v * 1e6 : null
}

const sig3 = (v) => Number(v.toPrecision(3)).toLocaleString('en-US')

export function fmtDisp(m) {
  const mm = m * 1000
  if (mm === 0) return '0 mm'
  if (mm < 0.1) return `${sig3(m * 1e6)} µm`
  if (mm < 1000) return `${sig3(mm)} mm`
  return `${sig3(m)} m`
}

export function fmtStress(pa) {
  if (pa === 0) return '0 MPa'
  if (pa >= 1e9) return `${sig3(pa / 1e9)} GPa`
  if (pa >= 1e6) return `${sig3(pa / 1e6)} MPa`
  return `${sig3(pa / 1e3)} kPa`
}

export const fmtForce = (n) => (Math.abs(n) >= 1e6
  ? `${sig3(Math.abs(n) / 1e6)} MN`
  : `${sig3(Math.abs(n) / 1e3)} kN`)

export const fmtMass = (kg) => (kg < 1 ? `${sig3(kg * 1000)} g` : `${sig3(kg)} kg`)

export const fmtFactor = (f) => (f >= 10 ? Math.round(f).toLocaleString('en-US') : f.toFixed(2))

// Hosted, the solver shares the page's address
export const API = import.meta.env.DEV ? 'http://localhost:8000' : ''

export async function postJson(path, body, signal) {
  let res
  try {
    res = await fetch(`${API}${path}`, {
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
