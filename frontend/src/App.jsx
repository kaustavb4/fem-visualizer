import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import MeshViewer from './components/MeshViewer'
import Controls from './components/Controls'
import ShapeCanvas from './components/ShapeCanvas'
import ConvergenceModal from './components/ConvergenceModal'
import WelcomeModal from './components/WelcomeModal'
import ResultsBar from './components/ResultsBar'
import { Icon, Popover, Segmented, SliderRow, ToggleRow } from './components/ui'
import { clearance, countConditions, defaultConditions, isHeld, removeHole, splitEdge, toSolverConditions } from './shape'
import { RESULT_TYPES } from './results'
import { PROBLEMS, matchMaterial, postJson, yieldPascals } from './problems'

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

// Exaggeration runs from 1 to 50,000, so its slider is logarithmic
const MAX_SCALE = 50000
const scaleToSlider = (v) => (Math.log(v) / Math.log(MAX_SCALE)) * 100
const sliderToScale = (t) => Math.round(MAX_SCALE ** (t / 100))

const geometryKey = (p, density) => [p.nx, p.ny, p.width, p.height, density].join('|')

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
  const [scaleToYield, setScaleToYield]   = useState(false)
  const [showPeaks, setShowPeaks]         = useState(true)
  const [mode, setMode]                   = useState('preset') // 'preset' | 'draw' | 'crack'
  const [problemType, setProblemType]     = useState('cantilever')
  const [params, setParams]               = useState(PROBLEMS.cantilever.defaults)
  const [meshData, setMeshData]           = useState(null)
  const [meshData2, setMeshData2]         = useState(null)
  const [loading, setLoading]             = useState(false)
  const [error, setError]                 = useState(null)
  const [viewMode, setViewMode]           = useState('stress')
  const [dispScale, setDispScale]         = useState(500)
  const [loadType, setLoadType]           = useState('point')
  const [showOriginal, setShowOriginal]   = useState(false)
  const [yieldStrength, setYieldStrength] = useState(matchMaterial(PROBLEMS.cantilever.defaults).yieldMPa)
  const [compareMode, setCompareMode]     = useState(false)
  const [compareNx, setCompareNx]         = useState(8)
  const [compareNy, setCompareNy]         = useState(4)
  const [showVectors, setShowVectors]     = useState(false)
  const [vectorDensity, setVectorDensity] = useState(2)

  // Crack propagation state
  const [crackElemIdx, setCrackElemIdx]       = useState(null)
  const [crackMeshData, setCrackMeshData]     = useState(null)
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

  // Custom (click-to-place) loads — array of { node, fx, fy }. Shared between
  // preset and draw modes; cleared whenever the underlying mesh/geometry
  // changes since node indices are only valid for the mesh they were placed on.
  const [customLoads, setCustomLoads]     = useState(NO_LOADS)

  const [showConvergence, setShowConvergence] = useState(false)

  // Draw Shape mode state
  const [shapePoints, setShapePoints]     = useState([])
  const [shapeClosed, setShapeClosed]     = useState(false)
  const [conditions, setConditions]       = useState({}) // supports and loads, see shape.js
  const [holes, setHoles]                 = useState([]) // { x, y, r } in canvas pixels
  const [pickTool, setPickTool]           = useState('fixed')
  const [loadDirection, setLoadDirection] = useState('down')
  const [customMeshData, setCustomMeshData] = useState(null)
  const [customLoading, setCustomLoading] = useState(false)
  const [customError, setCustomError]     = useState(null)
  const [meshDensity, setMeshDensity]     = useState(16)
  const [snapToGrid, setSnapToGrid]       = useState(true)
  const [canvasHeightPx, setCanvasHeightPx] = useState(null)
  const canvasRef = useRef(null)

  // Undo/redo history for shape drawing — each entry is a {points, closed}
  // snapshot taken just before a point is added or the shape is closed.
  const [shapeHistory, setShapeHistory]   = useState([])
  const [shapeFuture, setShapeFuture]     = useState([])

  const fileInputRef     = useRef(null)
  const solveIdRef       = useRef(0)
  const loadsKeyRef      = useRef(geometryKey(params, meshDensity))
  const mountedRef       = useRef(false)
  const skipAutoSolveRef = useRef(false)
  const meshViewerRef    = useRef(null)

  const autoScale = (height, data) => {
    if (data.max_displacement > 0) {
      setDispScale(Math.max(1, Math.min(Math.round((height * 0.1) / data.max_displacement), MAX_SCALE)))
    }
  }

  const loadsPayload = loadType === 'custom'
    ? customLoads.map(({ node, fx, fy }) => ({ node, fx, fy }))
    : undefined

  const solve = async (p, pt, lt = 'point') => {
    const id = ++solveIdRef.current
    setLoading(true)
    setError(null)
    const body = {
      ...p, problem_type: pt, load_type: lt,
      custom_loads: lt === 'custom' ? loadsPayload : undefined,
    }
    try {
      const [data, data2] = await Promise.all([
        postJson('/solve', body),
        compareMode ? postJson('/solve', { ...body, nx: compareNx, ny: compareNy }) : null,
      ])
      if (id !== solveIdRef.current) return // a newer edit is already being solved
      setMeshData(data)
      setMeshData2(data2)
      autoScale(p.height, data)
    } catch (e) {
      if (id === solveIdRef.current) setError(e.message)
    } finally {
      if (id === solveIdRef.current) setLoading(false)
    }
  }

  // Re-solve shortly after any edit, so results always match the inputs. The
  // first mount solves at once; switchProblem solves directly and sets
  // skipAutoSolveRef to avoid a duplicate request. With custom loads selected
  // but none placed there is nothing to solve yet.
  useEffect(() => {
    if (mode === 'draw' || (loadType === 'custom' && customLoads.length === 0)) return
    if (!mountedRef.current) {
      mountedRef.current = true
      solve(params, problemType, loadType)
      return
    }
    if (skipAutoSolveRef.current) {
      skipAutoSolveRef.current = false
      return
    }
    const t = setTimeout(() => solve(params, problemType, loadType), 350)
    return () => clearTimeout(t)
  }, [mode, params, problemType, loadType, customLoads, compareMode, compareNx, compareNy])

  const switchProblem = (pt) => {
    if (pt === problemType) return
    skipAutoSolveRef.current = true
    clearCrack()
    setProblemType(pt)
    setLoadType('point')
    setCustomLoads(NO_LOADS)
    // Switching models keeps the chosen material
    const { E, nu, density, thickness, self_weight } = params
    const p = { ...PROBLEMS[pt].defaults, E, nu, density, thickness, self_weight }
    setParams(p)
    solve(p, pt, 'point')
  }

  const toggleCompareMode = () => {
    if (!compareMode) {
      setCompareNx(Math.max(1, Math.floor(params.nx / 2)))
      setCompareNy(Math.max(1, Math.floor(params.ny / 2)))
    }
    setCompareMode((prev) => !prev)
  }

  // Custom load node indices are only valid for the mesh they were placed
  // on, so any change to the preset's resolution/geometry (or the draw-mode
  // mesh density, which re-triangulates) invalidates them.
  // Comparing keys, rather than clearing on every run, lets a loaded project
  // set its geometry and loads together. A crack is tied to its mesh too.
  const geomKey = geometryKey(params, meshDensity)
  useEffect(() => {
    if (loadsKeyRef.current === geomKey) return
    loadsKeyRef.current = geomKey
    setCustomLoads(NO_LOADS)
    clearCrack()
  }, [geomKey])

  const changeLoadType = (lt) => {
    if (lt === 'custom') {
      setCompareMode(false)
    } else {
      setCustomLoads(NO_LOADS)
    }
    setLoadType(lt)
  }

  const resetShape = () => {
    setShapePoints([])
    setShapeClosed(false)
    setConditions({})
    setHoles([])
    setPickTool('fixed')
    setCustomMeshData(null)
    setCustomError(null)
    setCanvasHeightPx(null)
    setCustomLoads(NO_LOADS)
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

  // Custom loads belong to one mesh, which editing the shape replaces
  const editShape = () => {
    if (loadType === 'custom') changeLoadType('point')
    setCustomError(null)
    setCustomMeshData(null)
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

  // Everything the solver needs about the drawing, apart from mesh density
  const shapeBody = (H) => ({
    points: shapePoints.map(([x, y]) => [x / SHAPE_SCALE, (H - y) / SHAPE_SCALE]),
    holes: holes.map(({ x, y, r }) => [x / SHAPE_SCALE, (H - y) / SHAPE_SCALE, r / SHAPE_SCALE]),
    E: params.E,
    nu: params.nu,
    thickness: params.thickness,
    density: params.density,
    self_weight: params.self_weight,
    ...toSolverConditions(conditions, Math.abs(params.load), loadDirection),
  })

  const solveCustomShape = async () => {
    if (!shapeClosed || shapePoints.length < 3) return
    let H = canvasHeightPx
    if (H == null) {
      if (!canvasRef.current) return
      H = canvasRef.current.clientHeight
      setCanvasHeightPx(H)
    }
    const id = ++solveIdRef.current
    setCustomLoading(true)
    setCustomError(null)
    try {
      const body = shapeBody(H)
      const data = await postJson('/solve_custom', {
        ...body,
        mesh_density: meshDensity,
        custom_loads: loadsPayload,
      })
      if (id !== solveIdRef.current) return
      setCustomMeshData(data)
      const ys = body.points.map((p) => p[1])
      autoScale(Math.max(...ys) - Math.min(...ys), data)
    } catch (e) {
      if (id === solveIdRef.current) setCustomError(e.message)
    } finally {
      setCustomLoading(false)
    }
  }

  // Once a drawn shape has been solved at least once, auto re-solve
  // (debounced) on subsequent material/load/mesh-density tweaks — mirrors
  // the preset-mode behavior above. Shape editing itself never triggers
  // this since customMeshData stays null until the first explicit solve.
  useEffect(() => {
    if (mode !== 'draw' || !customMeshData || (loadType === 'custom' && customLoads.length === 0)) return
    const t = setTimeout(() => solveCustomShape(), 350)
    return () => clearTimeout(t)
  }, [mode, params.E, params.nu, params.thickness, params.density, params.self_weight, holes, params.load, loadDirection, meshDensity, loadType, customLoads])

  useEffect(() => { propSpeedRef.current = propSpeed }, [propSpeed])

  const clearCrack = () => {
    if (propAnimRef.current) clearTimeout(propAnimRef.current)
    crackRunRef.current++
    setPropOutcome(null)
    setCrackElemIdx(null)
    setCrackMeshData(null)
    setCrackFailedElems(new Set())
    setPropSteps([])
    setPropStepIdx(-1)
    setPropPlaying(false)
    setPropComputing(false)
  }

  const switchMode = (m) => {
    if (m === mode) return
    setMode(m)
    setError(null)
    setCustomError(null)
    setCustomLoads(NO_LOADS)
    if (loadType === 'custom' || m === 'draw') setLoadType('point')
    if (m !== 'preset') setCompareMode(false)
    if (m === 'crack') setViewMode('stress')
    clearCrack()
  }

  const crackBody = (excluded, factor) => ({
    ...params,
    problem_type: problemType,
    load_type: loadType,
    load_factor: factor,
    excluded_elements: [...excluded],
  })

  const handleCrackPlace = async (elemIdx) => {
    clearCrack()
    const run = crackRunRef.current
    setCrackElemIdx(elemIdx)
    setCrackFailedElems(new Set([elemIdx]))
    try {
      const data = await postJson('/solve_crack_step', crackBody([elemIdx], 1))
      if (run === crackRunRef.current && !data.collapsed) setCrackMeshData(data)
    } catch (e) {
      if (run === crackRunRef.current) setError(e.message)
    }
  }

  // Changing load or material makes a finished test out of date: keep the
  // notch, drop the old result. (Geometry changes clear the notch itself.)
  useEffect(() => {
    if (mode === 'crack' && crackElemIdx !== null) handleCrackPlace(crackElemIdx)
  }, [params.E, params.nu, params.load, loadType, yieldStrength])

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
    if (!meshData || crackElemIdx === null || !yPa) return
    if (propAnimRef.current) clearTimeout(propAnimRef.current)
    const run = ++crackRunRef.current
    setPropComputing(true)
    setPropOutcome(null)
    setPropSteps([])
    setPropStepIdx(-1)
    setPropPlaying(false)
    setError(null)

    const N   = 20
    const pct = (s) => `${Math.round((s / N) * 100)}%`
    let collected = []
    let failed    = new Set([crackElemIdx])
    let firstCrack = null
    let brokeAt    = null

    try {
      for (let s = 0; s <= N; s++) {
        const data = await postJson('/solve_crack_step', crackBody(failed, s / N))
        if (run !== crackRunRef.current) return
        if (data.collapsed) { brokeAt = s; break }
        const next = new Set(failed)
        data.von_mises.forEach((vm, i) => { if (vm > yPa) next.add(i) })
        if (firstCrack === null && next.size > failed.size) firstCrack = s
        failed = next
        collected = [...collected, { loadFactor: s / N, meshData: data, failedElems: failed }]
        setPropSteps(collected)
      }
    } catch (e) {
      if (run !== crackRunRef.current) return
      setError(e.message)
      setPropSteps([])
      setPropComputing(false)
      return
    }

    setPropComputing(false)
    setPropOutcome(
      brokeAt !== null ? `The part broke apart at ${pct(brokeAt)} of the load.`
        : firstCrack !== null ? `The crack started growing at ${pct(firstCrack)} of the load, but the part held together.`
          : 'The crack did not grow. The part held the full load.',
    )
    if (collected.length > 0) startPropAnimation(collected)
  }

  const displayMeshData = mode === 'draw' ? customMeshData : mode === 'crack' ? (crackMeshData || meshData) : meshData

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
      loadType,
      customLoads,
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
        const nextLoads  = p.customLoads?.length ? p.customLoads : NO_LOADS
        loadsKeyRef.current = geometryKey(nextParams, p.meshDensity ?? meshDensity)
        clearCrack()
        setCompareMode(false)
        setNotice(null)
        if (p.mode)                               setMode(p.mode)
        if (p.problemType)                        setProblemType(p.problemType)
        setParams(nextParams)
        if (Array.isArray(p.shapePoints))         setShapePoints(p.shapePoints)
        if (typeof p.shapeClosed === 'boolean')   setShapeClosed(p.shapeClosed)
        setHoles(p.holes ?? [])
        // Files saved before supports could be chosen get the usual ones
        setConditions(p.conditions ?? (p.shapeClosed ? defaultConditions(p.shapePoints) : {}))
        setLoadDirection(p.loadDirection ?? (nextParams.load > 0 ? 'up' : 'down'))
        if (p.canvasHeightPx != null)             setCanvasHeightPx(p.canvasHeightPx)
        if (p.meshDensity != null)                setMeshDensity(p.meshDensity)
        setLoadType(p.loadType === 'custom' && nextLoads.length === 0 ? 'point' : p.loadType ?? 'point')
        if (p.yieldStrength !== undefined)        setYieldStrength(p.yieldStrength)
        if (typeof p.snapToGrid === 'boolean')    setSnapToGrid(p.snapToGrid)
        setCustomMeshData(null)
        setCustomError(null)
        setCustomLoads(nextLoads)
        setShapeHistory([])
        setShapeFuture([])
      } catch {
        setNotice('That file isn’t a FEM Visualizer project.')
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  // Same conversion solveCustomShape() uses — recomputed for the
  // convergence study so it can re-mesh the same drawn shape at other
  // densities without disturbing the currently-displayed solve.
  const convergenceShape = mode === 'draw' && canvasHeightPx != null ? shapeBody(canvasHeightPx) : null

  // During playback the load label shows the force at that step
  const stepFactor = propSteps[propStepIdx]?.loadFactor ?? 1
  const crackParams = useMemo(() => ({ ...params, load: params.load * stepFactor }), [params, stepFactor])

  const isDraw     = mode === 'draw'
  const drawing    = isDraw && !customMeshData
  const busy       = isDraw ? customLoading : loading
  const missing    = !shapeClosed ? null
    : !countConditions(conditions, 'fixed') && !countConditions(conditions, 'sliding') ? 'Hold the part somewhere first.'
      : !isHeld(shapePoints, holes, conditions) ? 'The part can still slide or spin. Add another support.'
        : !countConditions(conditions, 'load') && !params.self_weight ? 'Choose where the load acts.'
          : null
  const problem    = isDraw ? customError : error
  const retry      = isDraw ? solveCustomShape : () => solve(params, problemType, loadType)
  const comparing  = compareMode && mode === 'preset'

  const viewerProps = {
    viewMode, dispScale, params, yieldStrength, theme, showPeaks, showVectors, vectorDensity,
    showOriginal, resultType, showReactions, animate: animate && ['stress', 'deformed'].includes(viewMode),
    scaleToYield: mode === 'crack' ? propSteps.length > 0 : scaleToYield,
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
          <button className="btn btn-icon" onClick={() => fileInputRef.current?.click()} aria-label="Open project" title="Open project">
            <Icon name="open" />
          </button>
          <button className="btn btn-icon" onClick={handleSaveProject} aria-label="Save project" title="Save project">
            <Icon name="save" />
          </button>
          <button className="btn btn-icon" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Use light appearance' : 'Use dark appearance'}
            title={theme === 'dark' ? 'Use light appearance' : 'Use dark appearance'}>
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
          </button>
          <button className="btn btn-icon" onClick={() => setShowWelcome(true)} aria-label="Start screen" title="Start screen">
            <Icon name="help" />
          </button>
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
              {busy && <span className="busy" role="status"><span className="spinner" />Updating</span>}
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
                <Popover label="Display options" className="btn btn-icon" button={<Icon name="options" />}>
                  <SliderRow label="Exaggerate movement" valueText={`×${dispScale.toLocaleString('en-US')}`}
                    min={0} max={100} step={0.5} value={scaleToSlider(dispScale)}
                    onChange={(e) => setDispScale(sliderToScale(parseFloat(e.target.value)))} />
                  <ToggleRow label="Peak labels" checked={showPeaks} onChange={setShowPeaks} />
                  {mode !== 'crack' && (
                    <>
                      <ToggleRow label="Support forces" checked={showReactions} onChange={setShowReactions} />
                      <ToggleRow label="Color up to yield strength" checked={scaleToYield} onChange={setScaleToYield}
                        disabled={!yieldPascals(yieldStrength)} title="Keeps colors comparable when you change the load" />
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

          <div className={`canvas${comparing ? ' canvas-compare' : ''}`}>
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
                    <button className="btn btn-primary" disabled={customLoading || shapePoints.length < 3 || missing !== null}
                      onClick={shapeClosed ? solveCustomShape : closeShape}>
                      {!shapeClosed ? 'Close shape' : customLoading ? 'Analyzing…' : 'Analyze'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {!drawing && !displayMeshData && !problem && (
              <div className="state"><span className="spinner" /><p>Solving…</p></div>
            )}

            {mode === 'preset' && meshData && (
              <div className="canvas-pane">
                {comparing && <span className="pane-label">Your mesh</span>}
                <MeshViewer ref={meshViewerRef} meshData={meshData} {...viewerProps} compact={comparing}
                  loadType={loadType} customLoads={customLoads} setCustomLoads={setCustomLoads} />
              </div>
            )}
            {comparing && meshData2 && (
              <div className="canvas-pane">
                <span className="pane-label">Second mesh</span>
                <MeshViewer meshData={meshData2} {...viewerProps} compact />
              </div>
            )}

            {mode === 'crack' && meshData && (
              <div className="canvas-pane">
                <MeshViewer ref={meshViewerRef} meshData={displayMeshData} {...viewerProps} params={crackParams}
                  showVectors={false} showOriginal={false} loadType={loadType} crackMode
                  crackPlacementActive={!propComputing && !propPlaying}
                  crackElemIdx={crackElemIdx} crackFailedElems={crackFailedElems} onCrackPlace={handleCrackPlace} />
              </div>
            )}

            {isDraw && customMeshData && (
              <div className="canvas-pane">
                <MeshViewer ref={meshViewerRef} meshData={customMeshData} {...viewerProps}
                  loadType={loadType} customLoads={customLoads} setCustomLoads={setCustomLoads} />
              </div>
            )}
          </div>

          {!drawing && displayMeshData && <ResultsBar meshData={displayMeshData} yieldStrength={yieldStrength} />}
        </main>

        <Controls
          mode={mode}
          problemType={problemType} onSelectProblem={switchProblem} onDraw={() => switchMode('draw')}
          params={params} setParams={setParams}
          loadType={loadType} onLoadType={changeLoadType}
          customLoads={customLoads} onClearLoads={() => changeLoadType('point')}
          yieldStrength={yieldStrength} setYieldStrength={setYieldStrength}
          meshData={displayMeshData} customMeshData={customMeshData}
          compareMode={compareMode} toggleCompareMode={toggleCompareMode}
          compareNx={compareNx} setCompareNx={setCompareNx}
          compareNy={compareNy} setCompareNy={setCompareNy}
          meshDensity={meshDensity} setMeshDensity={setMeshDensity}
          snapToGrid={snapToGrid} setSnapToGrid={setSnapToGrid}
          shapePoints={shapePoints} onEditShape={editShape}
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
        <ConvergenceModal mode={mode} problemType={problemType} params={params} loadType={loadType}
          shape={convergenceShape} meshDensity={meshDensity} onClose={() => setShowConvergence(false)} />
      )}
      {showWelcome && (
        <WelcomeModal showAtLaunch={startAtLaunch} onShowAtLaunch={changeStartAtLaunch}
          onChoose={chooseStart} onClose={() => setShowWelcome(false)} />
      )}
    </div>
  )
}
