// Everything is stored and solved in meters, newtons and pascals. This file
// only decides how numbers are typed and printed.
export const UNIT_SYSTEMS = [
  { id: 'mm', label: 'Metric (mm, MPa)' },
  { id: 'm',  label: 'Metric (m, Pa)' },
  { id: 'in', label: 'Imperial (in, psi)' },
]

const SYSTEMS = {
  mm: {
    length: ['mm', 1e-3], force: ['kN', 1e3], strength: ['MPa', 1e6], modulus: ['GPa', 1e9], density: ['kg/m³', 1],
    stresses: [['MPa', 1e6]], moments: [['N·m', 1], ['kN·m', 1e3]], masses: [['g', 1e-3], ['kg', 1]],
    disps: [['µm', 1e-6], ['mm', 1e-3]], forces: [['N', 1], ['kN', 1e3], ['MN', 1e6]], grid: 0.2,
  },
  m: {
    length: ['m', 1], force: ['N', 1], strength: ['MPa', 1e6], modulus: ['GPa', 1e9], density: ['kg/m³', 1],
    stresses: [['Pa', 1], ['kPa', 1e3], ['MPa', 1e6], ['GPa', 1e9]], moments: [['N·m', 1], ['kN·m', 1e3]], masses: [['g', 1e-3], ['kg', 1]],
    disps: [['µm', 1e-6], ['mm', 1e-3], ['m', 1]], forces: [['N', 1], ['kN', 1e3], ['MN', 1e6]], grid: 0.2,
  },
  in: {
    length: ['in', 0.0254], force: ['lbf', 4.4482216], strength: ['ksi', 6.894757e6], modulus: ['Msi', 6.894757e9], density: ['lb/in³', 27679.905],
    stresses: [['psi', 6894.757], ['ksi', 6.894757e6]], moments: [['lbf·ft', 1.3558179]], masses: [['lb', 0.45359237]],
    disps: [['in', 0.0254]], forces: [['lbf', 4.4482216]], grid: 0.254,
  },
}

let current = SYSTEMS.mm
export const setUnitSystem = (id) => { current = SYSTEMS[id] ?? SYSTEMS.mm }
export const inputUnit = (kind) => current[kind]
export const gridPitch = () => current.grid // meters per square in the drawing area

const sig3 = (v) => Number(v.toPrecision(3)).toLocaleString('en-US', { maximumFractionDigits: 8 })
export const minus = (text, v) => (v < 0 ? `−${text}` : text)

// The largest unit in which the value is at least 1 (0.1 for movement in mm)
const pick = (list, v, least = 1) => list.findLast(([, f]) => Math.abs(v) >= f * least) ?? list[0]
const print = (list, v, least) => {
  const [unit, f] = pick(list, v === 0 ? Infinity : v, least)
  return `${v === 0 ? 0 : sig3(Math.abs(v) / f)} ${unit}`
}

export const stressUnit = (top) => pick(current.stresses, top)
export const dispUnit   = (top) => pick(current.disps, top, 0.1)
export const fmtTick    = (v, factor) => minus(sig3(Math.abs(v) / factor), v)
export const fmtStress  = (pa) => print(current.stresses, pa)
export const fmtDisp    = (m) => (m === 0 ? `0 ${current.disps[Math.min(1, current.disps.length - 1)][0]}` : print(current.disps, m, 0.1))
export const fmtForce   = (n) => (n === 0 ? `0 ${current.force[0]}` : print(current.forces, n))
export const fmtMoment  = (nm) => print(current.moments, nm)
export const fmtMass    = (kg) => print(current.masses, kg)
export const fmtLength  = (m) => `${Number((m / current.length[1]).toPrecision(4)).toLocaleString('en-US')} ${current.length[0]}`
export const fmtFactor  = (f) => (f >= 10 ? Math.round(f).toLocaleString('en-US') : f.toFixed(2))
