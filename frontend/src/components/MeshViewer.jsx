import { useEffect, useRef, useState, useId, forwardRef, useImperativeHandle } from 'react'
import * as d3 from 'd3'
import { NumberRow } from './ui'
import { PROBLEMS, RECT_BEAMS, fmtDisp, fmtForce, fmtStress, matchMaterial, yieldPascals } from '../problems'

// top/bottom leave room for the callouts, right for the color legend
const M_FULL    = { top: 92, right: 124, bottom: 116, left: 48 }
const M_COMPACT = { top: 56, right: 78, bottom: 44, left: 32 }

// The drawing is exported as a standalone image, so it uses literal colors
// instead of CSS variables. Keep `bg` in step with --canvas in App.css.
const PALETTES = {
  light: {
    bg: '#ffffff', ink: '#1d1d1f', ink2: '#6e6e73', hairline: 'rgba(0,0,0,0.12)',
    meshFill: '#eef3fa', meshStroke: '#7d8ea6', ghost: 'rgba(0,0,0,0.3)',
    bubble: '#ffffff', bubbleStroke: 'rgba(0,0,0,0.16)', muted: '#e3e3e8', failed: '#1d1d1f',
  },
  dark: {
    bg: '#1c1c1e', ink: '#f5f5f7', ink2: '#a1a1a6', hairline: 'rgba(255,255,255,0.16)',
    meshFill: '#26303d', meshStroke: '#74869e', ghost: 'rgba(255,255,255,0.35)',
    bubble: '#2c2c2e', bubbleStroke: 'rgba(255,255,255,0.2)', muted: '#3a3a3c', failed: '#000000',
  },
}
const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif"

const loadDirectionName = ({ fx, fy }) => (Math.abs(fx) > Math.abs(fy)
  ? (fx > 0 ? 'Right' : 'Left') : (fy > 0 ? 'Up' : 'Down'))

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

// Geometry constants — must match fem.py
const L_BRACKET_LEG_FRAC = 0.35
const T_BEAM_WEB_FRAC    = 0.25   // web is center 25% of width
const T_BEAM_FLANGE_FRAC = 0.30   // flange is top 30% of height

const STRESS_COLORS = [
  '#1a237e', '#1565c0', '#0288d1', '#00bcd4',
  '#26a69a', '#66bb6a', '#d4e157', '#ffca28',
  '#ffa726', '#ef5350', '#b71c1c',
]
const stressInterp = d3.interpolateRgbBasis(STRESS_COLORS)

// Red → orange → yellow → lime → green  (FoS 0 → 4)
const FOS_COLORS = ['#ef4444', '#f97316', '#fbbf24', '#a3e635', '#22c55e']
const fosInterp  = d3.interpolateRgbBasis(FOS_COLORS)

const MeshViewer = forwardRef(function MeshViewer({
  meshData, viewMode, dispScale, params, showOriginal, yieldStrength, compact,
  loadType, customLoads, setCustomLoads,
  showVectors, vectorDensity,
  crackMode, crackPlacementActive, crackElemIdx, crackFailedElems, onCrackPlace,
  theme, scaleToYield, showPeaks = true,
}, ref) {
  const svgRef          = useRef(null)
  const containerRef    = useRef(null)
  const tipRef          = useRef(null)
  const animFrameRef    = useRef(null)
  const zoomRef         = useRef(d3.zoomIdentity)
  const zoomBehaviorRef = useRef(null)
  // Re-triggerable from the Replay button; (re)assigned on every redraw so it
  // always closes over the latest drawFrame/dispScale.
  const replayWaveRef   = useRef(null)
  const settleRef       = useRef(null) // skips any animation to its final frame
  // Namespaces the wave mask/gradient ids so multiple MeshViewer instances
  // (e.g. the two compare-mode panels) never collide on the same SVG id.
  const instanceId      = useId().replace(/[^\w-]/g, '')
  const [size, setSize] = useState({ w: 0, h: 0 })

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setSize({ w: Math.round(width), h: Math.round(height) })
    })
    observer.observe(containerRef.current)
    return () => observer.disconnect()
  }, [])

  // The entrance animation plays when a different model appears, not on every
  // live update while someone is adjusting a value. The flag is cleared by the
  // animation's first frame rather than here, because StrictMode runs effects
  // twice on mount and the second run must still see it.
  const newSolvePendingRef = useRef(false)
  const lastModelRef       = useRef(null)
  const modelKey           = meshData?.problem_type
  useEffect(() => {
    if (!modelKey || lastModelRef.current === modelKey) return
    lastModelRef.current = modelKey
    newSolvePendingRef.current = !crackMode && !reducedMotion()
  }, [modelKey, crackMode])

  // Custom load editor popup — { node, x, y } screen position of the click
  // that opened it; cleared whenever custom-load mode is exited.
  const [editingLoad, setEditingLoad] = useState(null)
  useEffect(() => {
    if (loadType !== 'custom') setEditingLoad(null)
  }, [loadType])

  // ── Scroll to zoom, drag to pan ────────────────────────────────────
  // Attached once to the <svg> root and left alone; the draw effect below
  // rebuilds the SVG's contents on every redraw, but the zoom listeners
  // live on the (stable) root node and the current transform is preserved
  // across redraws via zoomRef, then reapplied to the freshly-built
  // '.zoom-layer' group.
  useEffect(() => {
    if (!svgRef.current) return
    const svgSel = d3.select(svgRef.current)
    const zoomBehavior = d3.zoom()
      .scaleExtent([0.5, 10])
      .on('zoom', (event) => {
        zoomRef.current = event.transform
        svgSel.select('.zoom-layer').attr('transform', event.transform)
      })
    svgSel.call(zoomBehavior).on('dblclick.zoom', null)
    zoomBehaviorRef.current = zoomBehavior
    return () => svgSel.on('.zoom', null)
  }, [])

  const handleResetView = () => {
    if (!svgRef.current || !zoomBehaviorRef.current) return
    d3.select(svgRef.current)
      .transition().duration(300)
      .call(zoomBehaviorRef.current.transform, d3.zoomIdentity)
  }

  // ── PNG export ──────────────────────────────────────────────────
  const renderToCanvas = () => new Promise((resolve, reject) => {
    settleRef.current?.()
    const svgEl = svgRef.current
    const W = svgEl.clientWidth  || 800
    const H = svgEl.clientHeight || 500
    const DPR = 2
    const copy = svgEl.cloneNode(true)
    copy.setAttribute('width', W)
    copy.setAttribute('height', H)
    copy.querySelectorAll('.hit-layer, .crack-hit-layer, .node-load-hit-layer').forEach((n) => n.remove())
    const canvas = document.createElement('canvas')
    canvas.width  = W * DPR
    canvas.height = H * DPR
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = PALETTES[theme].bg
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const blob = new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml;charset=utf-8' })
    const url  = URL.createObjectURL(blob)
    const img  = new Image()
    img.onload = () => {
      ctx.drawImage(img, 0, 0, W * DPR, H * DPR)
      URL.revokeObjectURL(url)
      resolve(canvas)
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('The image couldn’t be created.')) }
    img.src = url
  })

  const handleExport = async () => {
    const canvas = await renderToCanvas()
    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    const a = document.createElement('a')
    a.href = URL.createObjectURL(pngBlob)
    a.download = `fem-${meshData?.problem_type ?? 'stress'}.png`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1500)
  }

  // ── PDF report export ────────────────────────────────────────────
  const handleExportReport = async () => {
    if (!meshData || !svgRef.current) return

    const imgCanvas = await renderToCanvas()
    const imgData   = imgCanvas.toDataURL('image/png')

    const { jsPDF } = await import('jspdf')
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })

    const PAGE_W    = 210
    const PAGE_H    = 297
    const MARGIN    = 16
    const CONTENT_W = PAGE_W - MARGIN * 2

    const drawTable = (headers, rows, x, startY, colWidths, rowH = 7) => {
      let ty      = startY
      const totalW = colWidths.reduce((a, b) => a + b, 0)

      doc.setFillColor(22, 22, 22)
      doc.rect(x, ty, totalW, rowH, 'F')
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8)
      doc.setTextColor(255, 255, 255)
      let tx = x
      headers.forEach((h, i) => {
        doc.text(h, tx + 2.5, ty + rowH - 2)
        tx += colWidths[i]
      })
      ty += rowH

      rows.forEach((row, ri) => {
        const shade = ri % 2 === 0 ? 248 : 255
        doc.setFillColor(shade, shade, shade)
        doc.rect(x, ty, totalW, rowH, 'F')
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8)
        doc.setTextColor(25, 25, 25)
        tx = x
        row.forEach((cell, i) => {
          doc.text(String(cell), tx + 2.5, ty + rowH - 2)
          tx += colWidths[i]
        })
        ty += rowH
      })

      doc.setDrawColor(185, 185, 185)
      doc.setLineWidth(0.2)
      doc.rect(x, startY, totalW, ty - startY)
      tx = x
      colWidths.slice(0, -1).forEach((w) => {
        tx += w
        doc.line(tx, startY, tx, ty)
      })
      for (let i = 1; i <= rows.length; i++) {
        doc.line(x, startY + i * rowH, x + totalW, startY + i * rowH)
      }

      return ty
    }

    let y = MARGIN

    // ── Title + date ──
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(20)
    doc.setTextColor(0, 0, 0)
    doc.text('FEM Visualizer', MARGIN, y)

    const dateStr = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(130, 130, 130)
    doc.text(dateStr, PAGE_W - MARGIN, y, { align: 'right' })

    y += 5
    doc.setDrawColor(210, 210, 210)
    doc.setLineWidth(0.4)
    doc.line(MARGIN, y, PAGE_W - MARGIN, y)
    y += 7

    // ── Stress map image ──
    const imgAspect = imgCanvas.height / imgCanvas.width
    const imgH = Math.min(CONTENT_W * imgAspect, 95)
    const imgW = imgH / imgAspect
    doc.addImage(imgData, 'PNG', MARGIN + (CONTENT_W - imgW) / 2, y, imgW, imgH, undefined, 'FAST')
    y += imgH + 9

    doc.setDrawColor(210, 210, 210)
    doc.setLineWidth(0.2)
    doc.line(MARGIN, y, PAGE_W - MARGIN, y)
    y += 7

    // ── Detect material ──
    const materialLabel = matchMaterial(params)?.label ?? 'Custom'

    const probLabel    = PROBLEMS[meshData.problem_type]?.label ?? 'Custom Shape'
    const isCustomShape = meshData.problem_type === 'custom'
    const ltLabel      = (loadType ?? 'point').charAt(0).toUpperCase() + (loadType ?? 'point').slice(1)

    // ── Input parameters ──
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(0, 0, 0)
    doc.text('Input Parameters', MARGIN, y)
    y += 5

    const paramRows = [
      ['Problem Type',          probLabel],
      ['Material',              materialLabel],
      ["Young's Modulus (E)",   `${(params.E / 1e9).toFixed(1)} GPa`],
      ['Poisson\'s Ratio',  params.nu.toFixed(2)],
      ...(isCustomShape ? [
        ['Mesh', `${meshData.elements.length} six-node triangles`],
        ['Supports', meshData.supports.map((s) => `${s.type} ${s.kind}`).join(', ')],
        ['Load Direction', meshData.loads.length ? loadDirectionName(meshData.loads[0]) : 'Placed by hand'],
      ] : [
        ['Width',  `${params.width.toFixed(2)} m`],
        ['Height', `${params.height.toFixed(2)} m`],
        ['Mesh',   `${meshData.nx}×${meshData.ny} Q4 elements`],
      ]),
      ['Load Magnitude', isCustomShape
        ? meshData.loads.length ? `${Math.hypot(meshData.loads[0].fx, meshData.loads[0].fy).toLocaleString()} N on ${meshData.loads.length} place(s)`
          : `${(customLoads || []).length} custom load(s)`
        : `${params.load.toLocaleString()} N`],
      ['Load Type',      ltLabel],
    ]
    y = drawTable(['Parameter', 'Value'], paramRows, MARGIN, y, [72, 106])
    y += 10

    // ── Analysis results ──
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(0, 0, 0)
    doc.text('Analysis Results', MARGIN, y)
    y += 5

    const resultRows = [
      ['Max Displacement',      `${(meshData.max_displacement * 1000).toPrecision(4)} mm`],
      ['Max Von Mises Stress',  `${(meshData.max_von_mises / 1e6).toPrecision(4)} MPa`],
      ['Nodes',                 meshData.nodes.length.toLocaleString()],
      ['Elements',              meshData.elements.length.toLocaleString()],
      ['Degrees of Freedom',    (meshData.dofs ?? meshData.nodes.length * 2).toLocaleString()],
    ]
    y = drawTable(['Metric', 'Value'], resultRows, MARGIN, y, [72, 106])
    y += 10

    // ── Factor of safety (optional) ──
    const yPa = yieldPascals(yieldStrength)
    if (yPa) {
      const minFoS       = yPa / meshData.max_von_mises
      const failingCount = meshData.von_mises.filter((vm) => vm > yPa).length
      const status       = minFoS >= 1.5 ? 'OK' : minFoS >= 1.0 ? 'MARGINAL' : 'FAIL'

      doc.setFont('helvetica', 'bold')
      doc.setFontSize(10)
      doc.setTextColor(0, 0, 0)
      doc.text('Factor of Safety', MARGIN, y)
      y += 5

      const fosRows = [
        ['Yield Strength',        `${parseFloat(yieldStrength).toFixed(0)} MPa`],
        ['Min Factor of Safety',  minFoS.toFixed(3)],
        ['Status',                status],
        ['Failing Elements',      failingCount.toString()],
      ]
      y = drawTable(['Parameter', 'Value'], fosRows, MARGIN, y, [72, 106])
    }

    // ── Footer ──
    doc.setDrawColor(210, 210, 210)
    doc.setLineWidth(0.2)
    doc.line(MARGIN, PAGE_H - 14, PAGE_W - MARGIN, PAGE_H - 14)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(160, 160, 160)
    doc.text('Generated by FEM Visualizer', PAGE_W / 2, PAGE_H - 9, { align: 'center' })

    doc.save(`fem-report-${new Date().toISOString().slice(0, 10)}.pdf`)
  }

  // ── Main draw effect ─────────────────────────────────────────────
  useEffect(() => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current)
      animFrameRef.current = null
    }
    if (!svgRef.current || !meshData) return

    const isNewSolve = newSolvePendingRef.current
    const C = PALETTES[theme]
    const uid = (name) => `${name}-${instanceId}`

    const M  = compact ? M_COMPACT : M_FULL
    const el = containerRef.current
    const W  = el.clientWidth  || 800
    const H  = el.clientHeight || 500

    const drawW = Math.max(60, W - M.left - M.right)
    const drawH = Math.max(60, H - M.top  - M.bottom)

    const {
      nx, ny, nodes, elements, displacements,
      von_mises, node_vm, strain_mag, stresses,
      max_von_mises, max_displacement,
      max_disp_node_idx, max_vm_node_idx,
      problem_type, hole, load_type, supports, loads,
    } = meshData

    const isCustom = problem_type === 'custom'

    // Measured from the solved mesh, not the inputs, which may already have
    // moved on while the next solve is running.
    const [originX, maxX] = d3.extent(nodes, (n) => n[0])
    const [originY, maxY] = d3.extent(nodes, (n) => n[1])
    const geomW = maxX - originX || 1
    const geomH = maxY - originY || 1

    const scX = drawW / geomW
    const scY = drawH / geomH
    const sc  = Math.min(scX, scY)
    const bW  = geomW * sc
    const bH  = geomH * sc
    const ox  = (drawW - bW) / 2
    const oy  = (drawH - bH) / 2

    const toX = (x) => ox + (x - originX) * sc
    const toY = (y) => oy + bH - (y - originY) * sc
    const polyPath = (pts) => `M${pts.map((p) => p.join(',')).join('L')}Z`

    const maxVM   = max_von_mises || 1
    const yieldPa = yieldPascals(yieldStrength)
    // Scaling to yield keeps the same color for the same stress between
    // solves; otherwise colors stretch to fill 0..max of the current one.
    const colorDomainMax = yieldPa && scaleToYield ? yieldPa * 1.15 : maxVM

    const useUndeformed = viewMode === 'undeformed' || viewMode === 'safety' ||
      (viewMode === 'deformed' && showOriginal) || (crackMode && viewMode === 'stress')
    const colorScale    = d3.scaleSequential(stressInterp).domain([0, colorDomainMax]).clamp(true)
    const fosColorScale = d3.scaleSequential(fosInterp).domain([0, 4]).clamp(true)

    // Use smooth contours only for uniform rectangular meshes
    const useContour = viewMode === 'stress' && RECT_BEAMS.includes(problem_type)

    // ── Draw function (called each animation frame) ────────────────
    // waveT: 0..1 progress of the post-solve stress reveal sweep; 1 means
    // fully revealed (the normal, non-animated state).
    const drawFrame = (animDispScale, waveT = 1) => {
      const pos = nodes.map((n, i) => {
        if (useUndeformed) return [toX(n[0]), toY(n[1])]
        const [ux, uy] = displacements[i]
        return [toX(n[0] + ux * animDispScale), toY(n[1] + uy * animDispScale)]
      })

      const svg = d3.select(svgRef.current)
      svg.selectAll('*').remove()
      svg.attr('viewBox', `0 0 ${W} ${H}`).attr('font-family', FONT)

      // Screen position of the node closest to a point on the model
      const nodeNear = (x, y) => pos[d3.leastIndex(nodes, (a, b) =>
        Math.hypot(a[0] - x, a[1] - y) - Math.hypot(b[0] - x, b[1] - y))]

      const defs = svg.append('defs')

      // Colorbar gradient
      const grad = defs.append('linearGradient')
        .attr('id', uid('cb-grad'))
        .attr('x1', '0%').attr('x2', '0%')
        .attr('y1', '100%').attr('y2', '0%')
      d3.range(STRESS_COLORS.length).forEach((i) => {
        const t = i / (STRESS_COLORS.length - 1)
        grad.append('stop').attr('offset', `${t * 100}%`).attr('stop-color', stressInterp(t))
      })

      // Arrow markers
      const mkr = (id, color) => defs.append('marker')
        .attr('id', id).attr('viewBox', '0 -4 8 8')
        .attr('refX', 6).attr('refY', 0)
        .attr('markerWidth', 4).attr('markerHeight', 4)
        .attr('orient', 'auto')
        .append('path').attr('d', 'M0,-4L8,0L0,4Z').attr('fill', color)
      mkr(uid('arr-load'), C.ink)

      // Small arrowhead for principal stress vectors
      defs.append('marker')
        .attr('id', `arr-vec-${instanceId}`)
        .attr('viewBox', '0 -3 6 6').attr('refX', 5).attr('refY', 0)
        .attr('markerWidth', 3.5).attr('markerHeight', 3.5).attr('orient', 'auto')
        .append('path').attr('d', 'M0,-3L6,0L0,3Z').attr('fill', 'rgba(255,255,255,0.9)')

      // FoS gradient (only built when safety view is active)
      if (viewMode === 'safety' && yieldPa) {
        const fGrad = defs.append('linearGradient')
          .attr('id', `fos-grad-${instanceId}`)
          .attr('x1', '0%').attr('x2', '0%').attr('y1', '100%').attr('y2', '0%')
        FOS_COLORS.forEach((c, i) => {
          fGrad.append('stop')
            .attr('offset', `${(i / (FOS_COLORS.length - 1)) * 100}%`)
            .attr('stop-color', c)
        })
      }

      const zoomLayer = svg.append('g').attr('class', 'zoom-layer').attr('transform', zoomRef.current)
      const g = zoomLayer.append('g').attr('transform', `translate(${M.left},${M.top})`)

      // Fixed overlay (colorbar, title, caption) — sibling of zoomLayer so it
      // never receives the zoom/pan transform and stays pinned to the panel.
      const gFixed = svg.append('g').attr('class', 'fixed-layer').attr('transform', `translate(${M.left},${M.top})`)

      /* ── Element hover tooltip (shared by contour & per-element rendering) ── */
      const tip = d3.select(tipRef.current)
      const tooltipHtml = (idx) => {
        const vm     = von_mises[idx]
        const strain = strain_mag ? strain_mag[idx] : null
        const fos    = yieldPa && vm > 0 ? yieldPa / vm : null
        const line = (name, value) => `<span>${name}</span><b>${value}</b>`
        return line('Stress', fmtStress(vm)) +
          (strain != null ? line('Strain', strain.toExponential(2)) : '') +
          (fos ? line('Safety factor', fos >= 10 ? Math.round(fos).toLocaleString('en-US') : fos.toFixed(2)) : '')
      }
      const bindElementTooltip = (sel) => {
        sel
          .on('mouseover', (event, elem) => {
            const idx = elements.indexOf(elem)
            tip.style('opacity', 1).html(tooltipHtml(idx))
          })
          .on('mousemove', (event) => {
            const rect = containerRef.current.getBoundingClientRect()
            tip
              .style('left', `${Math.min(event.clientX - rect.left + 14, rect.width - 180)}px`)
              .style('top',  `${Math.max(8, event.clientY - rect.top - 76)}px`)
          })
          .on('mouseout', () => tip.style('opacity', 0))
      }

      /* ── Post-solve stress reveal wave ── */
      // Builds a soft-edged gradient mask that sweeps from the least-displaced
      // ("fixed") end of the structure toward the most-displaced ("loaded")
      // end, so stress colors fade in along the load path rather than
      // appearing all at once. Only built while actively animating (waveT<1);
      // the settled (waveT===1) render skips this entirely so the final
      // state is pixel-identical to the pre-animation rendering.
      let waveMaskId = null
      if (viewMode === 'stress' && waveT < 1) {
        const dispMag = displacements.map(([ux, uy]) => Math.hypot(ux, uy))
        let minIdx = 0, maxIdx = 0
        for (let i = 1; i < dispMag.length; i++) {
          if (dispMag[i] < dispMag[minIdx]) minIdx = i
          if (dispMag[i] > dispMag[maxIdx]) maxIdx = i
        }
        let [gx1, gy1] = pos[minIdx]
        let [gx2, gy2] = pos[maxIdx]
        if (Math.hypot(gx2 - gx1, gy2 - gy1) < 1) {
          // Degenerate (near-uniform displacement) — fall back to a plain
          // left-to-right sweep so the animation still reads as a wave.
          gx1 = ox; gy1 = oy + bH / 2
          gx2 = ox + bW; gy2 = oy + bH / 2
        }

        const gradId = `wave-grad-${instanceId}`
        waveMaskId = `wave-mask-${instanceId}`
        const waveGrad = defs.append('linearGradient')
          .attr('id', gradId)
          .attr('gradientUnits', 'userSpaceOnUse')
          .attr('x1', gx1).attr('y1', gy1).attr('x2', gx2).attr('y2', gy2)

        const band = 0.18
        const clamp01 = (v) => Math.max(0, Math.min(1, v))
        const stops = [
          [0,                              1],
          [clamp01(waveT - band),          1],
          [clamp01(waveT),                 0.45],
          [clamp01(waveT + band * 0.4),    0],
          [1,                              0],
        ]
        stops.forEach(([offset, opacity]) => {
          waveGrad.append('stop')
            .attr('offset', `${offset * 100}%`)
            .attr('stop-color', '#fff')
            .attr('stop-opacity', opacity)
        })

        defs.append('mask').attr('id', waveMaskId).attr('maskUnits', 'userSpaceOnUse')
          .append('rect')
          .attr('x', ox - 60).attr('y', oy - 60)
          .attr('width', bW + 120).attr('height', bH + 120)
          .attr('fill', `url(#${gradId})`)
      }

      /* ── Safety (FoS) rendering ── */
      if (viewMode === 'safety') {
        const safeG = g.append('g').attr('class', 'elements-safety')

        if (!yieldPa) {
          // No yield strength — draw gray mesh with prompt
          safeG.selectAll('path').data(elements).join('path')
            .attr('d', (elem) => polyPath(elem.map((n) => pos[n])))
            .attr('fill', C.muted)
            .attr('stroke', C.hairline).attr('stroke-width', 0.5)
          gFixed.append('text')
            .attr('x', drawW / 2).attr('y', -28)
            .attr('text-anchor', 'middle').attr('fill', C.ink2).attr('font-size', 13)
            .text('Enter a yield strength to see where this part is safe')
        } else {
          const safeSel = safeG.selectAll('path').data(elements).join('path')
            .attr('d', (elem) => polyPath(elem.map((n) => pos[n])))
            .attr('fill', (_, i) => fosColorScale((von_mises[i] > 0 ? yieldPa / von_mises[i] : 4)))
            .attr('stroke', 'rgba(0,0,0,0.12)').attr('stroke-width', 0.3)
          bindElementTooltip(safeSel)
        }

      /* ── Stress rendering ── */
      } else if (useContour) {
        const gridW = nx + 1
        const gridH = ny + 1
        const grid  = new Float64Array(gridW * gridH)
        for (let j = 0; j <= ny; j++)
          for (let i = 0; i <= nx; i++)
            grid[i + (ny - j) * gridW] = node_vm[j * gridW + i] ?? 0

        const thresholds = d3.range(33).map((k) => (k / 32) * colorDomainMax)
        const contourGen = d3.contours().size([gridW, gridH]).thresholds(thresholds).smooth(true)
        const contours   = contourGen(grid)

        // d3 samples sit at cell centers, half a cell in from the grid edge.
        // Undo that offset, then follow the deformed node positions.
        const transform = d3.geoTransform({
          point(gx, gy) {
            const u  = Math.max(0, Math.min(nx, gx - 0.5))
            const v  = ny - Math.max(0, Math.min(ny, gy - 0.5))
            const i  = Math.min(nx - 1, Math.floor(u)), j = Math.min(ny - 1, Math.floor(v))
            const fu = u - i, fv = v - j
            const at = (di, dj, k) => pos[(j + dj) * gridW + i + di][k]
            const mix = (k) => (1 - fv) * ((1 - fu) * at(0, 0, k) + fu * at(1, 0, k)) +
              fv * ((1 - fu) * at(0, 1, k) + fu * at(1, 1, k))
            this.stream.point(mix(0), mix(1))
          },
        })
        const pathFn = d3.geoPath().projection(transform)

        const cg = g.append('g')
        if (waveMaskId) cg.attr('mask', `url(#${waveMaskId})`)
        contours.forEach((c) => {
          cg.append('path').attr('d', pathFn(c))
            .attr('fill', colorScale(c.value)).attr('stroke', 'none')
        })

        g.append('g').selectAll('path').data(elements).join('path')
          .attr('d', (elem) => polyPath(elem.map((n) => pos[n])))
          .attr('fill', 'none')
          .attr('stroke', 'rgba(0,0,0,0.08)')
          .attr('stroke-width', 0.5)

        if (yieldPa) {
          const fosG = g.append('g').attr('class', 'fos-overlay')
          elements.forEach((elem, i) => {
            if (von_mises[i] <= yieldPa) return
            const pts = elem.map((n) => pos[n])
            fosG.append('path')
              .attr('d', polyPath(pts))
              .attr('class', 'fos-fail-elem')
              .attr('fill', 'rgba(220,38,38,0.55)')
              .attr('stroke', '#ef4444')
              .attr('stroke-width', 0.8)
          })
        }

        // Invisible hit-test layer on top — the contour fill below it is its
        // own set of paths (one per threshold band, not per element), so
        // element-level hover needs a dedicated transparent overlay.
        const hitSel = g.append('g').attr('class', 'hit-layer')
          .selectAll('path').data(elements).join('path')
          .attr('d', (elem) => polyPath(elem.map((n) => pos[n])))
          .attr('fill', 'transparent')
          .attr('stroke', 'none')
        bindElementTooltip(hitSel)

      } else {
        // Per-element coloring (used for shaped/masked geometries and mesh/deformed views)
        const showStress = viewMode === 'deformed' || viewMode === 'stress'

        if (viewMode === 'deformed' && !showOriginal) {
          g.append('g').selectAll('path').data(elements).join('path')
            .attr('d', (elem) => polyPath(elem.map((n) => [toX(nodes[n][0]), toY(nodes[n][1])])))
            .attr('fill', 'none')
            .attr('stroke', C.ghost)
            .attr('stroke-width', 0.8)
            .attr('stroke-dasharray', '3 2')
        }

        const elemGroup = g.append('g').attr('class', 'elements')
        if (waveMaskId) elemGroup.attr('mask', `url(#${waveMaskId})`)
        const elemSel = elemGroup.selectAll('path').data(elements).join('path')
          .attr('d', (elem) => polyPath(elem.map((n) => pos[n])))
          .attr('fill', (elem, i) => {
            if (!showStress) return C.meshFill
            const avg = elem.reduce((s, n) => s + (node_vm[n] ?? 0), 0) / elem.length
            return colorScale(avg)
          })
          .attr('stroke', showStress ? 'rgba(0,0,0,0.15)' : C.meshStroke)
          .attr('stroke-width', showStress ? 0.3 : 0.7)
          .attr('opacity', useUndeformed && viewMode !== 'deformed' ? 0.85 : 1)

        if (yieldPa && (showStress || viewMode === 'undeformed')) {
          const fosG = g.append('g').attr('class', 'fos-overlay')
          elements.forEach((elem, i) => {
            if (von_mises[i] <= yieldPa) return
            const pts = elem.map((n) => pos[n])
            fosG.append('path')
              .attr('d', polyPath(pts))
              .attr('class', 'fos-fail-elem')
              .attr('fill', 'rgba(220,38,38,0.58)')
              .attr('stroke', '#ef4444')
              .attr('stroke-width', 0.8)
          })
        }

        if (showStress) bindElementTooltip(elemSel)
      } // end else (per-element)

      /* ── Failed element overlay (crack propagation) ── */
      if (crackFailedElems?.size > 0) {
        const failG = g.append('g').attr('class', 'failed-elements')
        elements.forEach((elem, i) => {
          if (!crackFailedElems.has(i)) return
          failG.append('path')
            .attr('d', polyPath(elem.map((n) => pos[n])))
            .attr('fill', C.failed)
            .attr('stroke', C.failed)
            .attr('stroke-width', 0.8)
        })
      }

      /* ── Crack notch symbol ── */
      if (crackElemIdx !== null && crackElemIdx !== undefined && crackElemIdx >= 0 && crackElemIdx < elements.length) {
        const cElem = elements[crackElemIdx]
        const cx = cElem.reduce((s, n) => s + pos[n][0], 0) / cElem.length
        const cy = cElem.reduce((s, n) => s + pos[n][1], 0) / cElem.length
        const ns = Math.max(8, Math.sqrt((bW * bH) / Math.max(elements.length, 1)) * 0.55)
        const notchPath = `M${cx - ns / 2},${cy - ns / 2}L${cx},${cy + ns / 2}L${cx + ns / 2},${cy - ns / 2}`
        const notchG = g.append('g').attr('class', 'crack-notch')
        notchG.append('path')
          .attr('d', notchPath)
          .attr('fill', 'none').attr('stroke', 'rgba(255,60,60,0.35)').attr('stroke-width', 7)
          .attr('stroke-linejoin', 'miter')
        notchG.append('path')
          .attr('d', notchPath)
          .attr('fill', 'none').attr('stroke', '#FFFFFF').attr('stroke-width', 2.2)
          .attr('stroke-linejoin', 'miter').attr('stroke-linecap', 'round')
      }

      /* ── Hole outline ── */
      if (hole && useUndeformed) {
        g.append('circle')
          .attr('cx', toX(hole.cx)).attr('cy', toY(hole.cy)).attr('r', hole.r * sc)
          .attr('fill', C.bg)
          .attr('stroke', C.hairline).attr('stroke-width', 1.5)
      }

      /* ── Boundary conditions ── */
      const bcG = g.append('g').attr('class', 'bc')

      // A wall is a line with hatching on the side facing away from the part.
      const drawWall = (x1, y1, x2, y2, nxDir, nyDir) => {
        const len = Math.hypot(x2 - x1, y2 - y1)
        const tx = (x2 - x1) / len, ty = (y2 - y1) / len
        const n = Math.max(3, Math.round(len / 11))
        for (let k = 0; k < n; k++) {
          const a = (k + 0.9) * (len / n)
          bcG.append('line')
            .attr('x1', x1 + tx * a).attr('y1', y1 + ty * a)
            .attr('x2', x1 + tx * (a - 8) + nxDir * 9).attr('y2', y1 + ty * (a - 8) + nyDir * 9)
            .attr('stroke', C.ink2).attr('stroke-width', 1)
        }
        bcG.append('line')
          .attr('x1', x1).attr('y1', y1).attr('x2', x2).attr('y2', y2)
          .attr('stroke', C.ink).attr('stroke-width', 2.5).attr('stroke-linecap', 'round')
      }
      const leftWall  = () => drawWall(ox - 2, oy, ox - 2, oy + bH, -1, 0)
      const rightWall = () => drawWall(ox + bW + 2, oy, ox + bW + 2, oy + bH, 1, 0)

      const drawPin = (nx_, ny_) => {
        const sx = toX(nx_), sy_ = toY(ny_)
        bcG.append('polygon')
          .attr('points', `${sx},${sy_} ${sx - 9},${sy_ + 14} ${sx + 9},${sy_ + 14}`)
          .attr('fill', C.ink).attr('stroke', C.ink).attr('stroke-width', 0.8)
        bcG.append('line')
          .attr('x1', sx - 12).attr('y1', sy_ + 15)
          .attr('x2', sx + 12).attr('y2', sy_ + 15)
          .attr('stroke', C.ink).attr('stroke-width', 2)
      }

      const drawRoller = (nx_, ny_) => {
        const sx = toX(nx_), sy_ = toY(ny_)
        bcG.append('polygon')
          .attr('points', `${sx},${sy_} ${sx - 9},${sy_ + 12} ${sx + 9},${sy_ + 12}`)
          .attr('fill', C.bg).attr('stroke', C.ink).attr('stroke-width', 1.5)
        bcG.append('circle').attr('cx', sx - 5).attr('cy', sy_ + 16).attr('r', 3).attr('fill', C.ink)
        bcG.append('circle').attr('cx', sx + 5).attr('cy', sy_ + 16).attr('r', 3).attr('fill', C.ink)
      }

      if (['cantilever', 'beam_hole', 'plate_hole'].includes(problem_type)) {
        leftWall()
      } else if (problem_type === 'simply_supported') {
        drawPin(0, 0); drawRoller(geomW, 0)
      } else if (problem_type === 'fixed_fixed') {
        leftWall(); rightWall()
      } else if (problem_type === 'l_bracket') {
        drawWall(ox, oy - 2, toX(geomW * L_BRACKET_LEG_FRAC), oy - 2, 0, -1)
      } else if (problem_type === 't_beam') {
        const webX1 = geomW * (0.5 - T_BEAM_WEB_FRAC / 2)
        const webX2 = geomW * (0.5 + T_BEAM_WEB_FRAC / 2)
        drawPin(webX1, 0)
        drawRoller(webX2, 0)
      } else if (isCustom) {
        supports.forEach(({ kind, type, nodes: on, outward }) => {
          const [ax, ay] = pos[on[0]], [bx, by] = pos[on[on.length - 1]]
          const nX = outward[0], nY = -outward[1]
          if (kind === 'corner') {
            const s = nY < -0.01 ? -1 : 1
            bcG.append('path')
              .attr('d', `M${ax},${ay}L${ax - 9},${ay + s * 14}H${ax + 9}Z`)
              .attr('fill', type === 'fixed' ? C.ink : C.bg).attr('stroke', C.ink).attr('stroke-width', 1.5)
            if (type === 'sliding') [-5, 5].forEach((dx) => bcG.append('circle')
              .attr('cx', ax + dx).attr('cy', ay + s * 18).attr('r', 3).attr('fill', C.ink))
          } else if (type === 'fixed') {
            drawWall(ax + nX * 2, ay + nY * 2, bx + nX * 2, by + nY * 2, nX, nY)
          } else {
            const count = Math.max(2, Math.round(Math.hypot(bx - ax, by - ay) / 20))
            d3.range(count).forEach((k) => {
              const t = (k + 0.5) / count
              bcG.append('circle')
                .attr('cx', ax + (bx - ax) * t + nX * 6).attr('cy', ay + (by - ay) * t + nY * 6).attr('r', 4)
                .attr('fill', C.bg).attr('stroke', C.ink).attr('stroke-width', 1.5)
            })
            bcG.append('line')
              .attr('x1', ax + nX * 12).attr('y1', ay + nY * 12).attr('x2', bx + nX * 12).attr('y2', by + nY * 12)
              .attr('stroke', C.ink).attr('stroke-width', 2)
          }
        })
      }

      /* ── Load arrows ── */
      const loadG = g.append('g')

      const drawArrow = (x1, y1, x2, y2, label) => {
        loadG.append('line')
          .attr('x1', x1).attr('y1', y1).attr('x2', x2).attr('y2', y2)
          .attr('stroke', C.ink).attr('stroke-width', 2.2)
          .attr('marker-end', `url(#${uid('arr-load')})`)
        if (label) {
          loadG.append('text')
            .attr('x', x1).attr('y', y1 - 6)
            .attr('fill', C.ink).attr('font-size', 12).attr('font-weight', 600)
            .attr('text-anchor', 'middle')
            .text(label)
        }
      }

      const arrowLen = 34
      const isRectDistributed = load_type === 'distributed' &&
        ['cantilever', 'simply_supported', 'fixed_fixed'].includes(problem_type)

      // Force vector (fx, fy) is in FEM coordinates (y-up); screen space is
      // y-down, so the y component is flipped when projecting the direction.
      const drawCustomLoadArrow = (nodeIdx, fx, fy) => {
        const mag = Math.hypot(fx, fy)
        if (mag < 1e-9 || nodeIdx < 0 || nodeIdx >= nodes.length) return
        const [px, py] = pos[nodeIdx]
        const dirX = fx / mag, dirY = -fy / mag
        drawArrow(
          px - dirX * arrowLen, py - dirY * arrowLen,
          px - dirX * 3,        py - dirY * 3,
          fmtForce(mag),
        )
      }

      const label = (x, y, text, anchor = 'middle') => loadG.append('text')
        .attr('x', x).attr('y', y).attr('text-anchor', anchor)
        .attr('fill', C.ink).attr('font-size', 12).attr('font-weight', 600)
        .attr('stroke', C.bg).attr('stroke-width', 3).attr('paint-order', 'stroke')
        .text(text)

      const up = params.load > 0

      // Vertical load at one spot; the arrow always ends on the part.
      const drawVertical = ([x, y], text) => {
        const from = up ? y + arrowLen : y - arrowLen
        drawArrow(x, from, x, up ? y + 3 : y - 3)
        if (text) label(x, up ? from + 15 : from - 7, text)
      }

      // Evenly spread load along the top edge, following the bent shape
      const drawSpread = (text) => {
        const count = Math.min(10, Math.max(4, Math.round(bW / 60)))
        const tips = d3.range(count + 1).map((k) => nodeNear((k / count) * geomW, geomH))
        loadG.append('path')
          .attr('d', d3.line()(tips.map(([x, y]) => [x, y - arrowLen])))
          .attr('fill', 'none').attr('stroke', C.ink).attr('stroke-width', 1.8)
        tips.forEach(([x, y]) => (up
          ? drawArrow(x, y - 3, x, y - arrowLen + 2)
          : drawArrow(x, y - arrowLen, x, y - 3)))
        const [mx, my] = tips[Math.floor(count / 2)]
        label(mx, my - arrowLen - 8, text)
      }

      const total  = fmtForce(params.load)
      const spread = `${total} spread evenly`

      if (loadType === 'custom') {
        (customLoads || []).forEach((l) => drawCustomLoadArrow(l.node, l.fx, l.fy))

      } else if (isRectDistributed || problem_type === 't_beam') {
        drawSpread(spread)

      } else if (problem_type === 'cantilever' || problem_type === 'beam_hole') {
        drawVertical(nodeNear(geomW, geomH / 2), total)

      } else if (problem_type === 'simply_supported') {
        drawVertical(nodeNear(geomW / 2, geomH), total)

      } else if (problem_type === 'fixed_fixed') {
        drawVertical(nodeNear(geomW / 2, geomH / 2), total)

      } else if (problem_type === 'plate_hole') {
        d3.range(5).forEach((k) => {
          const [x, y] = nodeNear(geomW, (k / 4) * geomH)
          drawArrow(x + 2, y, x + arrowLen, y)
        })
        const [x, y] = nodeNear(geomW, geomH)
        label(x + arrowLen / 2, y - 14, total)

      } else if (problem_type === 'l_bracket') {
        drawVertical(nodeNear(geomW, (geomH * L_BRACKET_LEG_FRAC) / 2), total)

      } else if (isCustom) {
        loads.forEach(({ nodes: on, fx, fy, outward }, li) => {
          const mag = Math.hypot(fx, fy)
          if (mag === 0) return
          const dx = fx / mag, dy = -fy / mag
          const across = (fx * outward[0] + fy * outward[1]) / mag // 1 pulls away, -1 pushes in
          const pts = on.map((n) => pos[n])
          const at = (t) => {
            const f = t * (pts.length - 1), k = Math.min(pts.length - 2, Math.floor(f))
            return [0, 1].map((c) => pts[k][c] + (pts[k + 1][c] - pts[k][c]) * (f - k))
          }
          const len = Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1])
          // A load running along the edge sits beside it so the arrows stay readable
          const beside = pts.length > 1 && Math.abs(across) < 0.3
          const count  = Math.max(1, Math.round(len / (beside ? 48 : 36)))
          const spots  = pts.length === 1 ? pts : d3.range(count).map((k) => at((k + 0.5) / count))
          const arrows = spots.map(([x, y]) => {
            if (beside) {
              const [cx, cy] = [x + outward[0] * 11, y - outward[1] * 11]
              return [cx - dx * 17, cy - dy * 17, cx + dx * 17, cy + dy * 17]
            }
            return across > 0.01
              ? [x + dx * 3, y + dy * 3, x + dx * arrowLen, y + dy * arrowLen]
              : [x - dx * arrowLen, y - dy * arrowLen, x - dx * 3, y - dy * 3]
          })
          arrows.forEach((a) => drawArrow(...a))
          if (li > 0) return
          const text = `${fmtForce(mag)}${loads.length > 1 ? ' each' : ''}`
          if (beside && Math.abs(outward[0]) > 0.7) {
            const [x1, y1, x2, y2] = arrows[Math.floor(arrows.length / 2)]
            const side = Math.sign(outward[0])
            label((x1 + x2) / 2 + side * 9, (y1 + y2) / 2 + 4, text, side > 0 ? 'start' : 'end')
            return
          }
          const [x1, y1, x2, y2] = d3.least(arrows, (a) => Math.min(a[1], a[3]))
          label((x1 + x2) / 2, Math.min(y1, y2) - 9, text)
        })
      }

      /* ── Custom load placement — click any node to add/edit a load ── */
      if (loadType === 'custom' && typeof setCustomLoads === 'function') {
        const loadedSet = new Set((customLoads || []).map((l) => l.node))
        const hitG = g.append('g').attr('class', 'node-load-hit-layer')
        hitG.selectAll('circle').data(nodes.map((_, i) => i)).join('circle')
          .attr('cx', (i) => pos[i][0])
          .attr('cy', (i) => pos[i][1])
          .attr('r', (i) => loadedSet.has(i) ? 5.5 : 3.5)
          .attr('class', (i) => `node-load-hit${loadedSet.has(i) ? ' loaded' : ''}`)
          .on('click', (event, i) => {
            event.stopPropagation()
            const rect = containerRef.current.getBoundingClientRect()
            const screenX = event.clientX - rect.left
            const screenY = event.clientY - rect.top
            if (!(customLoads || []).some((l) => l.node === i)) {
              setCustomLoads([...(customLoads || []), { node: i, fx: 0, fy: -10000 }])
            }
            setEditingLoad({ node: i, x: screenX, y: screenY })
          })
      }

      /* ── Crack placement hit overlay ── */
      if (crackPlacementActive && typeof onCrackPlace === 'function') {
        const crackHitG = g.append('g').attr('class', 'crack-hit-layer')
        crackHitG.selectAll('path').data(elements.map((_, i) => i)).join('path')
          .attr('d', (i) => polyPath(elements[i].map((n) => pos[n])))
          .attr('fill', 'transparent')
          .attr('stroke', 'rgba(255,90,90,0.22)')
          .attr('stroke-width', 0.8)
          .attr('cursor', 'crosshair')
          .on('click', (event, i) => {
            event.stopPropagation()
            const elem = elements[i]
            const centX = elem.reduce((s, n) => s + nodes[n][0], 0) / elem.length
            const centY = elem.reduce((s, n) => s + nodes[n][1], 0) / elem.length
            onCrackPlace(i, centX, centY)
          })
      }

      /* ── Annotation callouts ── */
      if (showPeaks && !compact && max_displacement > 0 && ['stress', 'deformed'].includes(viewMode) && !showOriginal) {
        const annotG = g.append('g').attr('class', 'annotations')
        const placed = []

        // Bubbles sit in the margin above or below the part, never on it.
        const drawCallout = (nodeIdx, name, value, shift) => {
          if (nodeIdx < 0 || nodeIdx >= nodes.length) return
          const [px, py] = pos[nodeIdx]
          const boxW = Math.max(name.length * 6.3, value.length * 7.8) + 22
          const boxH = 40
          const above = py < oy + bH / 2
          const ys = pos.map((p) => p[1])
          const by = above
            ? Math.max(8 - M.top, Math.min(...ys) - boxH - 50)
            : Math.min(drawH + M.bottom - boxH - 28, Math.max(...ys) + 30)
          const minX = 8 - M.left, maxX = drawW - boxW + 16
          let bx = Math.max(minX, Math.min(maxX, px + shift - boxW / 2))
          const clash = placed.find((b) => b.above === above && Math.abs(b.bx - bx) < Math.max(b.boxW, boxW) + 8)
          if (clash) bx = clash.bx - boxW - 8 >= minX ? clash.bx - boxW - 8 : clash.bx + clash.boxW + 8
          placed.push({ bx, boxW, above })

          annotG.append('line')
            .attr('x1', px).attr('y1', py)
            .attr('x2', Math.max(bx + 12, Math.min(bx + boxW - 12, px))).attr('y2', above ? by + boxH : by)
            .attr('stroke', C.ink).attr('stroke-width', 1)
          annotG.append('rect')
            .attr('x', bx).attr('y', by).attr('width', boxW).attr('height', boxH).attr('rx', 9)
            .attr('fill', C.bubble).attr('stroke', C.bubbleStroke)
          annotG.append('text').attr('x', bx + 11).attr('y', by + 16)
            .attr('fill', C.ink2).attr('font-size', 11).text(name)
          annotG.append('text').attr('x', bx + 11).attr('y', by + 32)
            .attr('fill', C.ink).attr('font-size', 13).attr('font-weight', 600).text(value)
          annotG.append('circle').attr('cx', px).attr('cy', py).attr('r', 4.5)
            .attr('fill', '#ffffff').attr('stroke', '#1d1d1f').attr('stroke-width', 2)
        }

        drawCallout(max_disp_node_idx, 'Moves most', fmtDisp(max_displacement), 70)
        drawCallout(max_vm_node_idx, 'Peak stress', fmtStress(max_von_mises), -70)
      }

      /* ── Colorbar ── */
      if (viewMode !== 'undeformed' && (viewMode !== 'safety' || yieldPa)) {
        const safety = viewMode === 'safety'
        const cbW = 10
        const cbH = Math.min(drawH, compact ? 160 : 240)
        const cbX = drawW + M.right - (compact ? 50 : 66)
        const cbY = (drawH - cbH) / 2
        const top = safety ? 4 : colorDomainMax
        const cbScale = d3.scaleLinear().domain([0, top]).range([cbY + cbH, cbY])
        const unit = top >= 1e6 ? ['MPa', 1e6] : ['kPa', 1e3]
        const tick = safety
          ? (v) => (v === 4 ? '4+' : String(v))
          : (v) => Number((v / unit[1]).toPrecision(3)).toLocaleString('en-US')

        gFixed.append('text')
          .attr('x', cbX).attr('y', cbY - 14)
          .attr('fill', C.ink2).attr('font-size', 11)
          .text(safety ? 'Safety' : unit[0])
        gFixed.append('rect')
          .attr('x', cbX).attr('y', cbY).attr('width', cbW).attr('height', cbH).attr('rx', cbW / 2)
          .attr('fill', `url(#${uid(safety ? 'fos-grad' : 'cb-grad')})`)
        d3.range(5).map((i) => (i / 4) * top).forEach((v) => {
          gFixed.append('text')
            .attr('x', cbX + cbW + 8).attr('y', cbScale(v) + 4)
            .attr('fill', C.ink2).attr('font-size', 11)
            .text(tick(v))
        })

        const limit = safety ? 1 : yieldPa
        if (limit <= top && limit > 0) {
          const ty = cbScale(limit)
          gFixed.append('line')
            .attr('x1', cbX - 5).attr('y1', ty).attr('x2', cbX + cbW + 5).attr('y2', ty)
            .attr('stroke', C.ink).attr('stroke-width', 2)
          gFixed.append('text')
            .attr('x', cbX - 9).attr('y', ty + 4).attr('text-anchor', 'end')
            .attr('fill', C.ink).attr('font-size', 11).attr('font-weight', 600)
            .text('Yield')
        }
      }

      /* ── Principal stress vectors ── */
      if (showVectors && stresses?.length > 0 && ['stress', 'deformed'].includes(viewMode)) {
        const vecG     = g.append('g').attr('class', 'stress-vectors')
        const maxVM    = max_von_mises || 1
        const density  = vectorDensity ?? 2
        // Arrow length scaled to roughly 70% of average element dimension
        const avgElemSize = Math.sqrt((bW * bH) / Math.max(elements.length, 1))
        const maxArrowLen = avgElemSize * 0.7

        elements.forEach((elem, i) => {
          if (i % density !== 0) return
          const s = stresses[i]
          if (!s) return
          const [sx, sy, txy] = s

          // Max principal stress magnitude and direction
          const R      = Math.sqrt(((sx - sy) / 2) ** 2 + txy ** 2)
          const sigma1 = (sx + sy) / 2 + R
          const len    = (Math.abs(sigma1) / maxVM) * maxArrowLen
          if (len < 1.5) return

          const theta = 0.5 * Math.atan2(2 * txy, sx - sy)  // angle from x-axis

          // Centroid in screen space
          const cx = elem.reduce((sum, n) => sum + pos[n][0], 0) / elem.length
          const cy = elem.reduce((sum, n) => sum + pos[n][1], 0) / elem.length

          // SVG y is flipped relative to FEM y
          const dx = Math.cos(theta) * len
          const dy = -Math.sin(theta) * len

          vecG.append('line')
            .attr('x1', cx).attr('y1', cy)
            .attr('x2', cx + dx).attr('y2', cy + dy)
            .attr('stroke', sigma1 > 0 ? 'rgba(255,255,255,0.82)' : 'rgba(160,200,255,0.82)')
            .attr('stroke-width', 1.1)
            .attr('marker-end', `url(#arr-vec-${instanceId})`)
        })
      }

      /* ── Caption ── */
      const caption = [
        isCustom ? `${elements.length} triangles` : `${+geomW.toPrecision(4)} × ${+geomH.toPrecision(4)} m`,
        !isCustom && `${nx} × ${ny} mesh`,
        !useUndeformed && max_displacement > 0 && `movement shown ×${Math.round(animDispScale).toLocaleString('en-US')}`,
      ].filter(Boolean).join('  ·  ')
      gFixed.append('text')
        .attr('x', compact ? drawW / 2 : -M.left + 16).attr('y', drawH + M.bottom - 14)
        .attr('text-anchor', compact ? 'middle' : 'start')
        .attr('fill', C.ink2).attr('font-size', compact ? 11 : 12)
        .text(caption)
    } // end drawFrame

    // ── Animation ────────────────────────────────────────────────
    // Re-created on every redraw so it always closes over the current
    // dispScale/drawFrame; exposed via a ref so the Replay button (which
    // lives outside this effect) can re-trigger it on demand.
    const runWaveAnimation = () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
      const start    = performance.now()
      const duration = 900
      const loop = (now) => {
        newSolvePendingRef.current = false
        const t    = Math.max(0, Math.min(1, (now - start) / duration))
        const ease = 1 - Math.pow(1 - t, 3)
        drawFrame(dispScale, ease)
        if (t < 1) animFrameRef.current = requestAnimationFrame(loop)
        else animFrameRef.current = null
      }
      animFrameRef.current = requestAnimationFrame(loop)
    }
    replayWaveRef.current = viewMode === 'stress' ? runWaveAnimation : null

    settleRef.current = () => {
      if (!animFrameRef.current) return
      cancelAnimationFrame(animFrameRef.current)
      animFrameRef.current = null
      drawFrame(dispScale, 1)
    }

    if (isNewSolve && viewMode === 'deformed' && !showOriginal) {
      const start    = performance.now()
      const duration = 650
      const loop = (now) => {
        newSolvePendingRef.current = false
        const t    = Math.max(0, Math.min(1, (now - start) / duration))
        const ease = 1 - Math.pow(1 - t, 3)
        drawFrame(dispScale * ease)
        if (t < 1) animFrameRef.current = requestAnimationFrame(loop)
        else animFrameRef.current = null
      }
      animFrameRef.current = requestAnimationFrame(loop)
    } else if (isNewSolve && viewMode === 'stress') {
      runWaveAnimation()
    } else {
      drawFrame(dispScale, 1)
    }

    return () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current)
        animFrameRef.current = null
      }
    }
  }, [meshData, viewMode, dispScale, params, showOriginal, yieldStrength, compact, loadType, customLoads, showVectors, vectorDensity, crackPlacementActive, crackElemIdx, crackFailedElems, onCrackPlace,
    crackMode, theme, scaleToYield, showPeaks, size])

  const editingEntry = editingLoad && (customLoads || []).find((l) => l.node === editingLoad.node)

  const patchLoad = (patch) => {
    setCustomLoads(customLoads.map((l) => (l.node === editingLoad.node ? { ...l, ...patch } : l)))
  }
  const removeLoad = () => {
    setCustomLoads(customLoads.filter((l) => l.node !== editingLoad.node))
    setEditingLoad(null)
  }

  useImperativeHandle(ref, () => ({
    exportPng: handleExport,
    exportReport: handleExportReport,
    resetView: handleResetView,
    replay: () => replayWaveRef.current?.(),
  }))

  // Keep the editor inside the canvas, whichever node was clicked
  const editorPos = editingLoad && {
    left: Math.max(8, Math.min(editingLoad.x + 16, size.w - 248)),
    top:  Math.max(8, Math.min(editingLoad.y - 20, size.h - 200)),
  }

  return (
    <div ref={containerRef} className="mesh-viewer">
      <svg ref={svgRef} role="img" aria-label="Analysis result drawing" />
      <div ref={tipRef} className="fem-tooltip" />
      {loadType === 'custom' && editingEntry && (
        <div className="load-editor" style={editorPos}>
          <h3>Load at this point</h3>
          <NumberRow label="Right (+) / left (−)" unit="kN" step={1} value={editingEntry.fx / 1000}
            onChange={(v) => patchLoad({ fx: v * 1000 })} />
          <NumberRow label="Up (+) / down (−)" unit="kN" step={1} value={editingEntry.fy / 1000}
            onChange={(v) => patchLoad({ fy: v * 1000 })} />
          <div className="load-editor-actions">
            <button className="btn btn-destructive" onClick={removeLoad}>Remove</button>
            <button className="btn btn-primary" onClick={() => setEditingLoad(null)}>Done</button>
          </div>
        </div>
      )}
    </div>
  )
})

export default MeshViewer
