import { Icon, Sheet } from './ui'

const CHOICES = [
  ['models', 'cube',   'Start with a ready-made part', 'Beams, brackets and plates you can resize'],
  ['draw',   'pencil', 'Draw your own part', 'Sketch it, cut holes, then hold and load it'],
  ['crack',  'crack',  'Test a part to failure', 'Place a notch and raise the load until it breaks'],
  ['open',   'open',   'Open a saved project', 'Continue from a project file'],
]

export default function WelcomeModal({ showAtLaunch, onShowAtLaunch, onChoose, onClose }) {
  return (
    <Sheet label="Welcome to FEM Visualizer" className="welcome" onClose={onClose}>
      <button className="btn btn-icon welcome-close" onClick={onClose} aria-label="Close" title="Close"><Icon name="close" /></button>
      <span className="welcome-logo"><Icon name="cube" size={44} /></span>
      <h2>FEM Visualizer</h2>
      <p className="welcome-lead">See where a part is stressed, how it bends and whether it will hold.</p>
      <ul>
        {CHOICES.map(([id, icon, title, text], i) => (
          <li key={id}>
            <button className="start-choice" autoFocus={i === 0} onClick={() => onChoose(id)}>
              <Icon name={icon} size={26} />
              <span><strong>{title}</strong><span>{text}</span></span>
              <Icon name="chevron" size={14} />
            </button>
          </li>
        ))}
      </ul>
      <label className="welcome-launch">
        <input type="checkbox" checked={showAtLaunch} onChange={(e) => onShowAtLaunch(e.target.checked)} />
        Show this when the app opens
      </label>
    </Sheet>
  )
}
