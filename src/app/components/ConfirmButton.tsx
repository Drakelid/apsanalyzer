import { useState } from 'react'

interface ConfirmButtonProps {
  readonly label: string
  /** Says what will happen, and what will be lost. */
  readonly question: string
  readonly confirmLabel: string
  readonly onConfirm: () => void
}

/** Asks once more before something that cannot be undone. Focus follows, so that no key press is lost. */
export function ConfirmButton({ label, question, confirmLabel, onConfirm }: ConfirmButtonProps) {
  const [step, setStep] = useState<'closed' | 'asking' | 'answered'>('closed')
  if (step !== 'asking') {
    return (
      <button type="button" className="danger" autoFocus={step === 'answered'} onClick={() => setStep('asking')}>
        {label}
      </button>
    )
  }
  return (
    <div className="notice alert" role="alert">
      <p>{question}</p>
      <div className="row">
        <button type="button" className="danger" onClick={() => { setStep('answered'); onConfirm() }}>{confirmLabel}</button>
        <button type="button" autoFocus onClick={() => setStep('answered')}>Cancel</button>
      </div>
    </div>
  )
}
