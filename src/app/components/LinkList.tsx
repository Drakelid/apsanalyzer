export interface ListedLink {
  readonly href: string
  readonly name: string
  readonly note: string
}

interface LinkListProps {
  readonly links: readonly ListedLink[]
}

/** Links to other screens, each with a line that says what is there. */
export function LinkList({ links }: LinkListProps) {
  return (
    <ul className="items in-columns">
      {links.map((l) => (
        <li key={l.href}>
          <a className="item-link" href={l.href}>
            <span><strong>{l.name}</strong><br /><span className="small muted">{l.note}</span></span>
          </a>
        </li>
      ))}
    </ul>
  )
}
