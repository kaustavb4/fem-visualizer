import { fmtDisp, fmtFactor, fmtStress, yieldPascals } from '../problems'
import { Icon } from './ui'

function verdict(factor, hasYield) {
  if (!hasYield) return { tone: 'none', icon: 'help', title: 'Safety unknown', text: 'Enter a yield strength to check' }
  if (factor === null) return { tone: 'none', icon: 'help', title: 'No load', text: 'Nothing is pushing on the part' }
  if (factor < 1) return { tone: 'bad', icon: 'warn', title: 'Will yield', text: 'Stress is above the yield strength' }
  if (factor < 1.5) return { tone: 'warn', icon: 'warn', title: 'Little margin', text: 'Close to the yield strength' }
  return { tone: 'good', icon: 'check', title: 'Holds', text: 'Stress stays below the yield strength' }
}

export default function ResultsBar({ meshData, yieldStrength }) {
  const yPa = yieldPascals(yieldStrength)
  const peak = meshData.max_von_mises
  const factor = yPa && peak > 0 ? yPa / peak : null
  const over = yPa ? meshData.von_mises.filter((vm) => vm > yPa).length : 0
  const v = verdict(factor, yPa !== null)

  return (
    <section className="results" aria-label="Results">
      <div className={`verdict verdict-${v.tone}`} role="status">
        <span className="verdict-icon"><Icon name={v.icon} size={18} /></span>
        <div><strong>{v.title}</strong><span>{v.text}</span></div>
      </div>
      <dl>
        <div><dt>Peak stress</dt><dd>{fmtStress(peak)}</dd></div>
        <div><dt>Most movement</dt><dd>{fmtDisp(meshData.max_displacement)}</dd></div>
        <div title="Yield strength divided by peak stress. Above 1.5 is a common target.">
          <dt>Safety factor</dt><dd>{factor === null ? '–' : fmtFactor(factor)}</dd>
        </div>
        <div title={`${meshData.nodes.length} nodes, ${meshData.dofs ?? meshData.nodes.length * 2} degrees of freedom`}>
          <dt>{over > 0 ? 'Elements over yield' : 'Elements'}</dt>
          <dd>{over > 0 ? `${over} of ${meshData.elements.length}` : meshData.elements.length.toLocaleString('en-US')}</dd>
        </div>
      </dl>
    </section>
  )
}
