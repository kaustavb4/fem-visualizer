import { useEffect, useState } from 'react'
import * as d3 from 'd3'
import { postJson } from '../problems'
import { Icon, Sheet } from './ui'

// Relative to the currently-solved mesh: ~coarse, medium, fine, very fine.
const LEVEL_FACTORS = [0.4, 0.7, 1, 1.5]
const LEVEL_LABELS  = ['Coarse', 'Medium', 'Fine', 'Very fine']

function computeLevels(mode, params, meshDensity) {
  const seen = new Set()
  const levels = []
  LEVEL_FACTORS.forEach((f, i) => {
    if (mode === 'draw') {
      const d = Math.max(4, Math.min(40, Math.round(meshDensity * f)))
      if (seen.has(d)) return
      seen.add(d)
      levels.push({ label: LEVEL_LABELS[i], meshDensity: d })
    } else {
      const nx = Math.max(2, Math.min(80, Math.round(params.nx * f)))
      const ny = Math.max(2, Math.min(40, Math.round(params.ny * f)))
      const key = `${nx}x${ny}`
      if (seen.has(key)) return
      seen.add(key)
      levels.push({ label: LEVEL_LABELS[i], nx, ny })
    }
  })
  return levels
}

export default function ConvergenceModal({
  mode, problemType, params, loadType, femPoints, meshDensity, onClose,
}) {
  const [status, setStatus]     = useState('loading') // 'loading' | 'done' | 'error'
  const [points, setPoints]     = useState([])
  const [errorMsg, setErrorMsg] = useState(null)

  // Runs once per mount — the modal is fully remounted each time it's
  // opened, so this always reflects the params/loads at open-time.
  useEffect(() => {
    let cancelled = false

    const fetchOne = async (lvl) => {
      const isDraw = mode === 'draw'
      const data = isDraw
        ? await postJson('/solve_custom', {
            points: femPoints, E: params.E, nu: params.nu, load: params.load, mesh_density: lvl.meshDensity,
          })
        : await postJson('/solve', {
            ...params, nx: lvl.nx, ny: lvl.ny, problem_type: problemType, load_type: loadType,
          })
      return { label: lvl.label, elements: data.elements.length, maxVM: data.max_von_mises }
    }

    const run = async () => {
      setStatus('loading')
      setErrorMsg(null)

      if (mode === 'draw' && !femPoints) {
        setStatus('error')
        setErrorMsg('Analyze your shape first, then check its mesh.')
        return
      }

      const levels = computeLevels(mode, params, meshDensity)
      const results = await Promise.allSettled(levels.map(fetchOne))
      if (cancelled) return

      const ok = results
        .filter((r) => r.status === 'fulfilled')
        .map((r) => r.value)
        .sort((a, b) => a.elements - b.elements)

      if (ok.length === 0) {
        setStatus('error')
        setErrorMsg(results[0].reason.message)
        return
      }
      setPoints(ok)
      setStatus('done')
    }

    run()
    return () => { cancelled = true }
  }, [])

  // Compare the two finest meshes: a small change means the result has settled
  const last = points[points.length - 1], prev = points[points.length - 2]
  const change = prev && last.maxVM > 0 ? Math.abs(last.maxVM - prev.maxVM) / last.maxVM * 100 : 0

  return (
    <Sheet label="Mesh accuracy" className="convergence" onClose={onClose}>
      <header className="sheet-header">
        <h2>Mesh accuracy</h2>
        <button className="btn btn-icon" onClick={onClose} aria-label="Close" title="Close"><Icon name="close" /></button>
      </header>
      {status === 'loading' && (
        <div className="state"><span className="spinner" /><p>Solving with several meshes…</p></div>
      )}
      {status === 'error' && <div className="state"><Icon name="warn" size={30} /><p>{errorMsg}</p></div>}
      {status === 'done' && points.length >= 2 && (
        <>
          <p className="convergence-summary">
            <strong>{change < 5 ? 'The result has settled.' : 'The result is still changing.'}</strong>{' '}
            Peak stress differs by {change.toFixed(1)}% between the two finest meshes.
            {change >= 5 && ' Try a finer mesh. At sharp corners and supports, stress can keep rising however fine it gets.'}
          </p>
          <ConvergenceChart points={points} />
        </>
      )}
      {status === 'done' && points.length < 2 && (
        <div className="state"><p>There aren’t enough different meshes to compare. Choose a finer mesh and try again.</p></div>
      )}
    </Sheet>
  )
}

function ConvergenceChart({ points }) {
  const W = 460, H = 280
  const M = { top: 20, right: 24, bottom: 44, left: 56 }
  const innerW = W - M.left - M.right
  const innerH = H - M.top - M.bottom

  const xs = points.map((p) => p.elements)
  const ysMPa = points.map((p) => p.maxVM / 1e6)
  const xScale = d3.scaleLinear().domain([Math.min(...xs), Math.max(...xs)]).nice()
    .range([M.left, M.left + innerW])
  const yMax = Math.max(...ysMPa)
  const yScale = d3.scaleLinear().domain([0, yMax > 0 ? yMax * 1.15 : 1]).nice()
    .range([M.top + innerH, M.top])

  const lineGen = d3.line().x((p) => xScale(p.elements)).y((p) => yScale(p.maxVM / 1e6))
  const xTicks = xScale.ticks(Math.min(5, points.length))
  const yTicks = yScale.ticks(5)

  return (
    <svg className="convergence-svg" viewBox={`0 0 ${W} ${H}`}>
      {yTicks.map((t) => (
        <line key={`gy-${t}`} x1={M.left} x2={M.left + innerW} y1={yScale(t)} y2={yScale(t)}
          className="convergence-grid" />
      ))}
      <line x1={M.left} y1={M.top} x2={M.left} y2={M.top + innerH} className="convergence-axis" />
      <line x1={M.left} y1={M.top + innerH} x2={M.left + innerW} y2={M.top + innerH} className="convergence-axis" />

      {yTicks.map((t) => (
        <text key={`y-${t}`} x={M.left - 8} y={yScale(t) + 3} textAnchor="end" className="convergence-tick-label">
          {+t.toPrecision(3)}
        </text>
      ))}
      {xTicks.map((t) => (
        <text key={`x-${t}`} x={xScale(t)} y={M.top + innerH + 18} textAnchor="middle" className="convergence-tick-label">
          {t}
        </text>
      ))}

      <text x={M.left + innerW / 2} y={H - 4} textAnchor="middle" className="convergence-axis-label">
        Number of elements
      </text>
      <text x={14} y={M.top + innerH / 2} textAnchor="middle" className="convergence-axis-label"
        transform={`rotate(-90, 14, ${M.top + innerH / 2})`}>
        Peak stress (MPa)
      </text>

      <path d={lineGen(points)} className="convergence-line" fill="none" />
      {points.map((p) => (
        <g key={p.elements}>
          <circle cx={xScale(p.elements)} cy={yScale(p.maxVM / 1e6)} r={4} className="convergence-point" />
          <text x={xScale(p.elements)} y={yScale(p.maxVM / 1e6) - 10} textAnchor="middle"
            className="convergence-point-label">
            {p.label}
          </text>
        </g>
      ))}
    </svg>
  )
}
