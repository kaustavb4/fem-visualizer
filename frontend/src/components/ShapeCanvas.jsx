import { useState, useRef, useEffect } from 'react'
import * as d3 from 'd3'
import { Icon } from './ui'

const SNAP_RADIUS = 14
const GRID_PX     = 24 // grid pitch at 100% zoom; the background scales with it

export default function ShapeCanvas({
  points, closed, onAddPoint, onClose, containerRef, snapEnabled, pxPerMeter,
  onUndo, onRedo, canUndo, canRedo,
}) {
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

  const resetView = () => {
    if (!svgElRef.current || !zoomBehaviorRef.current) return
    d3.select(svgElRef.current)
      .transition().duration(300)
      .call(zoomBehaviorRef.current.transform, d3.zoomIdentity)
  }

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
        className="shape-canvas"
        style={gridStyle}
        role="img"
        aria-label="Drawing area"
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => { setCursor(null); setSnapPoint(null) }}
      >
        <g transform={transform.toString()}>
          {closed ? (
            <polygon points={polyStr} className="shape-poly-closed" vectorEffect="non-scaling-stroke" />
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

          {points.map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r={4} className="shape-point" vectorEffect="non-scaling-stroke" />
          ))}

          {length > 0.01 && (
            <text className="shape-length" x={(last[0] + tip[0]) / 2} y={(last[1] + tip[1]) / 2 - 10 / transform.k}
              fontSize={13 / transform.k} strokeWidth={4 / transform.k}>
              {length.toFixed(2)} m
            </text>
          )}

          {snapEnabled && !closed && snapPoint && (
            <circle
              cx={snapPoint[0]} cy={snapPoint[1]} r={3.5}
              className="grid-snap-dot"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </g>
      </svg>

      {points.length === 0 && (
        <div className="draw-empty">
          <Icon name="pencil" size={34} />
          <h2>Draw your part</h2>
          <p>Click to place each corner. Click the first corner again to close the shape.</p>
          <p>Each grid square is {GRID_PX / pxPerMeter} m.</p>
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
