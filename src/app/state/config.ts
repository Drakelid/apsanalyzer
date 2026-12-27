/**
 * Pregnancy mode stays off until a clinician with experience of diabetes in pregnancy has reviewed
 * its rules and texts. See section 9 of SPEC.md.
 */
export const PREGNANCY_MODE: boolean = import.meta.env.VITE_PREGNANCY_MODE === 'on'
