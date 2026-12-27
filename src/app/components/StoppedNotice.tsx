import { createClock } from '../../analysis/time'
import type { DayNumber } from '../../analysis/types'
import type { AnalysisReply } from '../state/protocol'
import { pathTo } from '../state/router'
import { treatmentsStoppedText } from '../text/insights'
import { Notice } from './ui'

interface StoppedNoticeProps {
  readonly reply: AnalysisReply
  /** The last day shown. Earlier periods are not affected. */
  readonly endDay: DayNumber
}

/** Current glucose hides that insulin stopped arriving, so it is said wherever they are used. */
export function StoppedNotice({ reply, endDay }: StoppedNoticeProps) {
  const text = treatmentsStoppedText(reply.treatmentsStoppedAt, createClock(reply.offsets), endDay)
  if (text === null) return null
  return (
    <Notice kind="note">
      <p>{text}</p>
      <p>
        Check that AAPS is running and still uploads to your source. If you import files, add a newer
        one. <a href={pathTo('connections')}>Go to Connections</a>
      </p>
    </Notice>
  )
}
