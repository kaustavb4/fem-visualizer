import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import MeshViewer from './components/MeshViewer'
import Controls from './components/Controls'
import ShapeCanvas from './components/ShapeCanvas'
import { MAX_SCALE, fitScale } from './framing'
import ConvergenceModal from './components/ConvergenceModal'
import MethodSheet from './components/MethodSheet'
import WelcomeModal from './components/WelcomeModal'
import ResultsBar from './components/ResultsBar'
import { Icon, Popover, QuantityRow, Row, Segmented, SliderRow, ToggleRow } from './components/ui'
import { clearance, countConditions, defaultConditions, isHeld, removeHole, resizeShape, shapeArea, shapeBounds, splitEdge, toSolverConditions } from './shape'
import { RESULT_TYPES, resultField } from './results'
import { GRID_MODELS, PROBLEMS, matchMaterial, postJson, yieldPascals } from './problems'
import { fmtForce, fmtStress, setUnitSystem } from './units'

const SHAPE_SCALE = 120 // px per meter, used when converting drawn points to FEM coordinates
const PICK_HINTS = {
  fixed: 'Click an edge or corner to hold it still.',
  sliding: 'Click an edge to let it slide along itself, a corner to rest it on level ground, or a hole to turn on a pin.',
  load: 'Click the edges, corners or holes the load acts on.',
  hole: 'Click inside the part to cut a hole. Click a hole to remove it.',
  split: 'Click an edge to add a corner there, so you can hold or load just part of it.',
}
const NO_LOADS    = [] // one shared empty list, so clearing twice doesn't trigger another solve
const SKIP_START_KEY = 'fem_visualizer_skip_start'
const THEME_KEY   = 'fem_visualizer_theme'
const UNITS_KEY   = 'fem_visualizer_units'

// Exaggeration runs from 1 to 50,000, so its slider is logarithmic
const scaleToSlider = (v) => (Math.log(v) / Math.log(MAX_SCALE)) * 100
const sliderToScale = (t) => Math.round(MAX_SCALE ** (t / 100))

// What a click-placed load or a notch depends on: they belong to one mesh
const modelGeometry = (pt, p) => JSON.stringify([pt, p.nx, p.ny, p.mesh_density, p.width, p.height, p.hole_diameter, p.fillet])

// Follows the system appearance until the user picks one
function useTheme() {
  const [choice, setChoice] = useState(() => localStorage.getItem(THEME_KEY))
  const [system, setSystem] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e) => {
      localStorage.removeItem(THEME_KEY)
      setChoice(null)
      setSystem(e.matches ? 'dark' : 'light')
    }
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  const theme = choice ?? system
  useLayoutEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    localStorage.setItem(THEME_KEY, next)
    setChoice(next)
  }
  return [theme, toggle]
}

export default function App() {
  const [theme, toggleTheme]              = useTheme()
  const [startAtLaunch, setStartAtLaunch] = useState(() => !localStorage.getItem(SKIP_START_KEY))
  const [showWelcome, setShowWelcome]     = useState(startAtLaunch)
  const [resultType, setResultType]       = useState('vm')
  const [showReactions, setShowReactions] = useState(false)
  const [animate, setAnimate]             = useState(false)
  const [notice, setNotice]               = useState(null)
  const [colorScale, setColorScale]       = useState('auto') // 'auto' | 'yield' | 'fixed'
  const [fixedTop, setFixedTop]           = useState(null) // Pa; remembered while other scales are used
  const [showMethod, setShowMethod]       = useState(null) // null | 'method' | 'validation'
  const [showPeaks, setShowPeaks]         = useState(true)
  const [mode, setMode]                   = useState('preset') // 'preset' | 'draw' | 'crack'
  const [problemType, setProblemType]     = useState('cantilever')
  const [params, setParams]               = useState(PROBLEMS.cantilever.defaults)
  // Drawing and fracture testing have their own force, so changing it there
  // never alters the ready-made model. null follows the model's force.
  const [ownLoad, setOwnLoad]             = useState({ draw: -10000, crack: null })
  // The latest answer for each tab, with the exact request it belongs to
  const [solutions, setSolutions]         = useState({})
  const [error, setError]                 = useState(null)
  const [attempt, setAttempt]             = useState(0)
  const [units, setUnits]                 = useState(() => localStorage.getItem(UNITS_KEY) ?? 'mm')
  setUnitSystem(units)
  const [viewMode, setViewMode]           = useState('stress')
  const [chosenScales, setChosenScales]   = useState({}) // exaggeration set by hand, for each part
  const [showOriginal, setShowOriginal]   = useState(false)
  const [yieldStrength, setYieldStrength] = useState(matchMaterial(PROBLEMS.cantilever.defaults).yieldMPa)
  const [compareMode, setCompareMode]     = useState(false)
  const [compareMesh, setCompareMesh]     = useState({ nx: 8, ny: 4, mesh_density: 8 })
  const [showVectors, setShowVectors]     = useState(false)
  const [vectorDensity, setVectorDensity] = useState(2)

  // Crack propagation state
  const [crackElemIdx, setCrackElemIdx]       = useState(null)
  const [crackMeshData, setCrackMeshData]     = useState(null)
  const [crackKey, setCrackKey]               = useState(null) // request the notch was solved for
  const [crackFailedElems, setCrackFailedElems] = useState(new Set())
  const [propSteps, setPropSteps]             = useState([])
  const [propStepIdx, setPropStepIdx]         = useState(-1)
  const [propSpeed, setPropSpeed]             = useState(400)
  const [propComputing, setPropComputing]     = useState(false)
  const [propPlaying, setPropPlaying]         = useState(false)
  const [propOutcome, setPropOutcome]         = useState(null)
  const propAnimRef    = useRef(null)
  const crackRunRef    = useRef(0) // bumped to abandon an in-flight run
  const propSpeedRef   = useRef(400)

  // How each tab is loaded. Custom loads are { node, fx, fy } on one mesh, so
  // models and drawings keep their own.
  const [loadSetup, setLoadSetup] = useState({
    preset: { type: 'point', custom: NO_LOADS }, draw: { type: 'point', custom: NO_LOADS },
  })
  const loadOwner = mode === 'draw' ? 'draw' : 'preset'
  const loadType  = mode === 'crack' && loadSetup.preset.type === 'custom' ? 'point' : loadSetup[loadOwner].type
  const customLoads = loadSetup[loadOwner].custom
  const patchLoads = (owner, patch) => setLoadSetup((l) => ({ ...l, [owner]: { ...l[owner], ...patch } }))
  const setCustomLoads = (custom) => patchLoads(loadOwner, { custom })

  const [showConvergence, setShowConvergence] = useState(false)

  // Draw Shape mode state
  const [shapePoints, setShapePoints]     = useState([])
  const [shapeClosed, setShapeClosed]     = useState(false)
  const [conditions, setConditions]       = useState({}) // supports and loads, see shape.js
  const [holes, setHoles]                 = useState([]) // { x, y, r } in canvas pixels
  const [pickTool, setPickTool]           = useState('fixed')
  const [loadDirection, setLoadDirection] = useState('down')
  const [analyzed, setAnalyzed]           = useState(false) // Analyze was pressed for this outline
  const [meshDensity, setMeshDensity]     = useState(16)
  const [snapToGrid, setSnapToGrid]       = useState(true)
  const [canvasHeightPx, setCanvasHeightPx] = useState(null)
  const canvasRef = useRef(null)

  // Undo/redo history for shape drawing — each entry is a {points, closed}
  // snapshot taken just before a point is added or the shape is closed.
  const [shapeHistory, setShapeHistory]   = useState([])
  const [shapeFuture, setShapeFuture]     = useState([])

  const fileInputRef     = useRef(null)
  const geometryRef      = useRef({}) // see useEffect below
  const meshViewerRef    = useRef(null)

  const isDraw = mode === 'draw'
  const activeParams = useMemo(() => (mode === 'preset' || ownLoad[mode] === null ? params : { ...params, load: ownLoad[mode] }),
    [mode, params, ownLoad])
  const setActiveParams = (update) => {
    const next = update(activeParams)
    if (mode !== 'preset' && !Object.is(next.load, activeParams.load)) setOwnLoad((o) => ({ ...o, [mode]: next.load }))
    setParams(mode === 'preset' ? next : { ...next, load: params.load })
  }

  // Everything the solver needs about the drawing, apart from mesh density
  const shapeBody = () => ({
    points: shapePoints.map(([x, y]) => [x / SHAPE_SCALE, (canvasHeightPx - y) / SHAPE_SCALE]),
    holes: holes.map(({ x, y, r }) => [x / SHAPE_SCALE, (canvasHeightPx - y) / SHAPE_SCALE, r / SHAPE_SCALE]),
    E: params.E,
    nu: params.nu,
    thickness: params.thickness,
    density: params.density,
    self_weight: params.self_weight,
    ...toSolverConditions(conditions, Math.abs(activeParams.load), loadDirection),
  })

  // The request that matches what is on screen right now. An answer is current
  // only if it came from this exact request; anything else is shown as outdated.
  const customPayload = loadType === 'custom' ? customLoads.map(({ node, fx, fy }) => ({ node, fx, fy })) : undefined
  const waiting = loadType === 'custom' && customLoads.length === 0
  const comparing = compareMode && mode === 'preset' && loadType !== 'custom'
  const modelBody = { ...activeParams, problem_type: problemType, load_type: loadType, custom_loads: customPayload }
  const request = isDraw
    ? (analyzed ? { path: '/solve_custom', body: { ...shapeBody(), mesh_density: meshDensity, custom_loads: customPayload } } : null)
    : mode === 'crack' ? { path: '/solve_crack_step', body: { ...modelBody, excluded_elements: [] } }
      : { path: '/solve', body: modelBody, second: comparing ? { ...modelBody, ...compareMesh } : null }
  const requestKey = request && JSON.stringify(request)
  const solution   = isDraw && !analyzed ? null : solutions[mode]
  const baseMesh   = solution?.data ?? null
  // Exaggerated so the part bends by a tenth of its height, worked out from this
  // part's own answer, so the same setup always looks the same
  const partKey  = `${mode}|${baseMesh?.problem_type}`
  const autoScale = useMemo(() => fitScale(baseMesh), [baseMesh])
  const dispScale = chosenScales[partKey] ?? autoScale
  const outdated   = !!solution && (solution.key !== requestKey
    || (mode === 'crack' && crackElemIdx !== null && crackKey !== requestKey))

  // Solve shortly after any edit. A newer edit cancels the one before it, and
  // coming back to a tab whose inputs haven't changed needs no new solve.
  useEffect(() => {
    setError(null)
    if (!request || waiting || solutions[mode]?.key === requestKey) return
    const abort = new AbortController()
    const run = async () => {
      try {
        const [data, data2] = await Promise.all([request.body, request.second]
          .map((body) => body && postJson(request.path, body, abort.signal)))
        setSolutions((all) => ({ ...all, [mode]: { key: requestKey, data, data2, params: activeParams } }))
      } catch (e) {
        if (abort.signal.aborted) return
        setError(e.message)
        // Nothing to show yet, so go back to the drawing
        if (isDraw && !solutions.draw) setAnalyzed(false)
      }
    }
    const t = setTimeout(run, solutions[mode] ? 120 : 0)
    return () => { clearTimeout(t); abort.abort() }
  }, [mode, requestKey, waiting, attempt])

  const switchProblem = (pt) => {
    if (pt === problemType) return
    clearCrack()
    setChosenScales({})
    setProblemType(pt)
    patchLoads('preset', { type: 'point', custom: NO_LOADS })
    setOwnLoad((o) => ({ ...o, crack: null }))
    // Switching models keeps the chosen material
    const { E, nu, density, thickness, self_weight } = params
    setParams({ ...PROBLEMS[pt].defaults, E, nu, density, thickness, self_weight })
  }

  const toggleCompareMode = () => {
    if (!compareMode) {
      setCompareMesh({
        nx: Math.max(1, Math.floor(params.nx / 2)), ny: Math.max(1, Math.floor(params.ny / 2)),
        mesh_density: Math.max(4, Math.floor((params.mesh_density ?? 16) / 2)),
      })
    }
    setCompareMode((prev) => !prev)
  }

  // Placed loads and a notch are tied to one mesh. When it changes they have to
  // go, and the person is told. Opening a project empties the ref first, so its
  // own loads are kept.
  const geometry = {
    model: modelGeometry(problemType, params),
    draw: JSON.stringify([shapePoints, holes, meshDensity]),
  }
  useEffect(() => {
    const seen = geometryRef.current
    geometryRef.current = geometry
    const changed = (k) => seen[k] !== undefined && seen[k] !== geometry[k]
    const lost = []
    if (changed('model') && loadSetup.preset.custom.length) { patchLoads('preset', { custom: NO_LOADS }); lost.push('loads you placed') }
    if (changed('draw') && loadSetup.draw.custom.length) { patchLoads('draw', { custom: NO_LOADS }); lost.push('loads you placed') }
    if (changed('model') && crackElemIdx !== null) { clearCrack(); lost.push('notch') }
    if (lost.length) setNotice(`The part’s mesh changed, so the ${lost.join(' and the ')} had to be removed. Place ${lost.join() === 'notch' ? 'it' : 'them'} again.`)
  }, [geometry.model, geometry.draw])

  const changeLoadType = (type) => {
    if (type === 'custom') setCompareMode(false)
    patchLoads(loadOwner, type === 'custom' ? { type } : { type, custom: NO_LOADS })
  }

  // Back from a drawn part's results to its outline
  const leaveResults = () => {
    setAnalyzed(false)
    setSolutions(({ draw, ...rest }) => rest)
    patchLoads('draw', { type: 'point', custom: NO_LOADS })
  }

  const resetShape = () => {
    setShapePoints([])
    setShapeClosed(false)
    setConditions({})
    setHoles([])
    setPickTool('fixed')
    leaveResults()
    setCanvasHeightPx(null)
    setShapeHistory([])
    setShapeFuture([])
  }

  // ── Draw Shape undo/redo ──────────────────────────────────────────
  // Each point placed or shape-close action records a {points, closed}
  // snapshot of the *previous* state so it can be restored later.
  const pushShapeHistory = () => {
    setShapeHistory((h) => [...h, { points: shapePoints, closed: shapeClosed, conditions, holes }])
    setShapeFuture([])
  }

  const addShapePoint = (pt) => {
    pushShapeHistory()
    setShapePoints((pts) => [...pts, pt])
  }

  const closeShape = () => {
    pushShapeHistory()
    setShapeClosed(true)
    setConditions(defaultConditions(shapePoints))
  }

  // Clicking a place with the tool it already has clears it
  const pickPlace = (key) => {
    pushShapeHistory()
    setConditions(({ [key]: current, ...rest }) => (current === pickTool ? rest : { ...rest, [key]: pickTool }))
  }

  const splitShapeEdge = (index, point) => {
    pushShapeHistory()
    const next = splitEdge(shapePoints, conditions, index, point)
    setShapePoints(next.points)
    setConditions(next.conditions)
  }

  // New holes are 200 mm across, or smaller where there is less room
  const addHole = ([x, y]) => {
    const r = Math.min(0.1 * SHAPE_SCALE, clearance(shapePoints, holes, x, y) * 0.6)
    if (r < 0.01 * SHAPE_SCALE) return
    pushShapeHistory()
    setHoles([...holes, { x, y, r }])
  }

  const deleteHole = (index) => {
    pushShapeHistory()
    const next = removeHole(holes, conditions, index)
    setHoles(next.holes)
    setConditions(next.conditions)
  }

  const resizeHole = (index, r) => setHoles((hs) => hs.map((h, i) => (i === index ? { ...h, r } : h)))

  const resizeOutline = (w, h) => {
    const next = resizeShape(shapePoints, holes, w * SHAPE_SCALE, h * SHAPE_SCALE)
    pushShapeHistory()
    setShapePoints(next.points)
    setHoles(next.holes)
  }

  const analyze = () => {
    if (canvasHeightPx == null) setCanvasHeightPx(canvasRef.current.clientHeight)
    setAnalyzed(true)
  }

  const undoShapePoint = () => {
    if (shapeHistory.length === 0) return
    const prev = shapeHistory[shapeHistory.length - 1]
    setShapeHistory((h) => h.slice(0, -1))
    setShapeFuture((f) => [{ points: shapePoints, closed: shapeClosed, conditions, holes }, ...f])
    setShapePoints(prev.points)
    setShapeClosed(prev.closed)
    setConditions(prev.conditions)
    setHoles(prev.holes)
  }

  const redoShapePoint = () => {
    if (shapeFuture.length === 0) return
    const next = shapeFuture[0]
    setShapeFuture((f) => f.slice(1))
    setShapeHistory((h) => [...h, { points: shapePoints, closed: shapeClosed, conditions, holes }])
    setShapePoints(next.points)
    setShapeClosed(next.closed)
    setConditions(next.conditions)
    setHoles(next.holes)
  }

  useEffect(() => { propSpeedRef.current = propSpeed }, [propSpeed])

  const clearCrack = () => {
    if (propAnimRef.current) clearTimeout(propAnimRef.current)
    crackRunRef.current++
    setPropOutcome(null)
    setCrackElemIdx(null)
    setCrackMeshData(null)
    setCrackKey(null)
    setCrackFailedElems(new Set())
    setPropSteps([])
    setPropStepIdx(-1)
    setPropPlaying(false)
    setPropComputing(false)
  }

  // Each tab keeps its own part, loads, notch and results
  const switchMode = (m) => {
    if (m === mode) return
    if (propPlaying) seekStep(propSteps.length - 1)
    setMode(m)
    if (m === 'crack') setViewMode('stress')
  }

  const handleCrackPlace = async (elemIdx) => {
    clearCrack()
    const run = crackRunRef.current
    setCrackElemIdx(elemIdx)
    setCrackFailedElems(new Set([elemIdx]))
    try {
      const data = await postJson('/solve_crack_step', { ...modelBody, excluded_elements: [elemIdx] })
      if (run !== crackRunRef.current) return
      if (data.collapsed) setNotice('A notch here cuts the part loose from its support or load. Place it somewhere else.')
      else setCrackMeshData(data)
      setCrackKey(requestKey)
    } catch (e) {
      if (run === crackRunRef.current) setError(e.message)
    }
  }

  // Changing the load or material makes a finished test out of date: keep the
  // notch, drop the old result. (A new mesh clears the notch itself.)
  const testKey = `${requestKey}|${yieldStrength}`
  const testKeyRef = useRef(testKey)
  useEffect(() => {
    if (mode !== 'crack' || testKeyRef.current === testKey) return
    const t = setTimeout(() => {
      testKeyRef.current = testKey
      if (crackElemIdx !== null) handleCrackPlace(crackElemIdx)
    }, 120)
    return () => clearTimeout(t)
  }, [mode, testKey])

  const startPropAnimation = (steps) => {
    setPropPlaying(true)
    let idx = 0
    const tick = () => {
      if (idx >= steps.length) { setPropPlaying(false); return }
      const step = steps[idx]
      setCrackMeshData(step.meshData)
      setCrackFailedElems(step.failedElems)
      setPropStepIdx(idx)
      idx++
      propAnimRef.current = setTimeout(tick, propSpeedRef.current)
    }
    propAnimRef.current = setTimeout(tick, propSpeedRef.current)
  }

  const seekStep = (idx) => {
    stopPropagation()
    const step = propSteps[idx]
    setCrackMeshData(step.meshData)
    setCrackFailedElems(step.failedElems)
    setPropStepIdx(idx)
  }

  const stopPropagation = () => {
    if (propAnimRef.current) clearTimeout(propAnimRef.current)
    setPropPlaying(false)
  }

  const replayCrack = () => {
    if (propSteps.length === 0) return
    if (propAnimRef.current) clearTimeout(propAnimRef.current)
    startPropAnimation(propSteps)
  }

  const runPropagation = async () => {
    const yPa = yieldPascals(yieldStrength)
    if (!baseMesh || crackElemIdx === null || !yPa) return
    if (propAnimRef.current) clearTimeout(propAnimRef.current)
    const run = ++crackRunRef.current
    setPropComputing(true)
    setPropOutcome(null)
    setPropSteps([])
    setPropStepIdx(-1)
    setPropPlaying(false)
    setError(null)

    let test
    try {
      test = await postJson('/run_crack_test', { ...modelBody, notch: crackElemIdx, yield_strength: yPa })
    } catch (e) {
      if (run !== crackRunRef.current) return
      setError(e.message)
      setPropComputing(false)
      return
    }
    if (run !== crackRunRef.current) return
    const pct = (f) => `${Math.round(f * 100)}% of the load (${fmtForce(activeParams.load * f)})`
    const collected = test.steps.map((step) => ({
      loadFactor: step.load_factor, failedElems: new Set(step.failed), meshData: { ...test.base, ...step.data },
    }))
    const firstCrack = collected.find((c) => c.failedElems.size > 1)?.loadFactor ?? null
    const brokeAt = test.broke_at
    setPropSteps(collected)

    setPropComputing(false)
    setPropOutcome(
      brokeAt !== null ? `The part broke apart at ${pct(brokeAt)}.`
        : firstCrack !== null ? `The damage started spreading at ${pct(firstCrack)}, but the part held together.`
          : 'The damage did not spread. The part held the full load.',
    )
    if (collected.length > 0) startPropAnimation(collected)
  }

  const displayMeshData = mode === 'crack' && baseMesh ? (crackMeshData || baseMesh) : baseMesh

  // ── Save / Load project ──────────────────────────────────────────
  const handleSaveProject = () => {
    const project = {
      version: 1,
      mode,
      problemType,
      params,
      shapePoints,
      shapeClosed,
      conditions,
      holes,
      loadDirection,
      canvasHeightPx,
      meshDensity,
      loadSetup,
      ownLoad,
      crackElemIdx,
      yieldStrength,
      snapToGrid,
    }
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `fem-project-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1500)
  }

  const handleLoadProject = (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      try {
        const p = JSON.parse(ev.target.result)
        if (p.version !== 1) throw new Error('unsupported')
        // Files from before thickness could be set were solved 1 m thick
        const nextParams = {
          thickness: 1,
          density: matchMaterial(p.params ?? params)?.density ?? 7850,
          self_weight: false,
          ...(p.params ?? params),
        }
        const owner = p.mode === 'draw' ? 'draw' : 'preset'
        const pt = PROBLEMS[p.problemType] ? p.problemType : problemType
        // Older files had these models' hole and sharp corners built in
        if (!GRID_MODELS.includes(pt)) {
          const base = PROBLEMS[pt].defaults
          nextParams.mesh_density ??= base.mesh_density
          if (base.hole_diameter) nextParams.hole_diameter ??= Math.min(nextParams.width, nextParams.height) * (pt === 'plate_hole' ? 0.44 : 0.56)
          else nextParams.fillet ??= 0
        }
        // Loads placed in older files belong to a mesh that no longer exists
        const oldLoads = p.customLoads?.length && (owner === 'draw' || GRID_MODELS.includes(pt)) ? p.customLoads : NO_LOADS
        const nextSetup = p.loadSetup ?? {
          preset: { type: 'point', custom: NO_LOADS }, draw: { type: 'point', custom: NO_LOADS },
          [owner]: { type: p.loadType === 'custom' && !oldLoads.length ? 'point' : p.loadType ?? 'point', custom: oldLoads },
        }
        geometryRef.current = {}
        testKeyRef.current = null
        clearCrack()
        setCompareMode(false)
        setNotice(null)
        if (p.mode)                               setMode(p.mode)
        setProblemType(pt)
        setParams(nextParams)
        setOwnLoad(p.ownLoad ?? { draw: -Math.abs(nextParams.load), crack: null })
        setLoadSetup(nextSetup)
        setSolutions({})
        setChosenScales({})
        setAnalyzed(false)
        if (p.crackElemIdx != null) { setCrackElemIdx(p.crackElemIdx); setCrackFailedElems(new Set([p.crackElemIdx])) }
        if (Array.isArray(p.shapePoints))         setShapePoints(p.shapePoints)
        if (typeof p.shapeClosed === 'boolean')   setShapeClosed(p.shapeClosed)
        setHoles(p.holes ?? [])
        // Files saved before supports could be chosen get the usual ones
        setConditions(p.conditions ?? (p.shapeClosed ? defaultConditions(p.shapePoints) : {}))
        setLoadDirection(p.loadDirection ?? (nextParams.load > 0 ? 'up' : 'down'))
        if (p.canvasHeightPx != null)             setCanvasHeightPx(p.canvasHeightPx)
        if (p.meshDensity != null)                setMeshDensity(p.meshDensity)
        if (p.yieldStrength !== undefined)        setYieldStrength(p.yieldStrength)
        if (typeof p.snapToGrid === 'boolean')    setSnapToGrid(p.snapToGrid)
        setShapeHistory([])
        setShapeFuture([])
      } catch {
        setNotice('That file isn’t a FEM Visualizer project.')
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  // During playback the load label shows the force at that step
  const stepFactor = propSteps[propStepIdx]?.loadFactor ?? 1
  const crackParams = useMemo(() => ({ ...solution?.params, load: (solution?.params.load ?? 0) * stepFactor }), [solution, stepFactor])

  const drawing    = isDraw && !solution
  const analyzing  = drawing && analyzed
  const missing    = !shapeClosed ? null
    : !countConditions(conditions, 'fixed') && !countConditions(conditions, 'sliding') ? 'Hold the part somewhere first.'
      : !isHeld(shapePoints, holes, conditions) ? 'The part can still slide or spin. Add another support.'
        : !countConditions(conditions, 'load') && !params.self_weight ? 'Choose where the load acts.'
          : null
  const problem    = error
  const retry      = () => { if (isDraw) setAnalyzed(true); setAttempt((n) => n + 1) }

  // Both halves of a comparison share one color scale
  const yieldPa  = yieldPascals(yieldStrength)
  const isStress = resultType !== 'disp' || mode === 'crack'
  const scaleTop = !baseMesh ? null
    : isStress && mode === 'crack' && propSteps.length > 0 ? yieldPa
      : isStress && colorScale === 'yield' && yieldPa ? yieldPa
        : isStress && colorScale === 'fixed' ? fixedTop
          : comparing && solution.data2 ? Math.max(...[baseMesh, solution.data2].map((m) => resultField(m, resultType).hi)) : null

  const shownTop = baseMesh && (scaleTop ?? (resultField(baseMesh, resultType === 'disp' ? 'vm' : resultType).hi))

  // Size and mass of the drawing, known before anything is solved
  const outline = useMemo(() => {
    if (shapePoints.length < 3) return null
    const b = shapeBounds(shapePoints)
    return { w: b.w / SHAPE_SCALE, h: b.h / SHAPE_SCALE, area: shapeArea(shapePoints, holes) / SHAPE_SCALE ** 2 }
  }, [shapePoints, holes])

  const viewerProps = {
    viewMode, dispScale, params: solution?.params, yieldStrength, units, scaleTop, theme, showPeaks, showVectors, vectorDensity,
    showOriginal, resultType, showReactions, animate: animate && ['stress', 'deformed'].includes(viewMode),
  }

  const changeStartAtLaunch = (on) => {
    if (on) localStorage.removeItem(SKIP_START_KEY)
    else localStorage.setItem(SKIP_START_KEY, '1')
    setStartAtLaunch(on)
  }

  const chooseStart = (choice) => {
    setShowWelcome(false)
    if (choice === 'open') fileInputRef.current?.click()
    else switchMode({ models: 'preset', draw: 'draw', crack: 'crack' }[choice])
  }

  const exportFile = async (kind) => {
    try {
      await meshViewerRef.current[kind]()
    } catch (e) {
      setNotice(e.message)
    }
  }

  return (
    <div className="app">
      <header className="toolbar">
        <h1><Icon name="cube" size={20} /><span>FEM Visualizer</span></h1>

        <Segmented label="Workspace" className="mode-switch" value={mode} onChange={switchMode}
          options={[
            { id: 'preset', label: 'Models' },
            { id: 'draw', label: 'Draw' },
            { id: 'crack', label: 'Fracture' },
          ]} />

        <div className="toolbar-actions">
          {[
            ['open', 'Open', 'Open a saved project', () => fileInputRef.current?.click()],
            ['save', 'Save', 'Save this project to a file', handleSaveProject],
            [theme === 'dark' ? 'sun' : 'moon', theme === 'dark' ? 'Light' : 'Dark', theme === 'dark' ? 'Use light appearance' : 'Use dark appearance', toggleTheme],
            ['home', 'Start', 'Show the start screen', () => setShowWelcome(true)],
            ['book', 'Method', 'How it works, and how accurate it is', () => setShowMethod('method')],
          ].map(([icon, text, title, onClick]) => (
            <button key={text} className="btn btn-tool" onClick={onClick} title={title}>
              <Icon name={icon} size={16} /><span className="btn-text">{text}</span>
            </button>
          ))}
          <Popover label="Export" className="btn" button={<><Icon name="share" size={16} /><span className="btn-text">Export</span></>}>
            {(close) => (
              <div className="menu">
                <button disabled={!displayMeshData} onClick={() => { close(); exportFile('exportPng') }}>Image (PNG)</button>
                <button disabled={!displayMeshData} onClick={() => { close(); exportFile('exportReport') }}>Report (PDF)</button>
              </div>
            )}
          </Popover>
          <input ref={fileInputRef} type="file" accept=".json" hidden onChange={handleLoadProject} />
        </div>
      </header>

      <div className="workspace">
        <main className="stage">
          {drawing && (
            <div className="viewbar">
              {shapeClosed ? (
                <Segmented label="What to place" value={pickTool} onChange={setPickTool}
                  options={[
                    { id: 'fixed', label: 'Fixed', title: 'Cannot move at all, like a welded or bolted face' },
                    { id: 'sliding', label: 'Sliding', title: 'Can slide along the surface but not through it' },
                    { id: 'load', label: 'Load', title: 'Where the force is applied' },
                    { id: 'hole', label: 'Hole', title: 'Cut a round hole' },
                    { id: 'split', label: 'Split edge', title: 'Add a corner to hold or load only part of an edge' },
                  ]} />
              ) : <strong className="viewbar-title">Draw the outline</strong>}
            </div>
          )}

          {!drawing && (
            <div className="viewbar">
              <Segmented label="View" value={viewMode}
                onChange={(m) => { setViewMode(m); if (m !== 'deformed') setShowOriginal(false) }}
                options={[
                  { id: 'stress', label: 'Stress', title: 'Where the material is working hardest' },
                  { id: 'deformed', label: 'Shape', title: 'How the part bends, next to its original outline' },
                  { id: 'safety', label: 'Safety', title: 'How far each area is from yielding' },
                  { id: 'undeformed', label: 'Mesh', title: 'The elements used in the calculation' },
                ]} />
              {['stress', 'deformed'].includes(viewMode) && mode !== 'crack' && (
                <select aria-label="Result to show" value={resultType} onChange={(e) => setResultType(e.target.value)}
                  title={RESULT_TYPES.find((t) => t.id === resultType).title}>
                  {RESULT_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              )}
              {waiting ? <span className="busy">Click the part to add a load</span>
                : outdated && (problem ? <span className="busy">Out of date</span>
                  : <span className="busy" role="status"><span className="spinner" />Updating</span>)}
              <div className="viewbar-actions">
                {['stress', 'deformed'].includes(viewMode) && mode !== 'crack' && (
                  <button className="btn btn-icon" aria-pressed={animate} onClick={() => setAnimate(!animate)}
                    aria-label={animate ? 'Stop animation' : 'Animate bending'} title={animate ? 'Stop animation' : 'Animate bending'}>
                    <Icon name={animate ? 'stop' : 'play'} />
                  </button>
                )}
                <button className="btn btn-icon" onClick={() => meshViewerRef.current?.resetView()} aria-label="Zoom to fit" title="Zoom to fit">
                  <Icon name="fit" />
                </button>
                <Popover label="Display options" className="btn" keepOpenIn=".viewbar" button={<><Icon name="options" size={16} /><span className="btn-text">Display</span></>}>
                  <SliderRow label="Exaggerate movement" valueText={`×${dispScale.toLocaleString('en-US')}`}
                    min={0} max={100} step={0.5} value={scaleToSlider(dispScale)}
                    onChange={(e) => setChosenScales((c) => ({ ...c, [partKey]: sliderToScale(parseFloat(e.target.value)) }))} />
                  {chosenScales[partKey] !== undefined && (
                    <Row><button type="button" className="btn btn-block" onClick={() => setChosenScales(({ [partKey]: gone, ...rest }) => rest)}>Use automatic (×{autoScale.toLocaleString('en-US')})</button></Row>
                  )}
                  <ToggleRow label="Peak labels" checked={showPeaks} onChange={setShowPeaks} />
                  {mode !== 'crack' && (
                    <>
                      <ToggleRow label="Support forces" checked={showReactions} onChange={setShowReactions} />
                      <Row label="Top of the color scale" stacked>
                        <Segmented label="Top of the color scale" className="segmented-fill" value={colorScale} onChange={(id) => {
                          // Locks the scale on screen the first time, then remembers it
                          if (id === 'fixed' && fixedTop === null) setFixedTop(shownTop)
                          setColorScale(id)
                        }} options={[
                          { id: 'auto', label: 'Peak', title: 'Colors stretch to the highest stress of this result' },
                          { id: 'yield', label: 'Yield', title: 'The top color is exactly the yield strength', disabled: !yieldPa },
                          { id: 'fixed', label: 'Locked', title: 'Keeps the scale now on screen while you change the part, so colors can be compared' },
                        ]} />
                      </Row>
                      {colorScale === 'fixed' && <QuantityRow kind="strength" label="Locked at" value={fixedTop} min={1} max={1e12} onChange={setFixedTop} />}
                      {colorScale === 'fixed' && baseMesh.max_von_mises > 0 && fixedTop !== baseMesh.max_von_mises && (
                        <Row><button type="button" className="btn btn-block" onClick={() => setFixedTop(baseMesh.max_von_mises)}>Lock at the current peak ({fmtStress(baseMesh.max_von_mises)})</button></Row>
                      )}
                      <ToggleRow label="Stress direction arrows" checked={showVectors} onChange={setShowVectors} />
                      {showVectors && (
                        <SliderRow label="Arrow spacing" valueText={vectorDensity === 1 ? 'Every element' : `1 in ${vectorDensity}`}
                          min={1} max={5} value={vectorDensity} onChange={(e) => setVectorDensity(parseInt(e.target.value, 10))} />
                      )}
                      <ToggleRow label="Show original shape only" checked={showOriginal} onChange={setShowOriginal}
                        disabled={viewMode !== 'deformed'} title="Available in the Shape view" />
                    </>
                  )}
                </Popover>
              </div>
            </div>
          )}

          {(problem || notice) && (
            <div className="banner" role="alert">
              <Icon name="warn" />
              <span>{problem || notice}</span>
              {problem
                ? <button className="btn" onClick={retry}>Try again</button>
                : <button className="btn" onClick={() => setNotice(null)}>OK</button>}
            </div>
          )}

          <div className={`canvas${comparing ? ' canvas-compare' : ''}${outdated && !waiting ? ' is-outdated' : ''}`}>
            {drawing && (
              <div className="shape-canvas-wrap" ref={canvasRef}>
                <ShapeCanvas
                  points={shapePoints}
                  closed={shapeClosed}
                  onAddPoint={addShapePoint}
                  onClose={closeShape}
                  containerRef={canvasRef}
                  snapEnabled={snapToGrid}
                  pxPerMeter={SHAPE_SCALE}
                  onUndo={undoShapePoint}
                  onRedo={redoShapePoint}
                  canUndo={shapeHistory.length > 0}
                  canRedo={shapeFuture.length > 0}
                  conditions={conditions}
                  tool={pickTool}
                  loadDirection={loadDirection}
                  onPick={pickPlace}
                  onSplit={splitShapeEdge}
                  holes={holes}
                  onAddHole={addHole}
                  onRemoveHole={deleteHole}
                />
                {shapePoints.length > 0 && (
                  <div className="draw-bar">
                    <span role="status">
                      {shapeClosed ? (missing ?? PICK_HINTS[pickTool])
                        : shapePoints.length < 3 ? 'Keep clicking to add corners.'
                          : 'Click the first corner to finish.'}
                    </span>
                    <button className="btn btn-primary" disabled={analyzing || shapePoints.length < 3 || missing !== null}
                      onClick={shapeClosed ? analyze : closeShape}>
                      {!shapeClosed ? 'Close shape' : analyzing ? 'Analyzing…' : 'Analyze'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {!drawing && !displayMeshData && !problem && (
              <div className="state"><span className="spinner" /><p>Solving…</p></div>
            )}

            {mode === 'preset' && baseMesh && (
              <div className="canvas-pane">
                {comparing && <span className="pane-label">Your mesh</span>}
                <MeshViewer ref={meshViewerRef} meshData={baseMesh} {...viewerProps} compact={comparing}
                  loadType={loadType} customLoads={customLoads} setCustomLoads={setCustomLoads} />
              </div>
            )}
            {comparing && solution?.data2 && (
              <div className="canvas-pane">
                <span className="pane-label">Second mesh</span>
                <MeshViewer meshData={solution.data2} {...viewerProps} compact />
              </div>
            )}

            {mode === 'crack' && baseMesh && (
              <div className="canvas-pane">
                <MeshViewer ref={meshViewerRef} meshData={displayMeshData} {...viewerProps} params={crackParams}
                  showVectors={false} showOriginal={false} loadType={loadType} crackMode
                  crackPlacementActive={!propComputing && !propPlaying}
                  crackElemIdx={crackElemIdx} crackFailedElems={crackFailedElems} onCrackPlace={handleCrackPlace} />
              </div>
            )}

            {isDraw && baseMesh && (
              <div className="canvas-pane">
                <MeshViewer ref={meshViewerRef} meshData={baseMesh} {...viewerProps}
                  loadType={loadType} customLoads={customLoads} setCustomLoads={setCustomLoads} />
              </div>
            )}
          </div>

          {!drawing && displayMeshData && <ResultsBar meshData={displayMeshData} params={solution.params} loadType={loadType} yieldStrength={yieldStrength} crackMode={mode === 'crack'}
            outdated={outdated} onExplain={() => setShowMethod('method')} />}
        </main>

        <Controls
          mode={mode}
          problemType={problemType} onSelectProblem={switchProblem} onDraw={() => switchMode('draw')}
          params={activeParams} setParams={setActiveParams} ownsLoad={mode === 'crack' && ownLoad.crack !== null}
          units={units} setUnits={(u) => { localStorage.setItem(UNITS_KEY, u); setUnits(u) }}
          outline={outline} onResizeOutline={resizeOutline} hasDrawing={shapePoints.length > 0} skippedLoads={mode === 'crack' && loadSetup.preset.type === 'custom'}
          loadType={loadType} onLoadType={changeLoadType}
          customLoads={customLoads} onClearLoads={() => changeLoadType('point')}
          yieldStrength={yieldStrength} setYieldStrength={setYieldStrength}
          meshData={displayMeshData} solvedParams={solution?.params} outdated={outdated} solved={isDraw && !!solution}
          compareMode={compareMode} toggleCompareMode={toggleCompareMode}
          compareMesh={compareMesh} setCompareMesh={setCompareMesh}
          meshDensity={meshDensity} setMeshDensity={setMeshDensity}
          snapToGrid={snapToGrid} setSnapToGrid={setSnapToGrid}
          shapePoints={shapePoints} onEditShape={leaveResults}
          holes={shapeClosed ? holes : []} onResizeHole={resizeHole} onRemoveHole={deleteHole}
          conditions={shapeClosed ? conditions : {}} loadDirection={loadDirection} setLoadDirection={setLoadDirection} onResetShape={resetShape}
          onOpenConvergence={() => setShowConvergence(true)}
          crackElemIdx={crackElemIdx} onClearCrack={clearCrack}
          propSteps={propSteps} propStepIdx={propStepIdx}
          propComputing={propComputing} propPlaying={propPlaying} propOutcome={propOutcome}
          propSpeed={propSpeed} setPropSpeed={setPropSpeed} onSeekStep={seekStep}
          onRunPropagation={runPropagation} onStopPropagation={stopPropagation} onReplayCrack={replayCrack}
        />
      </div>

      {showConvergence && (
        <ConvergenceModal isDraw={isDraw} request={request} problemType={problemType}
          resultType={['stress', 'deformed'].includes(viewMode) ? resultType : 'vm'} onClose={() => setShowConvergence(false)} />
      )}
      {showMethod && (
        <MethodSheet page={showMethod} setPage={setShowMethod} onClose={() => setShowMethod(null)} />
      )}
      {showWelcome && (
        <WelcomeModal showAtLaunch={startAtLaunch} onShowAtLaunch={changeStartAtLaunch}
          onChoose={chooseStart} onClose={() => setShowWelcome(false)} />
      )}
    </div>
  )
}
