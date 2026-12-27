import type { TreatmentsStopped } from '../../analysis/insulin'
import type { AnalysisReport, Comparison, DayDetail } from '../../analysis/reports'
import type { DataType, DayNumber, OffsetSegment, Period } from '../../analysis/types'

export type AnalysisRequest =
  | { readonly kind: 'report'; readonly period: number | Period }
  | { readonly kind: 'compare'; readonly before: Period; readonly after: Period }
  | { readonly kind: 'day'; readonly day: DayNumber }

export type Sources = Readonly<Partial<Record<DataType, string>>>

interface ReplyBase {
  readonly offsets: readonly OffsetSegment[]
  readonly today: DayNumber
  readonly hasData: boolean
  readonly sources: Sources
  readonly treatmentsStoppedAt: TreatmentsStopped | null
}

export interface ReportReply extends ReplyBase {
  readonly kind: 'report'
  readonly report: AnalysisReport
  /** Time of the newest glucose value in the period. */
  readonly newestGlucose: number | null
  readonly hasOtherConcentration: boolean
}

export interface CompareReply extends ReplyBase {
  readonly kind: 'compare'
  readonly comparison: Comparison
}

export interface DayReply extends ReplyBase {
  readonly kind: 'day'
  readonly detail: DayDetail
}

export type AnalysisReply = ReportReply | CompareReply | DayReply
export type ReplyFor<K extends AnalysisRequest['kind']> = Extract<AnalysisReply, { kind: K }>

export interface WorkerRequest {
  readonly id: number
  readonly now: number
  readonly request: AnalysisRequest
}

export type WorkerResponse =
  | { readonly id: number; readonly reply: AnalysisReply }
  | { readonly id: number; readonly error: string }
