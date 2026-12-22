import { useState } from 'react'
import { PROBLEMS, MATERIALS, RECT_BEAMS, matchMaterial, yieldPascals, fmtFactor, fmtForce, fmtMass, reactionName } from '../problems'
import { clearance, countConditions } from '../shape'
import { Group, Icon, NumberRow, Row, Segmented, SliderRow, ToggleRow } from './ui'

const LAST_STEP = 20

// Small schematic of each model: gray = support, blue = load.
const THUMBS = {
  cantilever:       { part: 'M8 13h38v8H8z', support: 'M8 8v18', load: 'M44 2v8' },
  simply_supported: { part: 'M6 11h42v7H6z', support: 'M10 19l-4 7h8zM44 19l-4 7h8z', load: 'M27 1v7' },
  fixed_fixed:      { part: 'M8 13h38v8H8z', support: 'M8 8v18M46 8v18', load: 'M27 2v8' },
  plate_hole:       { part: 'M14 4h24v24H14zM26 11a5 5 0 1 0 0 10 5 5 0 0 0 0-10z', support: 'M14 3v26', load: 'M41 16h8' },
  l_bracket:        { part: 'M14 5h9v14h19v9H14z', support: 'M11 5h15', load: 'M40 8v8' },
  t_beam:           { part: 'M7 9h40v7H32v11H22V16H7z', support: 'M20 29h14', load: 'M14 1v5M27 1v5M40 1v5' },
  beam_hole:        { part: 'M8 11h38v12H8zM27 13.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7z', support: 'M8 7v20', load: 'M44 1v7' },
}

function ModelThumb({ id }) {
  const t = THUMBS[id]
  return (
    <svg viewBox="0 0 54 32" className="model-thumb" aria-hidden="true">
      <path className="thumb-part" d={t.part} fillRule="evenodd" />
      <path className="thumb-support" d={t.support} />
      <path className="thumb-load" d={t.load} />
    </svg>
  )
}

export default function Controls(props) {
  const { mode, problemType, onSelectProblem, onDraw, params, setParams } = props
  const isDraw = mode === 'draw'
  const set = (key) => (v) => setParams((p) => ({ ...p, [key]: v }))

  return (
    <aside className="sidebar" aria-label="Setup">
      {mode === 'crack' && <FractureGroup {...props} />}

      {!isDraw && (
        <Group title="Model" footer={PROBLEMS[problemType].desc}>
          <div className="model-grid">
            {Object.entries(PROBLEMS).map(([id, p]) => (
              <button key={id} type="button" className="model-tile" aria-pressed={problemType === id}
                title={p.desc} onClick={() => onSelectProblem(id)}>
                <ModelThumb id={id} />
                {p.label}
              </button>
            ))}
            <button type="button" className="model-tile model-tile-wide" onClick={onDraw}>
              <Icon name="pencil" size={24} />
              Draw your own
            </button>
          </div>
        </Group>
      )}

      {isDraw && <DrawingGroup {...props} />}
      {isDraw && props.holes.length > 0 && <HolesGroup {...props} />}

      <LoadGroup {...props} />
      <MaterialGroup {...props} />

      <Group title="Size">
        {!isDraw && (
          <>
            <NumberRow label="Width" unit="m" value={params.width} min={0.05} max={100} step={0.1} onChange={set('width')} />
            <NumberRow label="Height" unit="m" value={params.height} min={0.05} max={100} step={0.05} onChange={set('height')} />
          </>
        )}
        <NumberRow label="Thickness" unit="mm" value={+(params.thickness * 1000).toPrecision(6)} min={0.1} max={10000} step={5}
          onChange={(v) => set('thickness')(v / 1000)} />
        {props.meshData?.area > 0 && (
          <Row label="Weight"><span className="row-value">{fmtMass(props.meshData.area * params.thickness * params.density)}</span></Row>
        )}
      </Group>

      <MeshGroup {...props} />
      {mode !== 'crack' && props.meshData?.reactions?.length > 0 && <ReactionsGroup {...props} />}
    </aside>
  )
}

function FractureGroup({
  params, setParams, meshData, yieldStrength, crackElemIdx, onClearCrack,
  propSteps, propStepIdx, propComputing, propPlaying, propOutcome, propSpeed, setPropSpeed,
  onSeekStep, onRunPropagation, onStopPropagation, onReplayCrack,
}) {
  const yPa = yieldPascals(yieldStrength)
  const placed = crackElemIdx !== null
  const factor = yPa && meshData?.max_von_mises > 0 ? yPa / meshData.max_von_mises : null
  const tooWeak = placed && propSteps.length === 0 && !propComputing && factor > 1
  const step = propSteps[propStepIdx]

  let status = 'Click the part where you want the notch.'
  if (placed && !yPa) status = 'Enter a yield strength under Material to run the test.'
  else if (propComputing) status = `Calculating step ${propSteps.length + 1} of ${LAST_STEP + 1}…`
  else if (propOutcome) status = propOutcome
  else if (tooWeak) status = `This load is too small to break the part. It would take about ${fmtFactor(factor)} times more.`
  else if (placed) status = 'Ready. The load will rise from zero to the full force.'

  return (
    <Group title="Fracture test">
      <div className="fracture">
        <p role="status">{status}</p>
        {tooWeak && (
          <button type="button" className="btn"
            onClick={() => setParams((p) => ({ ...p, load: Math.round((p.load * factor * 1.5) / 1000) * 1000 }))}>
            Use a load that breaks it
          </button>
        )}
        <div className="button-row">
          <button type="button" className="btn btn-primary" disabled={propComputing || !placed || !yPa}
            onClick={propPlaying ? onStopPropagation : propSteps.length > 0 ? onReplayCrack : onRunPropagation}>
            <Icon name={propPlaying ? 'stop' : propSteps.length > 0 ? 'replay' : 'play'} size={15} />
            {propPlaying ? 'Pause' : propSteps.length > 0 ? 'Replay' : 'Run test'}
          </button>
          {placed && (
            <button type="button" className="btn" disabled={propComputing} onClick={onClearCrack}>Remove notch</button>
          )}
        </div>
      </div>
      {propSteps.length > 1 && !propComputing && (
        <>
          <SliderRow label="Applied load" valueText={`${Math.round((step?.loadFactor ?? 0) * 100)}%`}
            min={0} max={propSteps.length - 1} value={Math.max(0, propStepIdx)}
            onChange={(e) => onSeekStep(parseInt(e.target.value, 10))} />
          <Row label="Speed">
            <Segmented label="Playback speed" value={propSpeed} onChange={setPropSpeed}
              options={[{ id: 800, label: 'Slow' }, { id: 400, label: 'Normal' }, { id: 120, label: 'Fast' }]} />
          </Row>
        </>
      )}
    </Group>
  )
}

const DRAW_HELP = 'A fixed edge can’t move. A sliding edge can move along itself but not away from the support.'

function DrawingGroup({ snapToGrid, setSnapToGrid, customMeshData, conditions, shapePoints, onEditShape, onResetShape }) {
  const counts = [['Fixed', 'fixed'], ['Sliding', 'sliding'], ['Loaded', 'load']]
    .map(([label, type]) => [label, countConditions(conditions, type)]).filter(([, n]) => n > 0)
  return (
    <Group title="Drawing" footer={counts.length > 0 ? DRAW_HELP : 'Close the outline, then choose where it is held and loaded.'}>
      <ToggleRow label="Snap to grid" checked={snapToGrid} onChange={setSnapToGrid} />
      {counts.map(([label, n]) => (
        <Row key={label} label={label}><span className="row-value">{n} place{n === 1 ? '' : 's'}</span></Row>
      ))}
      {shapePoints.length > 0 && (
        <div className="row button-row">
          {customMeshData && <button type="button" className="btn" onClick={onEditShape}>Edit setup</button>}
          <button type="button" className="btn btn-destructive" onClick={onResetShape}>Start over</button>
        </div>
      )}
    </Group>
  )
}

const PX_TO_MM = 1000 / 120 // the drawing's 120 px per meter

function HolesGroup({ shapePoints, holes, onResizeHole, onRemoveHole }) {
  return (
    <Group title="Holes" footer="The mesh is finer around holes, where stress builds up.">
      {holes.map((h, i) => (
        <div className="hole-row" key={i}>
          <NumberRow label={`Hole ${i + 1} diameter`} unit="mm" step={10} min={20}
            max={Math.max(20, Math.floor(clearance(shapePoints, holes, h.x, h.y, i) * 0.9 * 2 * PX_TO_MM))}
            value={+(h.r * 2 * PX_TO_MM).toPrecision(4)} onChange={(d) => onResizeHole(i, d / 2 / PX_TO_MM)} />
          <button type="button" className="btn btn-icon" aria-label={`Remove hole ${i + 1}`} title="Remove hole" onClick={() => onRemoveHole(i)}>
            <Icon name="trash" size={16} />
          </button>
        </div>
      ))}
    </Group>
  )
}

const signed = (v, plus, minus) => `${fmtForce(v)} ${v > 0 ? plus : minus}`

function ReactionsGroup({ meshData }) {
  const largest = Math.max(...meshData.reactions.map((r) => Math.hypot(r.fx, r.fy)))
  const small = (v) => Math.abs(v) < largest * 1e-3
  return (
    <Group title="Support forces" footer="How hard each support pushes back on the part. Together they balance the load.">
      {meshData.reactions.map((r, i) => (
        <Row key={i} label={reactionName(r)}>
          <span className="row-value reaction">
            {small(r.fx) && small(r.fy) && 'No force'}
            {!small(r.fy) && <span>{signed(r.fy, 'up', 'down')}</span>}
            {!small(r.fx) && <span>{signed(r.fx, 'right', 'left')}</span>}
            {Math.abs(r.moment) > largest * 1e-3 && <span>{fmtForce(r.moment)}·m turning</span>}
          </span>
        </Row>
      ))}
    </Group>
  )
}

function LoadGroup({
  mode, problemType, params, setParams, loadType, onLoadType, customLoads, onClearLoads, customMeshData,
  conditions, loadDirection, setLoadDirection,
}) {
  const isRect = mode !== 'draw' && RECT_BEAMS.includes(problemType)
  const pullOnly = mode !== 'draw' && PROBLEMS[problemType].loadAxis === 'pull'
  const isCustom = loadType === 'custom'
  const canPlace = mode === 'preset' || (mode === 'draw' && customMeshData)
  const options = isRect
    ? [{ id: 'point', label: 'One point' }, { id: 'distributed', label: 'Spread' }]
    : [{ id: 'point', label: mode === 'draw' ? 'Chosen places' : 'Standard' }]
  if (canPlace) options.push({ id: 'custom', label: 'Custom' })

  const setMagnitude = (kN) => setParams((p) => ({ ...p, load: (p.load > 0 ? 1 : -1) * kN * 1000 }))

  return (
    <Group title="Load">
      {options.length > 1 && (
        <Row>
          <Segmented label="Load type" className="segmented-fill" options={options} value={loadType} onChange={onLoadType} />
        </Row>
      )}
      {isCustom ? (
        <div className="row">
          <span className="row-note">
            {customLoads.length === 0
              ? 'Click any dot on the part to add a load.'
              : `${customLoads.length} load${customLoads.length === 1 ? '' : 's'} placed. Click a dot to edit it.`}
          </span>
          {customLoads.length > 0 && <button type="button" className="btn" onClick={onClearLoads}>Clear</button>}
        </div>
      ) : (
        <>
          <NumberRow label={loadType === 'distributed' ? 'Total force'
            : mode === 'draw' && countConditions(conditions, 'load') > 1 ? 'Force on each' : 'Force'} unit="kN" min={0} step={1}
            value={+(Math.abs(params.load) / 1000).toPrecision(6)} onChange={setMagnitude} />
          {mode === 'draw' && (
            <Row label="Direction" stacked>
              <Segmented label="Load direction" className="segmented-fill" value={loadDirection} onChange={setLoadDirection}
                options={[{ id: 'down', label: 'Down' }, { id: 'up', label: 'Up' }, { id: 'left', label: 'Left' }, { id: 'right', label: 'Right' }, { id: 'into', label: 'Into', title: 'Even pressure, straight into the surface' }]} />
            </Row>
          )}
          {mode !== 'draw' && !pullOnly && (
            <Row label="Direction">
              <Segmented label="Load direction" value={params.load > 0 ? 'up' : 'down'}
                options={[{ id: 'down', label: 'Down' }, { id: 'up', label: 'Up' }]}
                onChange={(d) => setParams((p) => ({ ...p, load: (d === 'up' ? 1 : -1) * Math.abs(p.load) }))} />
            </Row>
          )}
        </>
      )}
      <ToggleRow label="Include its own weight" checked={params.self_weight}
        onChange={(on) => setParams((p) => ({ ...p, self_weight: on }))} />
    </Group>
  )
}

function MaterialGroup({ params, setParams, yieldStrength, setYieldStrength }) {
  const material = matchMaterial(params)
  return (
    <Group title="Material" footer={material?.label === 'Concrete'
      ? 'Concrete cracks instead of yielding, so choose your own stress limit.'
      : 'Yield strength is the stress at which the material bends for good.'}>
      <label className="row">
        <span className="row-label">Material</span>
        <select value={material?.label ?? ''}
          onChange={(e) => {
            const m = MATERIALS.find((x) => x.label === e.target.value)
            setParams((p) => ({ ...p, E: m.E, nu: m.nu, density: m.density }))
            setYieldStrength(m.yieldMPa)
          }}>
          {!material && <option value="" disabled>Custom</option>}
          {MATERIALS.map((m) => <option key={m.label}>{m.label}</option>)}
        </select>
      </label>
      <NumberRow label="Yield strength" unit="MPa" min={1} step={10} optional placeholder="None"
        value={yieldStrength} onChange={(v) => setYieldStrength(String(v))} />
      <NumberRow label="Stiffness" unit="GPa" min={0.001} step={10}
        value={+(params.E / 1e9).toPrecision(4)} onChange={(v) => setParams((p) => ({ ...p, E: v * 1e9 }))} />
      <NumberRow label="Poisson’s ratio" min={0.01} max={0.49} step={0.01}
        value={params.nu} onChange={(v) => setParams((p) => ({ ...p, nu: v }))} />
      <NumberRow label="Density" unit="kg/m³" min={1} step={50}
        value={params.density} onChange={(v) => setParams((p) => ({ ...p, density: v }))} />
    </Group>
  )
}

const DETAIL = [
  { id: 'coarse', label: 'Coarse', factor: 0.5 },
  { id: 'standard', label: 'Standard', factor: 1 },
  { id: 'fine', label: 'Fine', factor: 1.5 },
]

function MeshGroup({
  mode, problemType, params, setParams, meshDensity, setMeshDensity, loadType, meshData,
  compareMode, toggleCompareMode, compareNx, setCompareNx, compareNy, setCompareNy, onOpenConvergence,
}) {
  const [open, setOpen] = useState(false)
  const isCustom = loadType === 'custom'
  const base = PROBLEMS[problemType].defaults
  const sizeFor = (f) => ({ nx: Math.min(80, Math.round(base.nx * f)), ny: Math.min(40, Math.round(base.ny * f)) })
  const active = DETAIL.find((d) => {
    const s = sizeFor(d.factor)
    return s.nx === params.nx && s.ny === params.ny
  })?.id
  const nodeNote = isCustom ? 'Not available with custom loads' : undefined

  return (
    <Group title="Mesh" footer="A finer mesh is more accurate but slower to solve.">
      {mode === 'draw' ? (
        <SliderRow label="Detail" valueText={String(meshDensity)} min={6} max={36} value={meshDensity}
          onChange={(e) => setMeshDensity(parseInt(e.target.value, 10))} />
      ) : (
        <>
          <Row>
            <Segmented label="Mesh detail" className="segmented-fill" options={DETAIL} value={active}
              onChange={(id) => setParams((p) => ({ ...p, ...sizeFor(DETAIL.find((d) => d.id === id).factor) }))} />
          </Row>
          <button type="button" className="row row-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className="row-label">Advanced</span>
            <Icon name="chevron" size={14} />
          </button>
          {open && (
            <>
              <NumberRow label="Columns" integer min={1} max={80} step={1} value={params.nx}
                onChange={(nx) => setParams((p) => ({ ...p, nx }))} />
              <NumberRow label="Rows" integer min={1} max={40} step={1} value={params.ny}
                onChange={(ny) => setParams((p) => ({ ...p, ny }))} />
              {mode === 'preset' && (
                <ToggleRow label="Compare two meshes" checked={compareMode} onChange={toggleCompareMode}
                  disabled={isCustom} title={nodeNote} />
              )}
              {mode === 'preset' && compareMode && (
                <>
                  <NumberRow label="Second: columns" integer min={1} max={80} step={1} value={compareNx} onChange={setCompareNx} />
                  <NumberRow label="Second: rows" integer min={1} max={40} step={1} value={compareNy} onChange={setCompareNy} />
                </>
              )}
            </>
          )}
        </>
      )}
      {mode !== 'crack' && (
        <div className="row">
          <button type="button" className="btn btn-block" disabled={!meshData || isCustom} title={nodeNote}
            onClick={onOpenConvergence}>
            Check mesh accuracy…
          </button>
        </div>
      )}
    </Group>
  )
}
