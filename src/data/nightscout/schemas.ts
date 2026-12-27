import { z } from 'zod'

/**
 * Shapes of Nightscout documents, limited to the fields this app uses. Documents come from many
 * different uploaders, so each one is checked separately and a bad one never stops an import.
 */

const optionalNumber = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value),
  z.number().nullish().catch(null),
)
const optionalText = z.string().nullish().catch(null)
const optionalFlag = z.boolean().nullish().catch(null)

const documentBase = {
  identifier: optionalText,
  _id: optionalText,
  date: optionalNumber,
  created_at: z.union([z.string(), z.number()]).nullish().catch(null),
  utcOffset: optionalNumber,
  srvModified: optionalNumber,
  isValid: optionalFlag,
}

export const entrySchema = z.object({
  ...documentBase,
  type: optionalText,
  sgv: optionalNumber,
  units: optionalText,
  device: optionalText,
})

export const treatmentSchema = z.object({
  ...documentBase,
  mills: optionalNumber,
  eventType: optionalText,
  insulin: optionalNumber,
  enteredinsulin: optionalNumber,
  splitExt: optionalNumber,
  type: optionalText,
  isSMB: optionalFlag,
  isBasalInsulin: optionalFlag,
  icfg: z.object({ concentration: optionalNumber }).nullish().catch(null),
  carbs: optionalNumber,
  duration: optionalNumber,
  durationInMilliseconds: optionalNumber,
  rate: optionalNumber,
  absolute: optionalNumber,
  percent: optionalNumber,
  targetTop: optionalNumber,
  targetBottom: optionalNumber,
  units: optionalText,
  profile: optionalText,
  profileJson: optionalText,
  originalProfileName: optionalText,
  originalPercentage: optionalNumber,
  originalTimeshift: optionalNumber,
  originalDuration: optionalNumber,
  percentage: optionalNumber,
  timeshift: optionalNumber,
  mode: optionalText,
  notes: optionalText,
})

const loopValues = z
  .object({ iob: optionalNumber, IOB: optionalNumber, COB: optionalNumber, bg: optionalNumber })
  .nullish()
  .catch(null)

export const deviceStatusSchema = z.object({
  ...documentBase,
  openaps: z
    .object({ suggested: loopValues, enacted: loopValues, iob: loopValues })
    .nullish()
    .catch(null),
})

const scheduleSchema = z
  .array(
    z.object({
      time: optionalText,
      timeAsSeconds: optionalNumber,
      value: z.coerce.number(),
    }),
  )
  .catch([])

export const profileValuesSchema = z.object({
  basal: scheduleSchema.default([]),
  sens: scheduleSchema.default([]),
  carbratio: scheduleSchema.default([]),
  units: optionalText,
})

export const profileDocumentSchema = z.object({
  ...documentBase,
  startDate: optionalText,
  defaultProfile: optionalText,
  store: z.record(z.string(), z.unknown()).nullish().catch(null),
})

export const authorizationSchema = z.object({
  token: z.string().min(1),
  exp: z.number(),
})

export const statusSchema = z.object({
  result: z.object({
    version: z.string(),
    srvDate: z.number(),
    apiPermissions: z.record(z.string(), z.string()).default({}),
  }),
})

export const versionSchema = z.object({
  result: z.object({ version: z.string(), srvDate: z.number() }),
})

export const lastModifiedSchema = z.object({
  result: z.object({ srvDate: z.number() }),
})

export const listSchema = z.object({ result: z.array(z.unknown()) })

/** Answers of the older API, v1. */
export const openStatusSchema = z.object({ serverTimeEpoch: z.number() })
export const openListSchema = z.array(z.unknown())

export type Entry = z.infer<typeof entrySchema>
export type Treatment = z.infer<typeof treatmentSchema>
export type DeviceStatus = z.infer<typeof deviceStatusSchema>
export type ProfileDocument = z.infer<typeof profileDocumentSchema>
export type ProfileValues = z.infer<typeof profileValuesSchema>
