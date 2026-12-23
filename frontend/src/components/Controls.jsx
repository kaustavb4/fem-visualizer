import { useState } from 'react'
import { DETAIL, PROBLEMS, MATERIALS, GRID_MODELS, holeStresses, meshFor, matchMaterial, materialCaveat, pointsUp, yieldPascals, reactionName } from '../problems'
import { UNIT_SYSTEMS, fmtFactor, fmtForce, fmtMass, fmtMoment, fmtStress, inputUnit } from '../units'
import { clearance, countConditions } from '../shape'
import { Group, Icon, NumberRow, QuantityRow, Row, Segmented, SliderRow, ToggleRow } from './ui'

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
  const { mode, problemType, onSelectProblem, onDraw } = props
  const isDraw = mode === 'draw'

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

      <SizeGroup {...props} />
      <HoleStressGroup {...props} />
      <MeshGroup {...props} />
      {mode !== 'crack' && props.meshData?.reactions?.length > 0 && <ReactionsGroup {...props} />}
    </aside>
  )
}

function SizeGroup({ mode, problemType, params, setParams, units, setUnits, outline, onResizeOutline, meshData, solvedParams, outdated }) {
  const isDraw = mode === 'draw'
  const set = (key) => (v) => setParams((p) => ({ ...p, [key]: v }))
  const { width: w, height: h } = params
  // A drawing's area is known before it is solved
  const area = isDraw ? outline?.area : meshData?.area
  const mass = area > 0 && area * (isDraw ? params : solvedParams).thickness * (isDraw ? params : solvedParams).density
  const inner = problemType === 'l_bracket' ? 0.8 * 0.65 * Math.min(w, h) : 0.8 * Math.min(0.375 * w, 0.7 * h)
  return (
    <Group title="Size" footer={isDraw && outline ? 'Changing the width or height stretches the outline. Holes stay round.' : undefined}>
      <label className="row">
        <span className="row-label">Units</span>
        <select value={units} onChange={(e) => setUnits(e.target.value)}>
          {UNIT_SYSTEMS.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
        </select>
      </label>
      {!isDraw && (
        <>
          <QuantityRow kind="length" label="Width" value={w} min={0.01} max={100} step={10} onChange={set('width')} />
          <QuantityRow kind="length" label="Height" value={h} min={0.01} max={100} step={10} onChange={set('height')} />
          {params.hole_diameter && (
            <QuantityRow kind="length" label="Hole diameter" value={params.hole_diameter} min={0.05 * Math.min(w, h)} max={0.9 * Math.min(w, h)}
              step={10} onChange={set('hole_diameter')} />
          )}
          {params.fillet !== undefined && mode !== 'crack' && (
            <QuantityRow kind="length" label="Inside corner" note="Radius. 0 is sharp" value={params.fillet} min={0} max={inner} step={5}
              onChange={set('fillet')} />
          )}
        </>
      )}
      {isDraw && outline && (
        <>
          <QuantityRow kind="length" label="Overall width" value={outline.w} min={0.01} max={100} step={10} onChange={(v) => onResizeOutline(v, outline.h)} />
          <QuantityRow kind="length" label="Overall height" value={outline.h} min={0.01} max={100} step={10} onChange={(v) => onResizeOutline(outline.w, v)} />
        </>
      )}
      <QuantityRow kind="length" label="Thickness" value={params.thickness} min={0.0001} max={10} step={5} onChange={set('thickness')} />
      {mass > 0 && <Row label="Mass"><span className={`row-value${outdated && !isDraw ? ' is-outdated' : ''}`}>{fmtMass(mass)}</span></Row>}
    </Group>
  )
}

function HoleStressGroup({ mode, meshData, solvedParams, outdated, loadType }) {
  // The solved model, which lags the chosen one for a moment after switching
  const problemType = meshData?.problem_type
  const s = mode === 'preset' && meshData?.holes && loadType !== 'custom' && holeStresses(problemType, meshData, solvedParams)
  if (!s) return null
  const pulled = problemType === 'plate_hole'
  const rows = [
    ['Highest on the hole’s rim', fmtStress(s.peak)],
    [pulled ? 'Average, full section' : 'Bending, full section', fmtStress(s.gross)],
    [pulled ? 'Average, beside the hole' : 'Bending, beside the hole', fmtStress(s.net)],
    ...(pulled ? [['Kt, full section', (s.peak / s.gross).toFixed(2)], ['Kt, beside the hole', (s.peak / s.net).toFixed(2)]] : []),
  ]
  return (
    <Group title="Stress around the hole" footer={pulled
      ? 'Kt is how many times higher the stress is than the average. A tiny hole in a wide plate gives 3.'
      : 'Bending values are hand formulas (M·c/I) at the hole, with and without the material it removes.'}>
      {rows.map(([label, value]) => (
        <Row key={label} label={label}><span className={`row-value${outdated ? ' is-outdated' : ''}`}>{value}</span></Row>
      ))}
    </Group>
  )
}

function FractureGroup({
  params, setParams, meshData, yieldStrength, crackElemIdx, onClearCrack,
  propSteps, propStepIdx, propComputing, propPlaying, propOutcome, propSpeed, setPropSpeed,
  onSeekStep, onRunPropagation, onStopPropagation, onReplayCrack, hasDrawing, outdated, problemType,
}) {
  const yPa = yieldPascals(yieldStrength)
  const placed = crackElemIdx !== null
  // The test looks at the stress in the middle of each block
  const factor = yPa && meshData?.max_element_vm > 0 ? yPa / meshData.max_element_vm : null
  const tooWeak = placed && !outdated && propSteps.length === 0 && !propComputing && factor > 1
  const firstDamage = params.load * factor
  const suggested = Math.sign(params.load) * Math.ceil(Math.abs(firstDamage * 1.5) / 1000) * 1000
  const step = propSteps[propStepIdx]

  let status = 'Click the part where you want the notch.'
  if (placed && !yPa) status = 'Enter a yield strength under Material to run the test.'
  else if (propComputing) status = 'Calculating…'
  else if (propOutcome) status = propOutcome
  else if (tooWeak) status = `${fmtForce(params.load)} is too small to damage the part. Damage would start at about ${fmtForce(firstDamage)}, ${fmtFactor(factor)} times more.`
  else if (placed) status = 'Ready. The load will rise from zero to the full force.'

  return (
    <Group title="Fracture test (simplified)" footer={hasDrawing ? 'This test only works on ready-made models. Your drawing is safe in the Draw tab.' : undefined}>
      <div className="fracture">
        <p role="status">{status}</p>
        {tooWeak && (
          <button type="button" className="btn"
            onClick={() => setParams((p) => ({ ...p, load: suggested }))}>
            Set the force to {fmtForce(suggested)}
          </button>
        )}
        {tooWeak && <p className="row-note">That is 1.5 times the load where damage starts, so stress will go above the yield strength on purpose. Your model in the Models tab keeps its own force.</p>}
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
        <details className="how">
          <summary>How this test works</summary>
          <p>This is a visual model, not a fracture-mechanics calculation. The notch is one missing block of the mesh. The load rises in 20 equal steps. After each step, every block whose middle is above the yield strength is removed for good, and the part is solved again.</p>
          <p>It does not use stress intensity (K) or fracture toughness, and removed blocks stand in for tearing. Results depend on the mesh, so use it to see where a part would fail first, not to find the real breaking load.</p>
          {!GRID_MODELS.includes(problemType) && <p>The part is built from square blocks here, so holes have stepped edges and inside corners are sharp.</p>}
        </details>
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

function DrawingGroup({ snapToGrid, setSnapToGrid, solved, conditions, shapePoints, onEditShape, onResetShape }) {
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
          {solved && <button type="button" className="btn" onClick={onEditShape}>Edit setup</button>}
          <button type="button" className="btn btn-destructive" onClick={onResetShape}>Start over</button>
        </div>
      )}
    </Group>
  )
}

const PX_PER_M = 120 // scale of the drawing

function HolesGroup({ shapePoints, holes, onResizeHole, onRemoveHole }) {
  return (
    <Group title="Holes" footer="The mesh is finer around holes, where stress builds up.">
      {holes.map((h, i) => (
        <div className="hole-row" key={i}>
          <QuantityRow kind="length" label={`Hole ${i + 1} diameter`} step={10} min={Math.min(0.01, (h.r * 2) / PX_PER_M)}
            max={(Math.max(h.r, clearance(shapePoints, holes, h.x, h.y, i) * 0.9) * 2) / PX_PER_M}
            value={(h.r * 2) / PX_PER_M} onChange={(d) => onResizeHole(i, (d / 2) * PX_PER_M)} />
          <button type="button" className="btn btn-icon" aria-label={`Remove hole ${i + 1}`} title="Remove hole" onClick={() => onRemoveHole(i)}>
            <Icon name="trash" size={16} />
          </button>
        </div>
      ))}
    </Group>
  )
}

const signed = (v, plus, minus) => `${fmtForce(v)} ${v > 0 ? plus : minus}`

function ReactionsGroup({ meshData, outdated }) {
  const largest = Math.max(...meshData.reactions.map((r) => Math.hypot(r.fx, r.fy)))
  const small = (v) => Math.abs(v) < largest * 1e-3
  return (
    <Group title="Support forces" footer="How hard each support pushes back on the part. Together they balance the load.">
      {meshData.reactions.map((r, i) => (
        <Row key={i} label={reactionName(r)}>
          <span className={`row-value reaction${outdated ? ' is-outdated' : ''}`}>
            {small(r.fx) && small(r.fy) && 'No force'}
            {!small(r.fy) && <span>{signed(r.fy, 'up', 'down')}</span>}
            {!small(r.fx) && <span>{signed(r.fx, 'right', 'left')}</span>}
            {Math.abs(r.moment) > largest * 1e-3 && <span>{fmtMoment(r.moment)} moment</span>}
          </span>
        </Row>
      ))}
    </Group>
  )
}

function LoadGroup({
  mode, problemType, params, setParams, loadType, onLoadType, customLoads, onClearLoads, solved, ownsLoad, skippedLoads,
  conditions, loadDirection, setLoadDirection,
}) {
  const isRect = mode !== 'draw' && GRID_MODELS.includes(problemType)
  const pullOnly = mode !== 'draw' && PROBLEMS[problemType].loadAxis === 'pull'
  const isCustom = loadType === 'custom'
  const canPlace = mode === 'preset' || (mode === 'draw' && solved)
  const options = isRect
    ? [{ id: 'point', label: 'One point' }, { id: 'distributed', label: 'Spread' }]
    : [{ id: 'point', label: mode === 'draw' ? 'Chosen places' : 'Standard' }]
  if (canPlace) options.push({ id: 'custom', label: 'Custom' })

  const setMagnitude = (n) => setParams((p) => ({ ...p, load: (pointsUp(p.load) ? 1 : -1) * n }))
  const [forceUnit] = inputUnit('force')

  return (
    <Group title="Load" footer={skippedLoads ? 'The loads you placed in Models are kept there. This test uses the force above.'
      : mode === 'draw' ? 'This force is only for your drawing. Material and thickness are shared with the other tabs.'
        : mode === 'preset' ? 'This force is for ready-made models. Your drawing has its own.'
          : ownsLoad ? 'This force is only used in the fracture test.' : 'Same force as in Models, until you change it here.'}>
      {options.length > 1 && (
        <Row>
          <Segmented label="Load type" className="segmented-fill" options={options} value={loadType} onChange={onLoadType} />
        </Row>
      )}
      {isCustom ? (
        <div className="row">
          <span className="row-note">
            {customLoads.length === 0
              ? 'Click the part near a dot to add a load.'
              : `${customLoads.length} load${customLoads.length === 1 ? '' : 's'} placed. Click a dot to edit it.`}
          </span>
          {customLoads.length > 0 && <button type="button" className="btn" onClick={onClearLoads}>Clear</button>}
        </div>
      ) : (
        <>
          <QuantityRow kind="force" label={loadType === 'distributed' ? 'Total force'
            : mode === 'draw' && countConditions(conditions, 'load') > 1 ? 'Force on each' : 'Force'} min={0} max={1e10} step={forceUnit === 'kN' ? 1 : 100}
            rule={pullOnly ? 'Enter 0 or more. This model is always pulled.' : 'Enter 0 or more. Use Direction to turn the force around.'}
            value={Math.abs(params.load)} onChange={setMagnitude} />
          {mode === 'draw' && (
            <Row label="Direction" stacked>
              <Segmented label="Load direction" className="segmented-fill" value={loadDirection} onChange={setLoadDirection}
                options={[{ id: 'down', label: 'Down' }, { id: 'up', label: 'Up' }, { id: 'left', label: 'Left' }, { id: 'right', label: 'Right' }, { id: 'into', label: 'Into', title: 'Even pressure, straight into the surface' }]} />
            </Row>
          )}
          {mode !== 'draw' && !pullOnly && (
            <Row label="Direction">
              <Segmented label="Load direction" value={pointsUp(params.load) ? 'up' : 'down'}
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
    <Group title="Material" footer={materialCaveat(params) ?? 'Yield strength is the stress at which the material bends for good.'}>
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
      <QuantityRow kind="strength" label="Yield strength" min={1e4} max={1e11} step={10} optional placeholder="None"
        value={yieldStrength === '' ? '' : yieldStrength * 1e6} onChange={(v) => setYieldStrength(v === '' ? '' : String(+(v / 1e6).toPrecision(8)))} />
      <QuantityRow kind="modulus" label="Young’s modulus" note="Stiffness" min={1e6} max={1e13} step={10}
        value={params.E} onChange={(E) => setParams((p) => ({ ...p, E }))} />
      <NumberRow label="Poisson’s ratio" note="Sideways shrink" min={0.01} max={0.499} step={0.01}
        rule="Must be above 0 and below 0.5." value={params.nu} onChange={(nu) => setParams((p) => ({ ...p, nu }))} />
      <QuantityRow kind="density" label="Density" min={1} max={50000} step={inputUnit('density')[1] > 1 ? 0.01 : 50}
        value={params.density} onChange={(density) => setParams((p) => ({ ...p, density }))} />
    </Group>
  )
}

function MeshGroup({
  mode, problemType, params, setParams, meshDensity, setMeshDensity, loadType, meshData,
  compareMode, toggleCompareMode, compareMesh, setCompareMesh, onOpenConvergence,
}) {
  const [open, setOpen] = useState(false)
  const isCustom = loadType === 'custom'
  // Models with holes or inside corners are meshed by detail, not columns and rows
  const outlined = mode === 'preset' && !GRID_MODELS.includes(problemType)
  const sizeFor = (f) => meshFor(problemType, f, !outlined)
  const active = DETAIL.find((d) => {
    const s = sizeFor(d.factor)
    return Object.keys(s).every((k) => s[k] === params[k])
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
              {(outlined ? [['Detail', 'mesh_density', 4, 40]] : [['Columns', 'nx', 1, 80], ['Rows', 'ny', 1, 40]]).map(([label, key, min, max]) => (
                <NumberRow key={key} label={label} integer min={min} max={max} value={params[key]}
                  onChange={(v) => setParams((p) => ({ ...p, [key]: v }))} />
              ))}
              {mode === 'preset' && (
                <ToggleRow label="Compare two meshes" checked={compareMode} onChange={toggleCompareMode}
                  disabled={isCustom} title={nodeNote} />
              )}
              {mode === 'preset' && compareMode
                && (outlined ? [['Second: detail', 'mesh_density', 4, 40]] : [['Second: columns', 'nx', 1, 80], ['Second: rows', 'ny', 1, 40]]).map(([label, key, min, max]) => (
                  <NumberRow key={`2${key}`} label={label} integer min={min} max={max} value={compareMesh[key]}
                    onChange={(v) => setCompareMesh((m) => ({ ...m, [key]: v }))} />
                ))}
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
