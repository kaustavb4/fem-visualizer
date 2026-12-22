import { useEffect, useRef, useState, useId, forwardRef, useImperativeHandle } from 'react'
import * as d3 from 'd3'
import { QuantityRow } from './ui'
import { SAFETY_TICKS, contourPaths, elementsOver, peakWarning, planContours, resultField, safetyField } from '../results'
import { PROBLEMS, matchMaterial, pointsUp, reactionName, yieldPascals } from '../problems'
import { dispUnit, fmtDisp, fmtFactor, fmtForce, fmtLength, fmtMass, fmtMoment, fmtStress, fmtTick, stressUnit } from '../units'

// top/bottom leave room for the callouts, right for the color legend
const M_FULL    = { top: 92, right: 124, bottom: 116, left: 48 }
const M_COMPACT = { top: 56, right: 78, bottom: 44, left: 32 }

// The drawing is exported as a standalone image, so it uses literal colors
// instead of CSS variables. Keep `bg` in step with --canvas in App.css.
const PALETTES = {
  light: {
    bg: '#ffffff', ink: '#1d1d1f', ink2: '#6e6e73', hairline: 'rgba(0,0,0,0.12)',
    meshFill: '#eef3fa', meshStroke: '#7d8ea6', ghost: 'rgba(0,0,0,0.3)',
    bubble: '#ffffff', bubbleStroke: 'rgba(0,0,0,0.16)', muted: '#e3e3e8', failed: '#1d1d1f', react: '#1a7f37',
  },
  dark: {
    bg: '#1c1c1e', ink: '#f5f5f7', ink2: '#a1a1a6', hairline: 'rgba(255,255,255,0.16)',
    meshFill: '#26303d', meshStroke: '#74869e', ghost: 'rgba(255,255,255,0.35)',
    bubble: '#2c2c2e', bubbleStroke: 'rgba(255,255,255,0.2)', muted: '#3a3a3c', failed: '#000000', react: '#30d158',
  },
}
const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif"

const loadDirectionName = ({ fx, fy, push }) => (push != null ? 'Into the part' : Math.abs(fx) > Math.abs(fy)
  ? (fx > 0 ? 'Right' : 'Left') : (fy > 0 ? 'Up' : 'Down'))

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

// Share of the width and height taken by the L-bracket's legs, as in fem.py
const L_BRACKET_LEG_FRAC = 0.35
const T_BEAM_WEB_FRAC = 0.25

const MeshViewer = forwardRef(function MeshViewer({
  meshData, viewMode, dispScale, params, showOriginal, yieldStrength, compact,
  loadType, customLoads, setCustomLoads,
  showVectors, vectorDensity,
  crackMode, crackPlacementActive, crackElemIdx, crackFailedElems, onCrackPlace,
  theme, scaleTop, units, showPeaks = true, resultType = 'vm', showReactions, animate,
}, ref) {
  const svgRef          = useRef(null)
  const containerRef    = useRef(null)
  const tipRef          = useRef(null)
  const animFrameRef    = useRef(null)
  const zoomRef         = useRef(d3.zoomIdentity)
  const zoomBehaviorRef = useRef(null)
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

  // Readings pinned by clicking the part, as node indices of the current mesh
  const [pins, setPins] = useState([])
  useEffect(() => { setPins((p) => (p.length ? [] : p)) }, [meshData?.problem_type, meshData?.nodes.length])
  const canPin = !crackMode && loadType !== 'custom'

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

    const drawTable = (headers, rows, x, startY, colWidths, rowH = 6) => {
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
          doc.text(doc.splitTextToSize(String(cell), colWidths[i] - 5)[0], tx + 2.5, ty + rowH - 2)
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

    const drawFooter = () => {
      doc.setDrawColor(210, 210, 210)
      doc.setLineWidth(0.2)
      doc.line(MARGIN, PAGE_H - 14, PAGE_W - MARGIN, PAGE_H - 14)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8)
      doc.setTextColor(160, 160, 160)
      doc.text('Generated by FEM Visualizer', PAGE_W / 2, PAGE_H - 9, { align: 'center' })
    }

    let y = MARGIN

    // Start a new page when a section's title and table would not fit
    const makeRoom = (rowCount) => {
      if (y + 5 + (rowCount + 1) * 6 <= PAGE_H - 18) return
      drawFooter()
      doc.addPage()
      y = MARGIN + 4
    }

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
    const paramRows = [
      ['Problem Type',          probLabel],
      ['Material',              materialLabel],
      ["Young's Modulus (E)",   `${(params.E / 1e9).toFixed(1)} GPa`],
      ['Poisson\'s Ratio',  params.nu.toFixed(2)],
      ...(isCustomShape ? [
        ['Mesh', `${meshData.elements.length} six-node triangles`],
        ['Supports', meshData.supports.map((s) => `${s.type} ${s.kind}`).join(', ')],
        ['Holes', meshData.holes.length ? meshData.holes.map((h) => fmtLength(2 * h.r)).join(', ') : 'None'],
        ['Load Direction', meshData.loads.length ? loadDirectionName(meshData.loads[0]) : 'None on edges'],
      ] : [
        ['Width',  fmtLength(params.width)],
        ['Height', fmtLength(params.height)],
        ...(meshData.holes?.length ? [['Hole diameter', fmtLength(2 * meshData.holes[0].r)]] : []),
        ...(params.fillet > 0 && !crackMode ? [['Inside corner radius', fmtLength(params.fillet)]] : []),
        ['Mesh',   meshData.element === 'T6' ? `${meshData.elements.length} six-node triangles` : `${meshData.nx}×${meshData.ny} four-node rectangles`],
      ]),
      ['Thickness', fmtLength(params.thickness)],
      ['Mass', `${fmtMass(meshData.area * params.thickness * params.density)}${params.self_weight ? ' (its weight is included as a load)' : ''}`],
      ['Load Magnitude', isCustomShape
        ? meshData.loads.length ? `${fmtForce(Math.hypot(meshData.loads[0].fx, meshData.loads[0].fy))} on ${meshData.loads.length} place(s)`
          : `${(customLoads || []).length} custom load(s)`
        : fmtForce(params.load)],
      ['Load Type',      ltLabel],
    ]
    makeRoom(paramRows.length)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(0, 0, 0)
    doc.text('Input Parameters', MARGIN, y)
    y += 5
    y = drawTable(['Parameter', 'Value'], paramRows, MARGIN, y, [72, 106])
    y += 10

    // ── Analysis results ──
    const force = (v) => `${v < 0 ? '-' : ''}${fmtForce(v)}`
    const warning = peakWarning(meshData)
    const resultRows = [
      ['Max Displacement',      fmtDisp(meshData.max_displacement)],
      ['Peak Von Mises Stress', fmtStress(meshData.max_von_mises)],
      ...(warning ? [['Note on the peak', peakWarning(meshData).split(/ and grows| \(/)[0] + ': approximate']] : []),
      ...(meshData.reactions || []).map((r) => [`${reactionName(r)} Force`, `X ${force(r.fx)}, Y ${force(r.fy)}, moment ${fmtMoment(r.moment)}`]),
      ['Nodes',                 meshData.node_count.toLocaleString()],
      ['Elements',              meshData.elements.length.toLocaleString()],
      ['Degrees of Freedom',    meshData.dofs.toLocaleString()],
    ]
    makeRoom(resultRows.length)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(0, 0, 0)
    doc.text('Analysis Results', MARGIN, y)
    y += 5
    y = drawTable(['Metric', 'Value'], resultRows, MARGIN, y, [72, 106])
    y += 10

    // ── Factor of safety (optional) ──
    const yPa = yieldPascals(yieldStrength)
    if (yPa) {
      const minFoS       = yPa / meshData.max_von_mises
      const failingCount = elementsOver(meshData, yPa).length
      const status       = minFoS >= 1.5 ? 'OK' : minFoS >= 1.0 ? 'MARGINAL' : 'FAIL'

      const fosRows = [
        ['Yield Strength',        fmtStress(yPa)],
        ['Min Factor of Safety',  minFoS.toFixed(3)],
        ['Status',                status],
        ['Failing Elements',      failingCount.toString()],
      ]
      makeRoom(fosRows.length)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(10)
      doc.setTextColor(0, 0, 0)
      doc.text('Factor of Safety', MARGIN, y)
      y += 5
      y = drawTable(['Parameter', 'Value'], fosRows, MARGIN, y, [72, 106])
    }

    drawFooter()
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
      nx, ny, nodes, elements, displacements, von_mises, strain_mag, stresses,
      max_von_mises, max_displacement, max_disp_node_idx,
      problem_type, load_type, supports, loads,
    } = meshData

    const isCustom = problem_type === 'custom'
    const fromOutline = !!supports // triangles, with its supports and loads listed in the result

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

    const yieldPa = yieldPascals(yieldStrength)
    const safety  = viewMode === 'safety'
    const useUndeformed = viewMode === 'undeformed' || (viewMode === 'deformed' && showOriginal) || crackMode
    const field = safety && yieldPa ? safetyField(meshData, yieldPa) : resultField(meshData, crackMode ? 'vm' : resultType, scaleTop)
    const noStress = !(max_von_mises > 0)
    const over = yieldPa && field.id === 'vm'
      ? (crackMode ? elements.filter((_, i) => von_mises[i] > yieldPa) : elementsOver(meshData, yieldPa)) : []

    // ── Draw function (called each animation frame) ────────────────
    // waveT: 0..1 progress of the post-solve stress reveal sweep; 1 means
    // fully revealed (the normal, non-animated state).
    let plan = null // contour shapes, worked out once and reused by every frame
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
      d3.range(41).forEach((i) => {
        const t = i / 40
        grad.append('stop').attr('offset', `${t * 100}%`).attr('stop-color', field.color(t))
      })

      // Arrow markers
      const mkr = (id, color) => defs.append('marker')
        .attr('id', id).attr('viewBox', '0 -4 8 8')
        .attr('refX', 6).attr('refY', 0)
        .attr('markerWidth', 4).attr('markerHeight', 4)
        .attr('orient', 'auto')
        .append('path').attr('d', 'M0,-4L8,0L0,4Z').attr('fill', color)
      mkr(uid('arr-load'), C.ink)
      mkr(uid('arr-react'), C.react)

      // Small arrowhead for principal stress vectors
      defs.append('marker')
        .attr('id', `arr-vec-${instanceId}`)
        .attr('viewBox', '0 -3 6 6').attr('refX', 5).attr('refY', 0)
        .attr('markerWidth', 3.5).attr('markerHeight', 3.5).attr('orient', 'auto')
        .append('path').attr('d', 'M0,-3L6,0L0,3Z').attr('fill', 'rgba(255,255,255,0.9)')

      const zoomLayer = svg.append('g').attr('class', 'zoom-layer').attr('transform', zoomRef.current)
      const g = zoomLayer.append('g').attr('transform', `translate(${M.left},${M.top})`)

      // Fixed overlay (colorbar, title, caption) — sibling of zoomLayer so it
      // never receives the zoom/pan transform and stays pinned to the panel.
      const gFixed = svg.append('g').attr('class', 'fixed-layer').attr('transform', `translate(${M.left},${M.top})`)

      /* ── Element hover tooltip (shared by contour & per-element rendering) ── */
      const tip = d3.select(tipRef.current)
      const nearest = (event, elem) => {
        const [mx, my] = d3.pointer(event, g.node())
        return d3.least(elem, (i) => Math.hypot(pos[i][0] - mx, pos[i][1] - my))
      }
      const tooltipHtml = (n, elem) => {
        const vm = meshData.node_vm[n]
        const line = (name, value) => `<span>${name}</span><b>${value}</b>`
        return (['vm', 'safety'].includes(field.id) ? '' : line(field.label, field.format(field.values[n]))) +
          line('Stress (von Mises)', fmtStress(vm)) +
          (yieldPa && vm > 0 ? line('Safety factor', fmtFactor(yieldPa / vm)) : '') +
          line('Displacement', fmtDisp(Math.hypot(...displacements[n]))) +
          line('Strain', strain_mag[elements.indexOf(elem)].toExponential(2)) +
          (meshData.near_point.includes(n) ? '<span>At a load or support point: approximate</span><b></b>' : '')
      }
      const bindElementTooltip = (sel) => {
        sel
          .on('mousemove', (event, elem) => {
            tip.style('opacity', 1).html(tooltipHtml(nearest(event, elem), elem))
            const rect = containerRef.current.getBoundingClientRect()
            tip
              .style('left', `${Math.min(event.clientX - rect.left + 14, rect.width - 250)}px`)
              .style('top',  `${Math.max(8, event.clientY - rect.top - 110)}px`)
          })
          .on('mouseout', () => tip.style('opacity', 0))
        if (canPin) sel.style('cursor', 'pointer').on('click', (event, elem) => {
          const n = nearest(event, elem)
          tip.style('opacity', 0)
          setPins((p) => (p.includes(n) ? p.filter((i) => i !== n) : [...p, n]))
        })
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

      if (safety && !yieldPa) {
        const safeG = g.append('g').attr('class', 'elements-safety')

        safeG.selectAll('path').data(elements).join('path')
          .attr('d', (elem) => polyPath(elem.map((n) => pos[n])))
          .attr('fill', C.muted)
          .attr('stroke', C.hairline).attr('stroke-width', 0.5)
        gFixed.append('text')
          .attr('x', drawW / 2).attr('y', -28)
          .attr('text-anchor', 'middle').attr('fill', C.ink2).attr('font-size', 13)
          .text('Enter a yield strength to see where this part is safe')

      /* ── Stress rendering ── */
      } else if (viewMode === 'undeformed') {
        g.append('g').selectAll('path').data(elements).join('path')
          .attr('d', (elem) => polyPath(elem.map((n) => pos[n])))
          .attr('fill', C.meshFill).attr('stroke', C.meshStroke).attr('stroke-width', 0.7)

      } else {
        const cg = g.append('g')
        if (waveMaskId) cg.attr('mask', `url(#${waveMaskId})`)
        // Odd for signed results, so the middle band around zero is neutral
        const levels = (animate || waveT < 1 || elements.length > 1500 ? 12 : 24) - (field.lo < 0 ? 1 : 0)
        if (plan?.levels !== levels) plan = { levels, ...planContours(elements, nodes.length, field, levels) }
        if (viewMode === 'deformed' && !showOriginal) {
          // The lowest band covers the whole part, so its outline is the part's
          const [rest] = contourPaths({ quads: plan.quads, bands: plan.bands.slice(0, 1) }, nodes.map(([x, y]) => [toX(x), toY(y)]))
          cg.append('path').attr('d', rest.d)
            .attr('fill', 'none').attr('stroke', C.ghost)
            .attr('stroke-width', 1).attr('stroke-dasharray', '4 3')
        }
        contourPaths(plan, pos).forEach(({ d, fill }) => {
          cg.append('path').attr('d', d).attr('fill', fill)
        })

        if (over.length > 0) {
          g.append('g').selectAll('path').data(over).join('path')
            .attr('d', (elem) => polyPath(elem.map((n) => pos[n])))
            .attr('class', 'fos-fail-elem')
            .attr('fill', 'rgba(220,38,38,0.45)').attr('stroke', '#ef4444').attr('stroke-width', 0.8)
        }

        // Element outlines double as the hover and click targets
        // (left out while animating, which redraws far quicker without them)
        const outline = (elem) => polyPath(elem.map((n) => pos[n]))
        if (!animate) {
          bindElementTooltip(g.append('g').selectAll('path').data(elements).join('path')
            .attr('d', outline)
            .attr('fill', 'transparent')
            .attr('stroke', 'rgba(0,0,0,0.1)').attr('stroke-width', 0.5))
        }
      }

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

      if (!fromOutline && ['cantilever', 'beam_hole', 'plate_hole'].includes(problem_type)) {
        leftWall()
      } else if (!fromOutline && problem_type === 'simply_supported') {
        drawPin(0, 0); drawRoller(geomW, 0)
      } else if (problem_type === 'fixed_fixed') {
        leftWall(); rightWall()
      } else if (!fromOutline && problem_type === 'l_bracket') {
        drawWall(ox, oy - 2, toX(geomW * L_BRACKET_LEG_FRAC), oy - 2, 0, -1)
      } else if (!fromOutline && problem_type === 't_beam') {
        const webX1 = geomW * (0.5 - T_BEAM_WEB_FRAC / 2)
        const webX2 = geomW * (0.5 + T_BEAM_WEB_FRAC / 2)
        drawPin(webX1, 0)
        drawRoller(webX2, 0)
      } else if (fromOutline) {
        supports.forEach(({ kind, type, nodes: on, outward }) => {
          if (kind === 'hole') {
            const rim = on.map((n) => pos[n])
            const c = [d3.mean(rim.slice(1), (p) => p[0]), d3.mean(rim.slice(1), (p) => p[1])]
            bcG.append('path').attr('d', polyPath(rim))
              .attr('fill', 'none').attr('stroke', C.ink).attr('stroke-width', type === 'fixed' ? 2.5 : 1.5)
            if (type === 'sliding') bcG.append('circle').attr('cx', c[0]).attr('cy', c[1]).attr('r', 3.5).attr('fill', C.ink)
            else rim.slice(1).forEach(([x, y], k) => {
              if (k % 3) return
              bcG.append('line').attr('x1', x).attr('y1', y)
                .attr('x2', x + (c[0] - x) * 0.4).attr('y2', y + (c[1] - y) * 0.4)
                .attr('stroke', C.ink).attr('stroke-width', 1)
            })
            return
          }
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

      const drawArrow = (x1, y1, x2, y2, label, width = 2.2) => {
        loadG.append('line')
          .attr('x1', x1).attr('y1', y1).attr('x2', x2).attr('y2', y2)
          .attr('stroke', C.ink).attr('stroke-width', width)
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

      const up = pointsUp(params.load)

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

      } else if (!fromOutline && !params.load) {
        // Nothing to draw without a force

      } else if (!fromOutline && (isRectDistributed || problem_type === 't_beam')) {
        drawSpread(spread)

      } else if (!fromOutline && (problem_type === 'cantilever' || problem_type === 'beam_hole')) {
        drawVertical(nodeNear(geomW, geomH / 2), total)

      } else if (!fromOutline && problem_type === 'simply_supported') {
        drawVertical(nodeNear(geomW / 2, geomH), total)

      } else if (!fromOutline && problem_type === 'fixed_fixed') {
        drawVertical(nodeNear(geomW / 2, geomH / 2), total)

      } else if (!fromOutline && problem_type === 'plate_hole') {
        d3.range(5).forEach((k) => {
          const [x, y] = nodeNear(geomW, (k / 4) * geomH)
          drawArrow(x + 2, y, x + arrowLen, y)
        })
        const [x, y] = nodeNear(geomW, geomH)
        label(x + arrowLen / 2, y - 14, total)

      } else if (!fromOutline && problem_type === 'l_bracket') {
        drawVertical(nodeNear(geomW, (geomH * L_BRACKET_LEG_FRAC) / 2), total)

      } else if (fromOutline) {
        loads.forEach(({ kind, nodes: on, fx, fy, outward, push }, li) => {
          const mag = Math.hypot(fx, fy)
          if (mag === 0) return
          if (kind === 'hole') {
            const rim = on.slice(1).map((n) => pos[n])
            const [cx, cy] = [d3.mean(rim, (p) => p[0]), d3.mean(rim, (p) => p[1])]
            const radius = Math.hypot(rim[0][0] - cx, rim[0][1] - cy)
            const text = `${fmtForce(mag)}${loads.length > 1 ? ' each' : ''}`
            if (push != null) {
              const small = radius < 30 // room for fewer, finer arrows
              rim.filter((_, k) => k % Math.round(rim.length / (small ? 4 : 8)) === 0).forEach(([x, y]) =>
                drawArrow(cx + (x - cx) * 0.2, cy + (y - cy) * 0.2, cx + (x - cx) * 0.95, cy + (y - cy) * 0.95, null, small ? 1.1 : 2.2))
              if (li === 0) label(cx, cy - radius - 8, text)
            } else {
              const [ex, ey] = [cx + (fx / mag) * (radius + arrowLen), cy - (fy / mag) * (radius + arrowLen)]
              drawArrow(cx, cy, ex, ey)
              if (li === 0) label(ex, ey + (fy < 0 ? 16 : -8), text)
            }
            return
          }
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
        // Clicking anywhere near a dot picks the closest one, so the dots can
        // stay small without being hard to hit
        const finder = d3.Delaunay.from(pos)
        const closest = (event) => {
          const [mx, my] = d3.pointer(event, g.node())
          const i = finder.find(mx, my)
          return Math.hypot(pos[i][0] - mx, pos[i][1] - my) < 24 ? i : -1
        }
        hitG.append('rect')
          .attr('x', ox - 24).attr('y', oy - 24).attr('width', bW + 48).attr('height', bH + 48)
          .attr('fill', 'transparent').attr('class', 'node-load-area')
        const dots = hitG.selectAll('circle').data(nodes.map((_, i) => i)).join('circle')
          .attr('cx', (i) => pos[i][0])
          .attr('cy', (i) => pos[i][1])
          .attr('r', (i) => (loadedSet.has(i) ? 6 : Math.max(2, Math.min(3.5, 60 / Math.sqrt(nodes.length)))))
          .attr('class', (i) => `node-load-hit${loadedSet.has(i) ? ' loaded' : ''}`)
        const halo = hitG.append('circle').attr('r', 9).attr('class', 'node-load-halo').style('opacity', 0)
        dots.style('pointer-events', 'none')
        hitG
          .on('mousemove', (event) => {
            const i = closest(event)
            halo.style('opacity', i < 0 ? 0 : 1)
            if (i >= 0) halo.attr('cx', pos[i][0]).attr('cy', pos[i][1])
          })
          .on('mouseleave', () => halo.style('opacity', 0))
          .on('click', (event) => {
            const i = closest(event)
            if (i < 0) return
            event.stopPropagation()
            const rect = containerRef.current.getBoundingClientRect()
            if (!(customLoads || []).some((l) => l.node === i)) {
              setCustomLoads([...(customLoads || []), { node: i, fx: 0, fy: -10000 }])
            }
            setEditingLoad({ node: i, x: event.clientX - rect.left, y: event.clientY - rect.top })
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
      if (showPeaks && !compact && max_displacement > 0 && !noStress && ['stress', 'deformed'].includes(viewMode) && !showOriginal) {
        const annotG = g.append('g').attr('class', 'annotations')
        const placed = []

        // Bubbles sit in the margin above or below the part, never on it.
        const drawCallout = (nodeIdx, name, value, shift) => {
          if (nodeIdx < 0 || nodeIdx >= nodes.length) return
          const [px, py] = pos[nodeIdx]
          name = W < 500 ? name.replace(' (von Mises)', '').replace('Largest d', 'D') : name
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
          if (clash) bx = clash.bx - boxW - 8 >= minX ? clash.bx - boxW - 8 : Math.min(clash.bx + clash.boxW + 8, drawW + M.right - boxW - 6)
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

        drawCallout(max_disp_node_idx, 'Largest displacement', fmtDisp(max_displacement), 70)
        if (field.peakNode >= 0) drawCallout(field.peakNode, field.peak,
          `${field.format(field.peakValue)}${meshData.sharp.includes(field.peakNode) ? ' (approx.)' : ''}`, -70)
      }

      /* ── Support forces ── */
      if (showReactions && !crackMode) {
        const rG = g.append('g')
        ;(meshData.reactions || []).forEach(({ x, y, fx, fy }) => {
          const mag = Math.hypot(fx, fy)
          if (mag < 1e-6 * (Math.abs(params.load) || 1)) return
          const [px, py] = [toX(x), toY(y)]
          const [dx, dy] = [fx / mag, -fy / mag]
          rG.append('line')
            .attr('x1', px - dx * 52).attr('y1', py - dy * 52).attr('x2', px - dx * 4).attr('y2', py - dy * 4)
            .attr('stroke', C.react).attr('stroke-width', 3).attr('marker-end', `url(#${uid('arr-react')})`)
          const text = fmtForce(mag)
          const half = text.length * 3.6
          rG.append('text')
            .attr('x', Math.max(half + 8 - M.left, Math.min(drawW + M.right - half - 8, px - dx * 60)))
            .attr('y', py - dy * 60 + (dy < -0.3 ? 12 : dy > 0.3 ? -4 : -10)).attr('text-anchor', 'middle')
            .attr('fill', C.react).attr('font-size', 12).attr('font-weight', 600)
            .attr('stroke', C.bg).attr('stroke-width', 3).attr('paint-order', 'stroke')
            .text(text)
        })
      }

      /* ── Pinned readings ── */
      if (canPin && ['stress', 'deformed'].includes(viewMode)) {
        const pinG = g.append('g')
        pins.filter((n) => n < nodes.length).forEach((n) => {
          const [px, py] = pos[n]
          const text = field.format(field.values[n])
          const w = text.length * 7 + 16
          const flip = px + w + 14 > drawW + 40
          const bx = flip ? px - w - 10 : px + 10
          const pin = pinG.append('g').style('cursor', 'pointer')
            .on('click', (event) => { event.stopPropagation(); setPins((p) => p.filter((i) => i !== n)) })
          pin.append('rect').attr('x', bx).attr('y', py - 30).attr('width', w).attr('height', 24).attr('rx', 7)
            .attr('fill', C.bubble).attr('stroke', C.bubbleStroke)
          pin.append('text').attr('x', bx + w / 2).attr('y', py - 14).attr('text-anchor', 'middle')
            .attr('fill', C.ink).attr('font-size', 12).attr('font-weight', 600).text(text)
          pin.append('circle').attr('cx', px).attr('cy', py).attr('r', 4)
            .attr('fill', '#0071e3').attr('stroke', '#ffffff').attr('stroke-width', 1.5)
        })
      }

      /* ── Colorbar ── */
      const empty = field.id === 'disp' ? !(max_displacement > 0) : noStress
      if (viewMode !== 'undeformed' && (!safety || yieldPa) && empty) {
        gFixed.append('text')
          .attr('x', drawW / 2).attr('y', drawH + 40).attr('text-anchor', 'middle')
          .attr('fill', C.ink2).attr('font-size', 13).text('No load, so there is no stress to show')
      } else if (viewMode !== 'undeformed' && (!safety || yieldPa)) {
        const cbW = 10
        const cbH = Math.min(drawH, compact ? 160 : 240)
        const cbX = drawW + M.right - (compact ? 50 : 66)
        const cbY = (drawH - cbH) / 2
        const [low, top] = [field.lo, field.hi]
        const cbScale = d3.scaleLinear().domain([low, top]).range([cbY + cbH, cbY])
        const unit = field.id === 'disp' ? dispUnit(top) : stressUnit(top)
        const ticks = safety
          ? SAFETY_TICKS.map((f) => [Math.log(f), f === 1000 ? '1,000+' : String(f)])
          : d3.range(5).map((i) => low + (i / 4) * (top - low)).map((v, i) => [
            v, `${i === 4 && field.peakValue > top * 1.001 ? '≥' : ''}${fmtTick(v, unit[1])}`])

        gFixed.append('text')
          .attr('x', cbX).attr('y', cbY - 14)
          .attr('fill', C.ink2).attr('font-size', 11)
          .text(safety ? 'Safety' : unit[0])
        gFixed.append('rect')
          .attr('x', cbX).attr('y', cbY).attr('width', cbW).attr('height', cbH).attr('rx', cbW / 2)
          .attr('fill', `url(#${uid('cb-grad')})`)
        ticks.forEach(([v, text]) => {
          gFixed.append('text')
            .attr('x', cbX + cbW + 8).attr('y', cbScale(v) + 4)
            .attr('fill', C.ink2).attr('font-size', 11)
            .text(text)
        })

        const limit = safety ? 0 : field.id === 'vm' ? yieldPa : null
        if (limit !== null && limit <= top * (1 + 1e-9) && limit >= low) {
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
        const key = gFixed.append('g').attr('transform', `translate(${drawW + M.right - 296}, ${drawH + M.bottom - 32})`)
        key.append('rect').attr('width', 286).attr('height', 24).attr('rx', 7).attr('fill', '#33363c')
        ;[['rgba(255,255,255,0.9)', 'Pulled', 10], ['rgb(130,185,255)', 'Squeezed', 74]].forEach(([color, text, x]) => {
          key.append('line').attr('x1', x).attr('x2', x + 14).attr('y1', 12).attr('y2', 12).attr('stroke', color).attr('stroke-width', 2.5)
          key.append('text').attr('x', x + 18).attr('y', 16).attr('fill', '#fff').attr('font-size', 11).text(text)
        })
        key.append('text').attr('x', 160).attr('y', 16).attr('fill', '#fff').attr('font-size', 11).text('Longer = more stress')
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
          // Whichever principal stress is larger: pull (+R) or squeeze (−R)
          const mean   = (sx + sy) / 2
          const sigma  = mean >= 0 ? mean + R : mean - R
          const len    = (Math.abs(sigma) / maxVM) * maxArrowLen
          if (len < 1.5) return

          const theta = 0.5 * Math.atan2(2 * txy, sx - sy) + (sigma < 0 ? Math.PI / 2 : 0)  // angle from x-axis

          // Centroid in screen space
          const cx = elem.reduce((sum, n) => sum + pos[n][0], 0) / elem.length
          const cy = elem.reduce((sum, n) => sum + pos[n][1], 0) / elem.length

          // SVG y is flipped relative to FEM y
          const dx = Math.cos(theta) * len
          const dy = -Math.sin(theta) * len

          // A dark line underneath keeps arrows readable on pale colors
          vecG.append('line')
            .attr('x1', cx).attr('y1', cy).attr('x2', cx + dx).attr('y2', cy + dy)
            .attr('stroke', 'rgba(0,0,0,0.45)').attr('stroke-width', 2.6)
          vecG.append('line')
            .attr('x1', cx).attr('y1', cy)
            .attr('x2', cx + dx).attr('y2', cy + dy)
            .attr('stroke', sigma > 0 ? 'rgba(255,255,255,0.82)' : 'rgb(130,185,255)')
            .attr('stroke-width', 1.1)
            .attr('marker-end', `url(#arr-vec-${instanceId})`)
        })
      }

      /* ── Caption ── */
      const caption = [
        !compact && W > 500 && viewMode !== 'undeformed' && field.label,
        isCustom ? `${elements.length} triangles` : `${fmtLength(geomW)} × ${fmtLength(geomH)}`,
        !isCustom && (fromOutline ? `${elements.length} triangles` : `${nx} × ${ny} mesh`),
        useUndeformed ? 'shown without bending'
          : max_displacement > 0 && `movement shown ×${Math.round(animDispScale).toLocaleString('en-US')}`,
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


    settleRef.current = () => {
      if (animate) { drawFrame(dispScale, 1); return }
      if (!animFrameRef.current) return
      cancelAnimationFrame(animFrameRef.current)
      animFrameRef.current = null
      drawFrame(dispScale, 1)
    }

    if (animate && !useUndeformed) {
      // Bend back and forth until switched off
      const start = performance.now()
      const loop = (now) => {
        newSolvePendingRef.current = false
        drawFrame(dispScale * (1 - Math.cos(Math.max(0, now - start) / 450)) / 2, 1)
        animFrameRef.current = requestAnimationFrame(loop)
      }
      animFrameRef.current = requestAnimationFrame(loop)
    } else if (isNewSolve && viewMode === 'deformed' && !showOriginal) {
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
  }, [meshData, viewMode, dispScale, params, showOriginal, yieldStrength, compact, loadType, customLoads, units, showVectors, vectorDensity, crackPlacementActive, crackElemIdx, crackFailedElems, onCrackPlace,
    crackMode, theme, scaleTop, showPeaks, size, resultType, showReactions, animate, pins, canPin])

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
          <QuantityRow kind="force" label="Right" note="Minus is left" value={editingEntry.fx} onChange={(fx) => patchLoad({ fx })} />
          <QuantityRow kind="force" label="Up" note="Minus is down" value={editingEntry.fy} onChange={(fy) => patchLoad({ fy })} />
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
