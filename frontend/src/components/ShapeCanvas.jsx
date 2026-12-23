import { useState, useRef, useEffect } from 'react'
import * as d3 from 'd3'
import { Icon } from './ui'
import { LOAD_DIRECTIONS, edgeEnds, outwardNormal, parseKey, shapeBounds } from '../shape'
import { fmtLength, fmtTick, gridPitch, inputUnit } from '../units'

const SNAP_RADIUS = 14

export default function ShapeCanvas({
  points, closed, onAddPoint, onClose, containerRef, snapEnabled, pxPerMeter,
  onUndo, onRedo, canUndo, canRedo,
  conditions, tool, loadDirection, onPick, onSplit, holes, onAddHole, onRemoveHole,
}) {
  const GRID_PX = gridPitch() * pxPerMeter // at 100% zoom; the background scales with it
  const [cursor, setCursor] = useState(null)
  const [nearFirst, setNearFirst] = useState(false)
  const [transform, setTransform] = useState(d3.zoomIdentity)
  const [snapPoint, setSnapPoint] = useState(null)

  const svgElRef       = useRef(null)
  const transformRef    = useRef(transform)
  const zoomBehaviorRef = useRef(null)
  transformRef.current = transform

  // Scroll to zoom, drag to pan — attached once; click-to-place-a-point
  // still works because d3-drag only suppresses the click when an actual
  // drag occurred, not on a stationary click.
  useEffect(() => {
    if (!svgElRef.current) return
    const svgSel = d3.select(svgElRef.current)
    const zoomBehavior = d3.zoom()
      .scaleExtent([0.4, 8])
      .on('zoom', (event) => setTransform(event.transform))
    // Double-click closes the shape, so it must not also zoom
    svgSel.call(zoomBehavior).on('dblclick.zoom', null)
    zoomBehaviorRef.current = zoomBehavior
    return () => svgSel.on('.zoom', null)
  }, [])

  // Click/cursor coordinates are inverted through the current zoom transform
  // so points are always stored in the original (unzoomed) pixel space that
  // the FEM solve's canvasHeightPx/SHAPE_SCALE conversion expects.
  const getLocalPoint = (e) => {
    const rect = containerRef.current.getBoundingClientRect()
    return transformRef.current.invert([e.clientX - rect.left, e.clientY - rect.top])
  }

  const getSnappedLocalPoint = (e) =>
    getLocalPoint(e).map((v) => Math.round(v / GRID_PX) * GRID_PX)

  const handleClick = (e) => {
    if (closed && tool === 'hole') {
      onAddHole(snapEnabled ? getSnappedLocalPoint(e) : getLocalPoint(e))
      return
    }
    // detail > 1 is the second click of a double-click, not a new corner
    if (closed || e.detail > 1) return
    const [x, y] = snapEnabled ? getSnappedLocalPoint(e) : getLocalPoint(e)
    if (points.length >= 3) {
      const [fx, fy] = points[0]
      if (Math.hypot(x - fx, y - fy) < SNAP_RADIUS) {
        onClose()
        return
      }
    }
    onAddPoint([x, y])
  }

  const handleDoubleClick = () => {
    if (closed || points.length < 3) return
    onClose()
  }

  // Cmd/Ctrl+Z undoes the last placed point, Cmd/Ctrl+Shift+Z redoes it.
  // Skipped while a form field has focus so native text-input undo (e.g.
  // editing the Force field) keeps working as expected.
  useEffect(() => {
    const isFormField = (el) => el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
    const onKeyDown = (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return
      if (isFormField(document.activeElement)) return
      e.preventDefault()
      if (e.shiftKey) onRedo()
      else onUndo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onUndo, onRedo])

  const handleMouseMove = (e) => {
    if (closed) return
    const p = getLocalPoint(e)
    setCursor(p)
    const snapped = snapEnabled ? getSnappedLocalPoint(e) : null
    setSnapPoint(snapped)
    const effective = snapped || p
    if (points.length >= 3) {
      const [fx, fy] = points[0]
      setNearFirst(Math.hypot(effective[0] - fx, effective[1] - fy) < SNAP_RADIUS)
    }
  }

  // Normal size if the whole outline is visible that way, otherwise shrunk to fit
  const fitTransform = () => {
    const { clientWidth: w, clientHeight: h } = svgElRef.current
    const [x0, x1] = d3.extent(points, (p) => p[0])
    const [y0, y1] = d3.extent(points, (p) => p[1])
    if (points.length === 0 || (x0 >= 0 && y0 >= 0 && x1 <= w && y1 <= h)) return d3.zoomIdentity
    const pad = 60
    const k = Math.max(0.4, Math.min(1, (w - pad * 2) / (x1 - x0 || 1), (h - pad * 2) / (y1 - y0 || 1)))
    return d3.zoomIdentity.translate(w / 2 - (k * (x0 + x1)) / 2, h / 2 - (k * (y0 + y1)) / 2).scale(k)
  }

  const resetView = () => {
    if (!svgElRef.current || !zoomBehaviorRef.current) return
    d3.select(svgElRef.current)
      .transition().duration(300)
      .call(zoomBehaviorRef.current.transform, fitTransform())
  }

  // A finished shape that was opened from a file or drawn in a larger window
  useEffect(() => {
    if (closed) d3.select(svgElRef.current).call(zoomBehaviorRef.current.transform, fitTransform())
  }, [])

  // Resizing the outline by typing can push it out of view
  const bounds = points.length > 1 ? shapeBounds(points) : null
  const sizeKey = closed ? `${bounds.w.toFixed(2)},${bounds.h.toFixed(2)}` : null
  const sizeRef = useRef(sizeKey)
  useEffect(() => {
    if (sizeKey && sizeRef.current && sizeRef.current !== sizeKey) resetView()
    sizeRef.current = sizeKey
  }, [sizeKey])

  const [view, setView] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setView({ w: entry.contentRect.width, h: entry.contentRect.height }))
    observer.observe(svgElRef.current)
    return () => observer.disconnect()
  }, [])

  // Ruler labels, on the grid and far enough apart to read. X runs right and Y
  // runs up. Zero is the lower left of the drawing area, then the
  // lower left corner of the finished part.
  const zeroX = closed ? bounds.x : 3 * GRID_PX
  const zeroY = closed ? bounds.y + bounds.h : Math.max(1, Math.floor(view.h / GRID_PX) - 3) * GRID_PX
  const every = [1, 2, 5, 10, 20, 50].find((n) => n * GRID_PX * transform.k >= 70) ?? 100
  const ruler = (offset, zero, length) => {
    const gap = every * GRID_PX
    const first = Math.ceil(((0 - offset) / transform.k - zero) / gap)
    const last = Math.floor(((length - offset) / transform.k - zero) / gap)
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => {
      const at = (first + i) * gap
      return { at: (at + zero) * transform.k + offset, value: at / pxPerMeter }
    })
  }
  const [lengthUnit, lengthFactor] = inputUnit('length')

  // A keyboard click has no position, so it splits the edge in the middle
  const pickEdge = (e, i) => {
    if (tool === 'hole') return
    if (tool !== 'split') { onPick(`edge:${i}`); return }
    const [a, b] = edgeEnds(points, i)
    const d = [b[0] - a[0], b[1] - a[1]]
    const len = Math.hypot(...d)
    let along = len / 2
    if (e.type === 'click') {
      const p = getLocalPoint(e)
      along = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / len
      if (snapEnabled) along = Math.round(along / GRID_PX) * GRID_PX
    }
    if (along < 4 || along > len - 4) return
    onSplit(i, [a[0] + (d[0] * along) / len, a[1] + (d[1] * along) / len])
  }

  const pickProps = (name, type, onActivate) => ({
    tabIndex: 0,
    role: 'button',
    'aria-label': `${name}: ${type === 'load' ? 'loaded' : type ?? 'free'}`,
    // The canvas behind also listens for clicks, to place holes
    onClick: (e) => { e.stopPropagation(); onActivate(e) },
    onKeyDown: (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      onActivate(e)
    },
  })

  const grid = GRID_PX * transform.k
  const gridStyle = {
    backgroundSize: `${grid}px ${grid}px`,
    backgroundPosition: `${transform.x}px ${transform.y}px`,
  }
  const last = points[points.length - 1]
  const tip  = snapPoint || cursor
  const length = last && tip && !closed ? Math.hypot(tip[0] - last[0], tip[1] - last[1]) / pxPerMeter : 0

  const polyStr = points.map((p) => p.join(',')).join(' ')

  return (
    <>
      <svg
        ref={svgElRef}
        className={`shape-canvas${closed ? ' is-closed' : ''}`}
        style={gridStyle}
        aria-label="Drawing area"
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => { setCursor(null); setSnapPoint(null) }}
      >
        <g transform={transform.toString()}>
          {closed ? (
            <>
              <polygon points={polyStr} className="shape-poly-closed" vectorEffect="non-scaling-stroke" />
              {holes.map((h, i) => {
                const type = conditions[`hole:${i}`]
                return (
                  <circle key={`hole${i}`} cx={h.x} cy={h.y} r={h.r} className={`pick-hole${tool === 'hole' ? ' is-removable' : ''}`}
                    vectorEffect="non-scaling-stroke"
                    {...pickProps(`Hole ${i + 1}, ${fmtLength((h.r * 2) / pxPerMeter)}`, type, () => {
                      if (tool === 'hole') onRemoveHole(i)
                      else if (tool !== 'split') onPick(`hole:${i}`)
                    })} />
                )
              })}
              {Object.entries(conditions).map(([key, type]) => (
                <ConditionMark key={key} place={parseKey(key)} type={type} points={points} holes={holes}
                  direction={loadDirection} px={1 / transform.k} />
              ))}
              {points.map((_, i) => {
                const [a, b] = edgeEnds(points, i)
                const type = conditions[`edge:${i}`]
                return (
                  <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]}
                    className={`pick-edge${type ? ` is-${type}` : ''}`} vectorEffect="non-scaling-stroke"
                    {...pickProps(`Edge ${i + 1}, ${fmtLength(Math.hypot(b[0] - a[0], b[1] - a[1]) / pxPerMeter)}`, type,
                      (e) => pickEdge(e, i))} />
                )
              })}
            </>
          ) : (
            <>
              {points.length > 1 && (
                <polyline points={polyStr} className="shape-poly-open" vectorEffect="non-scaling-stroke" />
              )}
              {points.length > 0 && cursor && (
                <line
                  x1={points[points.length - 1][0]} y1={points[points.length - 1][1]}
                  x2={(snapPoint || cursor)[0]} y2={(snapPoint || cursor)[1]}
                  className="shape-rubber-band"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </>
          )}

          {points.length >= 3 && !closed && (
            <circle
              cx={points[0][0]} cy={points[0][1]} r={SNAP_RADIUS}
              className={`shape-snap-ring${nearFirst ? ' active' : ''}`}
              vectorEffect="non-scaling-stroke"
            />
          )}

          {points.map(([x, y], i) => (closed && tool !== 'split' ? (
            <circle key={i} cx={x} cy={y} r={7 / transform.k} vectorEffect="non-scaling-stroke"
              className={`pick-corner${conditions[`corner:${i}`] ? ` is-${conditions[`corner:${i}`]}` : ''}`}
              {...pickProps(`Corner ${i + 1}`, conditions[`corner:${i}`], () => { if (tool !== 'hole') onPick(`corner:${i}`) })} />
          ) : (
            <circle key={i} cx={x} cy={y} r={4} className="shape-point" vectorEffect="non-scaling-stroke" />
          )))}

          {length > 0.01 && (
            <text className="shape-length" x={(last[0] + tip[0]) / 2} y={(last[1] + tip[1]) / 2 - 10 / transform.k}
              fontSize={13 / transform.k} strokeWidth={4 / transform.k}>
              {fmtLength(length)}
            </text>
          )}

          {snapEnabled && !closed && snapPoint && (
            <circle
              cx={snapPoint[0]} cy={snapPoint[1]} r={3.5}
              className="grid-snap-dot"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {bounds && <SizeMarks bounds={bounds} px={1 / transform.k} pxPerMeter={pxPerMeter} />}
        </g>
        <g className="ruler" aria-hidden="true">
          {ruler(transform.x, zeroX, view.w).filter(({ at }) => at > 60 && at < view.w - 130).map(({ at, value }) => (
            <g key={`x${value}`}><path d={`M${at} 0v6`} /><text x={at} y={18} textAnchor="middle">{fmtTick(value, lengthFactor)}</text></g>
          ))}
          {ruler(transform.y, zeroY, view.h).filter(({ at }) => at > 30).map(({ at, value }) => (
            <g key={`y${value}`}><path d={`M0 ${at}h6`} /><text x={9} y={at + 4}>{fmtTick(value === 0 ? 0 : -value, lengthFactor)}</text></g>
          ))}
          <text x={9} y={18}>{lengthUnit}</text>
        </g>
      </svg>

      {points.length === 0 && (
        <div className="draw-empty">
          <Icon name="pencil" size={34} />
          <h2>Draw your part</h2>
          <p>Click to place each corner. Click the first corner again to close the shape.</p>
          <p>Each grid square is {fmtLength(gridPitch())}.</p>
        </div>
      )}

      <div className="canvas-tools">
        <button className="btn btn-icon" onClick={onUndo} disabled={!canUndo} aria-label="Undo" title="Undo (⌘Z)">
          <Icon name="undo" />
        </button>
        <button className="btn btn-icon" onClick={onRedo} disabled={!canRedo} aria-label="Redo" title="Redo (⇧⌘Z)">
          <Icon name="redo" />
        </button>
        <button className="btn btn-icon" onClick={resetView} aria-label="Reset zoom" title="Reset zoom">
          <Icon name="fit" />
        </button>
      </div>
    </>
  )
}

// Overall width and height, drawn like dimension lines below and left of the part
function SizeMarks({ bounds: { x, y, w, h }, px, pxPerMeter }) {
  const gap = 44 * px, tick = 5 * px
  const [by, lx] = [y + h + gap, x - gap]
  const text = { fontSize: 12 * px, strokeWidth: 4 * px }
  return (
    <g className="size-marks">
      {w > 1 && <path vectorEffect="non-scaling-stroke" d={`M${x} ${by}H${x + w}M${x} ${by - tick}v${2 * tick}M${x + w} ${by - tick}v${2 * tick}`} />}
      {w > 1 && <text x={x + w / 2} y={by + 16 * px} textAnchor="middle" {...text}>{fmtLength(w / pxPerMeter)}</text>}
      {h > 1 && <path vectorEffect="non-scaling-stroke" d={`M${lx} ${y}V${y + h}M${lx - tick} ${y}h${2 * tick}M${lx - tick} ${y + h}h${2 * tick}`} />}
      {h > 1 && <text x={lx - 8 * px} y={y + h / 2 + 4 * px} textAnchor="end" {...text}>{fmtLength(h / pxPerMeter)}</text>}
    </g>
  )
}

// Standard engineering symbols, drawn on the outside of the part.
// px = one screen pixel in drawing units, so symbols keep their size.
function ConditionMark({ place, type, points, holes, direction, px }) {
  if (place.kind === 'hole') return <HoleMark hole={holes[place.index]} type={type} direction={direction} px={px} />
  const isEdge = place.kind === 'edge'
  const [a, b] = isEdge ? edgeEnds(points, place.index) : [points[place.index], points[place.index]]
  const out = outwardNormal(points, place)
  const len = Math.hypot(b[0] - a[0], b[1] - a[1])
  const at = (t, off = 0) => [a[0] + (b[0] - a[0]) * t + out[0] * off * px, a[1] + (b[1] - a[1]) * t + out[1] * off * px]
  const spaced = (gap, min) => {
    const n = Math.max(min, Math.round(len / (gap * px)))
    return Array.from({ length: n }, (_, i) => (i + 0.5) / n)
  }

  if (type === 'load') {
    const [dx, dyUp] = direction === 'into' ? [-out[0], out[1]] : LOAD_DIRECTIONS[direction]
    const dy = -dyUp
    const pulling = dx * out[0] + dy * out[1] > 0.01
    // A load running along the edge sits beside it so the arrows stay readable
    const beside = isEdge && Math.abs(dx * out[0] + dy * out[1]) < 0.3 ? 10 : 0
    const arrows = isEdge ? spaced(beside ? 48 : 36, beside ? 1 : 2) : [0]
    return (
      <g className="mark mark-load">
        {arrows.map((t) => {
          const p = at(t, beside)
          const tip = beside ? [p[0] + dx * 17 * px, p[1] + dy * 17 * px] : pulling ? [p[0] + dx * 40 * px, p[1] + dy * 40 * px] : [p[0] - dx * 5 * px, p[1] - dy * 5 * px]
          const tail = [tip[0] - dx * 34 * px, tip[1] - dy * 34 * px]
          return <path key={t} d={arrowPath(tail, tip, px)} vectorEffect="non-scaling-stroke" />
        })}
      </g>
    )
  }

  if (!isEdge) {
    const s = out[1] < -0.01 ? -1 : 1
    const [x, y] = a
    const base = y + s * 18 * px
    return (
      <g className="mark">
        <path vectorEffect="non-scaling-stroke" className={type === 'fixed' ? 'mark-solid' : ''}
          d={`M${x},${y + s * 5 * px}L${x - 9 * px},${base}H${x + 9 * px}Z`} />
        {type === 'sliding' && [-5, 5].map((dx) => (
          <circle key={dx} cx={x + dx * px} cy={base + s * 4 * px} r={3 * px} vectorEffect="non-scaling-stroke" />
        ))}
      </g>
    )
  }

  const tangent = [(b[0] - a[0]) / len, (b[1] - a[1]) / len]
  return (
    <g className="mark">
      {type === 'fixed'
        ? spaced(11, 3).map((t) => {
          const [x, y] = at(t, 3)
          return <path key={t} vectorEffect="non-scaling-stroke"
            d={`M${x},${y}l${(out[0] * 9 - tangent[0] * 7) * px},${(out[1] * 9 - tangent[1] * 7) * px}`} />
        })
        : (
          <>
            {spaced(20, 2).map((t) => {
              const [x, y] = at(t, 8)
              return <circle key={t} cx={x} cy={y} r={4 * px} vectorEffect="non-scaling-stroke" />
            })}
            <path d={`M${at(0, 14)}L${at(1, 14)}`} vectorEffect="non-scaling-stroke" />
          </>
        )}
    </g>
  )
}

function arrowPath(tail, tip, px) {
  const len = Math.hypot(tip[0] - tail[0], tip[1] - tail[1]) || 1
  const dx = (tip[0] - tail[0]) / len, dy = (tip[1] - tail[1]) / len
  const wing = (s) => [tip[0] - (dx * 9 - dy * s * 5) * px, tip[1] - (dy * 9 + dx * s * 5) * px]
  return `M${tail}L${tip}M${wing(1)}L${tip}L${wing(-1)}`
}

// Fixed holes get a hatched rim, pins a center dot, loads an arrow
function HoleMark({ hole: { x, y, r }, type, direction, px }) {
  const around = (n) => Array.from({ length: n }, (_, i) => [Math.cos((2 * Math.PI * i) / n), Math.sin((2 * Math.PI * i) / n)])
  if (type === 'load') {
    const paths = direction === 'into'
      ? around(6).map(([dx, dy]) => arrowPath([x, y], [x + dx * r, y + dy * r], px * 0.7))
      : [arrowPath([x, y], [x + LOAD_DIRECTIONS[direction][0] * (r + 34 * px), y - LOAD_DIRECTIONS[direction][1] * (r + 34 * px)], px)]
    return <g className="mark mark-load">{paths.map((d) => <path key={d} d={d} vectorEffect="non-scaling-stroke" />)}</g>
  }
  return (
    <g className="mark">
      <circle cx={x} cy={y} r={r} vectorEffect="non-scaling-stroke" />
      {type === 'sliding'
        ? <circle cx={x} cy={y} r={Math.min(4 * px, r / 2)} className="mark-solid" vectorEffect="non-scaling-stroke" />
        : around(12).map(([dx, dy]) => (
          <path key={`${dx},${dy}`} vectorEffect="non-scaling-stroke" d={`M${x + dx * r},${y + dy * r}L${x + dx * r * 0.6},${y + dy * r * 0.6}`} />
        ))}
    </g>
  )
}
