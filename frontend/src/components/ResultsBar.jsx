import { handCheck, materialCaveat, matchMaterial, yieldPascals } from '../problems'
import { elementsOver, peakWarning } from '../results'
import { fmtDisp, fmtFactor, fmtStress } from '../units'
import { Icon } from './ui'

function verdict(factor, hasYield, loaded) {
  if (!loaded) return { tone: 'none', icon: 'help', title: 'No load', text: 'Nothing is pushing on the part' }
  if (!hasYield) return { tone: 'none', icon: 'help', title: 'Safety unknown', text: 'Enter a yield strength to check' }
  if (factor < 1) return { tone: 'bad', icon: 'warn', title: 'Will yield', text: 'Stress is above the yield strength' }
  if (factor < 1.5) return { tone: 'warn', icon: 'warn', title: 'Little margin', text: 'Close to the yield strength' }
  return { tone: 'good', icon: 'check', title: 'Holds', text: 'Stress stays below the yield strength' }
}

export default function ResultsBar({ meshData, params, loadType, yieldStrength, crackMode, outdated, onExplain }) {
  const yPa = yieldPascals(yieldStrength)
  const peak = meshData.max_von_mises
  const loaded = peak > 0
  const factor = yPa && loaded ? yPa / peak : null
  const over = yPa && loaded ? elementsOver(meshData, yPa).length : 0
  const v = verdict(factor, yPa !== null, loaded)
  const warning = loaded && peakWarning(meshData)
  const byHand = loaded && !crackMode && handCheck(meshData.problem_type, params, loadType)
  const caveat = factor !== null && materialCaveat(params)

  return (
    <section className={`results${outdated ? ' is-outdated' : ''}`} aria-label="Results" aria-busy={outdated}>
      <div className={`verdict verdict-${v.tone}`} role="status">
        <span className="verdict-icon"><Icon name={v.icon} size={18} /></span>
        <div><strong>{v.title}</strong><span>{v.text}</span></div>
      </div>
      <dl>
        <div title="The highest combined (von Mises) stress, read at the corners of the elements">
          <dt>Peak stress (von Mises)</dt><dd>{fmtStress(peak)}{warning && <sup>*</sup>}</dd>
        </div>
        <div><dt>Displacement (movement)</dt><dd>{fmtDisp(meshData.max_displacement)}</dd></div>
        <div title="Yield strength divided by peak stress. Above 1.5 is a common target.">
          <dt>Safety factor</dt><dd>{factor === null ? '–' : fmtFactor(factor)}{factor !== null && (warning || caveat) && <sup>*</sup>}</dd>
        </div>
        <div>
          <dt>{over > 0 ? 'Elements over yield' : 'Elements'}</dt>
          <dd>{over > 0 ? `${over} of ${meshData.elements.length}` : meshData.elements.length.toLocaleString('en-US')}</dd>
        </div>
      </dl>
      <p className="results-note">
        {warning && <span>* {warning}</span>}
        {byHand > 0 && <span>Beam formula (M·c/I): {fmtStress(byHand)}.</span>}
        {caveat && <span>{warning ? '' : '* '}{matchMaterial(params).label}: see the note under Material.</span>}
        <span>{meshData.node_count.toLocaleString('en-US')} nodes × 2 directions = {meshData.dofs.toLocaleString('en-US')} degrees of freedom.</span>
        <button type="button" className="link" onClick={onExplain}>How it works</button>
      </p>
    </section>
  )
}
