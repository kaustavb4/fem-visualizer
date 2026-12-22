import { useEffect, useId, useRef, useState } from 'react'

const ICONS = {
  open:    'M2.5 6V4.5a1.5 1.5 0 0 1 1.5-1.5h3l1.7 2H14A1.5 1.5 0 0 1 15.500 6.500v7A1.500 1.500 0 0 1 14 15H4a1.500 1.500 0 0 1-1.500-1.500V6Z',
  save:    'M9 2.500v8.500M5.700 8 9 11.200 12.300 8M3 12.500V14a1.500 1.500 0 0 0 1.500 1.500h9A1.500 1.500 0 0 0 15 14v-1.500',
  share:   'M9 11V2.500M6 5.200 9 2.300l3 2.900M6 7.500H4.500V15.500h9V7.500H12',
  sun:     'M9 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM9 1.500v1.500M9 15v1.500M1.500 9H3M15 9h1.500M3.700 3.700l1 1M13.300 13.300l1 1M3.700 14.300l1-1M13.300 4.700l1-1',
  moon:    'M15 10.700A6.500 6.500 0 0 1 7.300 3 6.500 6.500 0 1 0 15 10.700Z',
  help:    'M9 16A7 7 0 1 0 9 2a7 7 0 0 0 0 14ZM7 7.200a2 2 0 1 1 2.900 1.800c-.6.300-.9.700-.9 1.300M9 12.500v.1',
  options: 'M2.500 5.500h6M12.500 5.500h3M2.500 12.500h3M9.500 12.500h6M10.500 3.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM7.500 10.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  fit:     'M3 6.500V3h3.500M11.500 3H15v3.500M15 11.500V15h-3.500M6.500 15H3v-3.500',
  play:    'M5.500 3.500v11l9-5.500-9-5.500Z',
  stop:    'M5 5h8v8H5z',
  replay:  'M3.500 9a5.500 5.500 0 1 0 1.700-4M5.200 2v3.200h3.200',
  undo:    'M6 3.500 3 6.500l3 3M3.300 6.500H11a3.800 3.800 0 0 1 0 7.600H7',
  redo:    'M12 3.500l3 3-3 3M14.700 6.500H7a3.800 3.800 0 0 0 0 7.600h4',
  close:   'M5 5l8 8M13 5l-8 8',
  chevron: 'M7 4.500 11.500 9 7 13.500',
  pencil:  'M3 15l.8-3.300L12 3.500l2.500 2.500-8.200 8.200L3 15Z',
  trash:   'M3.500 5h11M7 5V3h4v2M5 5l.6 10h6.800L13 5',
  check:   'M4 9.500l3.300 3.300L14 5.500',
  warn:    'M9 3 1.800 15.500h14.400L9 3ZM9 7.500v3.800M9 13.300v.1',
  crack:   'M9 2 7.300 6.500l3.400 2.200L8 12l1.500 4',
  hole:    'M9 4.500a4.500 4.500 0 1 0 0 9 4.500 4.500 0 0 0 0-9Z',
  cube:    'M9 2l6.300 3.500v7L9 16l-6.300-3.500v-7L9 2ZM2.700 5.500 9 9l6.300-3.500M9 9v7',
}

export function Icon({ name, size = 18 }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 18 18" fill="none"
      stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  )
}

export function Segmented({ label, options, value, onChange, className = '' }) {
  return (
    <div className={`segmented ${className}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} title={o.title}
          disabled={o.disabled} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Group({ title, footer, children }) {
  return (
    <section className="group">
      {title && <h2 className="group-title">{title}</h2>}
      <div className="group-box">{children}</div>
      {footer && <p className="group-footer">{footer}</p>}
    </section>
  )
}

export function Row({ label, stacked, children }) {
  return (
    <div className={`row${stacked ? ' row-stacked' : ''}`}>
      {label && <span className="row-label">{label}</span>}
      {children}
    </div>
  )
}

// Keeps what is being typed in local state and only passes on valid numbers,
// so a half-typed value never reaches the solver. Out-of-range values are
// pulled back into range when the field loses focus.
export function NumberRow({ label, unit, value, onChange, min = -Infinity, max = Infinity, step = 'any', integer, optional, placeholder }) {
  const id = useId()
  const [draft, setDraft] = useState(null)

  const parse = (text) => {
    const n = integer ? parseInt(text, 10) : parseFloat(text)
    return Number.isFinite(n) ? n : null
  }
  const handleChange = (e) => {
    const text = e.target.value
    setDraft(text)
    if (optional && text === '') { onChange(''); return }
    const n = parse(text)
    if (n !== null && n >= min && n <= max) onChange(n)
  }
  const handleBlur = () => {
    const n = draft === null ? null : parse(draft)
    if (n !== null && (n < min || n > max)) onChange(Math.min(max, Math.max(min, n)))
    setDraft(null)
  }

  return (
    <div className="row">
      <label className="row-label" htmlFor={id}>{label}</label>
      <span className="number-field">
        <input id={id} type="number" inputMode="decimal" step={step}
          min={Number.isFinite(min) ? min : undefined} max={Number.isFinite(max) ? max : undefined}
          value={draft ?? value} placeholder={placeholder}
          onChange={handleChange} onBlur={handleBlur}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
        <span className="unit">{unit}</span>
      </span>
    </div>
  )
}

export function ToggleRow({ label, checked, onChange, disabled, title }) {
  return (
    <label className={`row${disabled ? ' is-disabled' : ''}`} title={title}>
      <span className="row-label">{label}</span>
      <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled}
        onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

export function SliderRow({ label, valueText, ...input }) {
  const id = useId()
  return (
    <div className="row row-stacked">
      <span className="row-head">
        <label className="row-label" htmlFor={id}>{label}</label>
        <span className="row-value">{valueText}</span>
      </span>
      <input id={id} type="range" aria-valuetext={valueText} {...input} />
    </div>
  )
}

export function Popover({ button, label, className = '', align = 'right', children }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (!ref.current?.contains(e.target)) setOpen(false) }
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      ref.current?.querySelector('button')?.focus()
    }
    // Capture phase: d3-zoom stops mousedown from bubbling out of the canvas.
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="popover-anchor" ref={ref}>
      <button type="button" className={className} aria-expanded={open} aria-label={label} title={label}
        onClick={() => setOpen((o) => !o)}>
        {button}
      </button>
      {open && (
        <div className={`popover popover-${align}`}>
          {typeof children === 'function' ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  )
}

// Native <dialog>: focus trapping, Escape and inert background come for free.
export function Sheet({ label, className = '', onClose, children }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el.open) el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog ref={ref} className={`sheet ${className}`} aria-label={label}
      onCancel={(e) => { e.preventDefault(); onClose() }}
      onClick={(e) => { if (e.target === ref.current) onClose() }}>
      <div className="sheet-content">{children}</div>
    </dialog>
  )
}
