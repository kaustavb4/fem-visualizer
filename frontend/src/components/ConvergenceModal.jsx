import { useEffect, useState } from 'react'
import * as d3 from 'd3'
import { DETAIL, meshFor, postJson } from '../problems'
import { RESULT_TYPES, peakWarning, resultField } from '../results'
import { dispUnit, stressUnit } from '../units'
import { Icon, Sheet } from './ui'

// The same meshes, by the same names, as the Mesh setting offers. A mesh set by
// hand is added as "Your mesh". Drawings go by their detail number instead.
function meshLevels(body, isDraw, problemType) {
  if (isDraw) {
    const details = [0.5, 1, 1.5].map((f) => Math.max(6, Math.min(36, Math.round(body.mesh_density * f))))
    return [...new Set(details)].map((d) => ({ label: `Detail ${d}`, mesh: { mesh_density: d } }))
  }
  const levels = DETAIL.map(({ label, factor }) => ({ label, mesh: meshFor(problemType, factor) }))
  const isYours = ({ mesh }) => Object.keys(mesh).every((k) => mesh[k] === body[k])
  if (levels.some(isYours)) return levels
  const yours = Object.fromEntries(Object.keys(levels[0].mesh).map((k) => [k, body[k]]))
  return [...levels, { label: 'Your mesh', mesh: yours }]
}

export default function ConvergenceModal({ isDraw, request, problemType, resultType, onClose }) {
  const [status, setStatus]     = useState('loading') // 'loading' | 'done' | 'error'
  const [points, setPoints]     = useState([])
  const [errorMsg, setErrorMsg] = useState(null)
  const isDisp  = resultType === 'disp'
  const measure = isDisp ? 'Largest displacement' : RESULT_TYPES.find((t) => t.id === resultType).peak

  // Runs once per mount — the modal is fully remounted each time it's
  // opened, so this always reflects the params/loads at open-time.
  useEffect(() => {
    let cancelled = false

    const fetchOne = async ({ label, mesh }) => {
      const data = await postJson(request.path, { ...request.body, ...mesh })
      const { peakValue, peakNode, format } = resultField(data, resultType)
      return {
        label, elements: data.elements.length, value: Math.abs(peakValue), text: format(peakValue),
        warning: isDisp ? null : peakWarning(data), sharp: !isDisp && data.sharp.includes(peakNode),
      }
    }

    const run = async () => {
      setStatus('loading')
      setErrorMsg(null)

      const levels = meshLevels(request.body, isDraw, problemType)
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
  const change = prev && last.value > 0 ? Math.abs(last.value - prev.value) / last.value * 100 : 0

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
            <strong>{last.sharp ? 'The peak is at a sharp corner, so it won’t settle.' : change < 5 ? 'The result has settled.' : 'The result is still changing.'}</strong>{' '}
            {measure} differs by {change.toFixed(1)}% between the two finest meshes.
            {change >= 5 && !last.warning && ' Try a finer mesh.'}{last.sharp ? ' Stress there keeps rising as the mesh gets finer. Treat it as approximate, or round the corner.' : last.warning && ` ${last.warning}`}
          </p>
          <ConvergenceChart points={points} measure={measure} unitFor={isDisp ? dispUnit : stressUnit} />
          <table>
            <thead><tr><th>Mesh</th><th>Elements</th><th>{measure}</th></tr></thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.label}><td>{p.label}</td><td>{p.elements.toLocaleString('en-US')}</td><td>{p.text}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {status === 'done' && points.length < 2 && (
        <div className="state"><p>There aren’t enough different meshes to compare. Choose a finer mesh and try again.</p></div>
      )}
    </Sheet>
  )
}

function ConvergenceChart({ points, measure, unitFor }) {
  const W = 460, H = 280
  const M = { top: 20, right: 24, bottom: 44, left: 56 }
  const innerW = W - M.left - M.right
  const innerH = H - M.top - M.bottom

  const xs = points.map((p) => p.elements)
  const [unit, f] = unitFor(Math.max(...points.map((p) => p.value)))
  const ys = points.map((p) => p.value / f)
  const xScale = d3.scaleLinear().domain([Math.min(...xs), Math.max(...xs)]).nice()
    .range([M.left, M.left + innerW])
  const yMax = Math.max(...ys)
  const yScale = d3.scaleLinear().domain([0, yMax > 0 ? yMax * 1.15 : 1]).nice()
    .range([M.top + innerH, M.top])

  const lineGen = d3.line().x((p) => xScale(p.elements)).y((p) => yScale(p.value / f))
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
        {measure} ({unit})
      </text>

      <path d={lineGen(points)} className="convergence-line" fill="none" />
      {points.map((p, i) => (
        <g key={p.label}>
          <circle cx={xScale(p.elements)} cy={yScale(p.value / f)} r={4} className="convergence-point" />
          <text x={xScale(p.elements)} y={yScale(p.value / f) + (p.label === 'Your mesh' ? 20 : -10)}
            textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
            className="convergence-point-label">
            {p.label}
          </text>
        </g>
      ))}
    </svg>
  )
}
