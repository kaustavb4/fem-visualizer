import { useEffect, useState } from 'react'
import { postJson } from '../problems'
import { fmtDisp, fmtMoment, fmtStress } from '../units'
import { Icon, Segmented, Sheet } from './ui'

const METHOD = [
  ['What is solved', 'A flat part with even thickness, loaded in its own plane (plane stress). The material is linear elastic and movements are small, so stress grows in step with the load. Bending for good, buckling, impact and fatigue are not modeled.'],
  ['Elements', 'Beams use 4-node rectangles (Q4, first order) on an even grid. Drawn parts and models with holes or inside corners use 6-node triangles (T6, second order), with a finer mesh around holes and rounded corners. Each node can move in two directions, so degrees of freedom = 2 × nodes.'],
  ['Solver', 'Direct sparse solution (LU) of stiffness × displacement = force. There is no iteration and no tolerance to set.'],
  ['Loads', '“One point” puts the whole force on one node. “Spread” divides it equally between the nodes of the top edge. Loads on the edges of a drawn part, or of a model with holes or corners, are spread evenly along the edge. “Its own weight” is applied throughout the part.'],
  ['Supports', 'Fixed: no movement in any direction. Sliding: no movement through the surface, free along it. A pinned hole can turn. Supports on a single corner hold one node.'],
  ['Stress', 'Stress is worked out at the calculation points inside each element, extended to the element’s corners, then averaged between neighboring elements. The 4-node rectangles take shear from the element’s middle, where it is accurate. Colors, labels, the pointer readout and the results bar all use these same values.'],
  ['Von Mises stress', 'One number for the combined stress: √(σx² − σxσy + σy² + 3τxy²). Ductile metals start to bend for good when it reaches the yield strength.'],
  ['Peak stress', 'The highest von Mises stress at any node. Right at a point load or point support, theory gives endless stress, so a small area around it is left out. The ends of a clamped edge and sharp inside corners are kept but marked as approximate, because their stress keeps rising as the mesh gets finer.'],
  ['Safety factor', 'Yield strength ÷ peak von Mises stress. It suits ductile metals. For concrete, plastics and 3D prints it is only a rough guide.'],
  ['Fracture test', 'A simplified visual model. The load rises in 20 steps, and every mesh block whose middle is above the yield strength is removed. It does not calculate stress intensity (K), compare it with fracture toughness (K_IC) or use a crack growth law, and its result depends on the mesh.'],
]

const show = (value, unit) => ({ m: fmtDisp, Pa: fmtStress, 'N·m': fmtMoment }[unit] ?? ((v) => v.toFixed(2)))(value)
const percent = (e) => `${Math.abs(e) < 0.05 ? '' : e > 0 ? '+' : '−'}${Math.abs(e).toFixed(1)}%`

function Validation() {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    const abort = new AbortController()
    postJson('/validation', undefined, abort.signal).then(setData, (e) => { if (!abort.signal.aborted) setError(e.message) })
    return () => abort.abort()
  }, [])
  if (error) return <div className="state"><Icon name="warn" size={30} /><p>{error}</p></div>
  if (!data) return <div className="state"><span className="spinner" /><p>Solving the test cases…</p></div>
  const { cases, convergence: c } = data
  return (
    <>
      <p className="sheet-lead">Textbook problems solved just now by this app’s own solver, beside the known answers. Steel, 100 mm thick. The largest difference below is {Math.max(...cases.map((x) => Math.abs(x.error))).toFixed(1)}%. These cases say nothing about parts unlike them.</p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Case</th><th>Known answer</th><th>This app</th><th>Difference</th></tr></thead>
          <tbody>
            {cases.map((x) => (
              <tr key={x.name + x.quantity}>
                <td><strong>{x.quantity}</strong>{x.name}<small>{x.source}{x.note && `. ${x.note}`}</small></td>
                <td>{show(x.expected, x.unit)}</td><td>{show(x.got, x.unit)}</td><td>{percent(x.error)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Effect of a finer mesh</h3>
      <p className="sheet-lead">Cantilever, 2 × 0.5 m, 10 kN. Displacement and mid-length stress settle on the known answer. The wall corner is a sharp point, so its stress never settles.</p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Mesh</th><th>Degrees of freedom</th><th>Tip displacement</th><th>Mid-length stress</th><th>Wall corner stress</th></tr></thead>
          <tbody>
            {c.rows.map((row) => (
              <tr key={row.mesh}><td>{row.mesh}</td><td>{row.dofs.toLocaleString('en-US')}</td><td>{fmtDisp(row.tip)}</td><td>{fmtStress(row.mid)}</td><td>{fmtStress(row.corner)}</td></tr>
            ))}
            <tr><td><strong>Known answer</strong></td><td>–</td><td>{fmtDisp(c.tip)}</td><td>{fmtStress(c.mid)}</td><td>{fmtStress(c.corner)}</td></tr>
          </tbody>
        </table>
      </div>
    </>
  )
}

export default function MethodSheet({ page, setPage, onClose }) {
  return (
    <Sheet label="How it works" className="method" onClose={onClose}>
      <header className="sheet-header">
        <h2>How it works</h2>
        <button className="btn btn-icon" onClick={onClose} aria-label="Close" title="Close"><Icon name="close" /></button>
      </header>
      <Segmented label="Page" className="segmented-fill" value={page} onChange={setPage}
        options={[{ id: 'method', label: 'Method' }, { id: 'validation', label: 'Validation' }]} />
      {page === 'method'
        ? <dl className="method-list">{METHOD.map(([title, text]) => <div key={title}><dt>{title}</dt><dd>{text}</dd></div>)}</dl>
        : <Validation />}
    </Sheet>
  )
}
