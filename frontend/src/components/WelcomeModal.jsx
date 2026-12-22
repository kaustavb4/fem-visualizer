import { Icon, Sheet } from './ui'

const FEATURES = [
  ['cube',   'Pick a model or draw your own', 'Start from a beam, bracket or plate, or sketch any outline.'],
  ['options', 'Change anything, see it right away', 'Size, material and load update the result as you edit.'],
  ['crack',  'Test it to failure', 'Place a notch, raise the load and watch the part fracture.'],
]

export default function WelcomeModal({ onClose }) {
  return (
    <Sheet label="Welcome to FEM Visualizer" className="welcome" onClose={onClose}>
      <h2>Welcome to FEM Visualizer</h2>
      <p className="welcome-lead">See where a part is stressed, how it bends and whether it will hold.</p>
      <ul>
        {FEATURES.map(([icon, title, text]) => (
          <li key={title}>
            <Icon name={icon} size={30} />
            <div><strong>{title}</strong><p>{text}</p></div>
          </li>
        ))}
      </ul>
      <button className="btn btn-primary btn-large" autoFocus onClick={onClose}>Continue</button>
    </Sheet>
  )
}
