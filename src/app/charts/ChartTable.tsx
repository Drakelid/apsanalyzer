interface TableRow {
  /** Needed only where names can repeat. */
  readonly key?: number
  readonly name: string
  readonly cells: readonly string[]
  /** Where the name of the row leads. */
  readonly href?: string
}

interface ChartTableProps {
  /** The first column names the row. */
  readonly columns: readonly string[]
  readonly rows: readonly TableRow[]
}

/** The values behind a chart, for people who cannot see or touch it. */
export function ChartTable({ columns, rows }: ChartTableProps) {
  return (
    <details>
      <summary>Show as table</summary>
      <div className="table-wrap" role="region" aria-label="Values in the chart" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {columns.map((c, i) => <th key={c} scope="col" className={i === 0 ? undefined : 'number'}>{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key ?? row.name}>
                <th scope="row">{row.href === undefined ? row.name : <a href={row.href}>{row.name}</a>}</th>
                {row.cells.map((cell, i) => <td key={columns[i + 1]} className="number">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
