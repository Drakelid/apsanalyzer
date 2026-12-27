const DELIMITERS = [',', ';', '\t'] as const

/** The delimiter that gives the most columns, or on a tie the one found on the most lines. */
function detectDelimiter(text: string): string {
  const lines = text.split(/\r?\n/, 10)
  const scored = DELIMITERS.map((delimiter) => ({
    delimiter,
    columns: Math.max(...lines.map((line) => line.split(delimiter).length)),
    // A decimal comma can look like a delimiter, but not in the header.
    lines: lines.filter((line) => line.includes(delimiter)).length,
  }))
  return scored.reduce((best, d) =>
    d.columns > best.columns || (d.columns === best.columns && d.lines > best.lines) ? d : best,
  ).delimiter
}

/** Splits CSV text into rows. Handles quoted fields, doubled quotes and line breaks in quotes. */
export function parseCsv(text: string): readonly (readonly string[])[] {
  const source = text.replace(/^\uFEFF/, '')
  const delimiter = detectDelimiter(source)
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const endRow = (): void => {
    row.push(cell.trim())
    if (row.some((c) => c !== '')) rows.push(row)
    row = []
    cell = ''
  }
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    if (quoted) {
      if (char !== '"') cell += char
      else if (source[i + 1] === '"') {
        cell += '"'
        i++
      } else quoted = false
    } else if (char === '"' && cell.trim() === '') {
      cell = ''
      quoted = true
    } else if (char === delimiter) {
      row.push(cell.trim())
      cell = ''
    } else if (char === '\n') endRow()
    else if (char !== '\r') cell += char
  }
  endRow()
  return rows
}
