import type { ReactNode } from 'react'

interface IconProps {
  readonly children: ReactNode
}

/** Drawn with lines like the rest of the app. The name is always written next to an icon. */
function Icon({ children }: IconProps) {
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">{children}</svg>
}

export const OverviewIcon = () => <Icon><path d="M4 17a8 8 0 1 1 16 0M12 17l4-5" /></Icon>
export const ReportsIcon = () => <Icon><path d="M4 4v16h16M8 15l3.5-5 3 3L20 6" /></Icon>
export const DayIcon = () => <Icon><path d="M4 6h16v14H4zM4 10.5h16M8.5 3.5V7M15.5 3.5V7" /></Icon>
export const CompareIcon = () => <Icon><path d="M7 20V9M12 20V4M17 20v-8M4 20h16" /></Icon>
export const MoreIcon = () => <Icon><path d="M4 7h16M4 12h16M4 17h16" /></Icon>
export const PreviousIcon = () => <Icon><path d="m14.5 5-7 7 7 7" /></Icon>
export const NextIcon = () => <Icon><path d="m9.5 5 7 7-7 7" /></Icon>
