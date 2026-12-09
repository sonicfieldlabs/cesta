/**
 * Shared CSV cell encoding for every Cesta tabular export.
 *
 * Beyond RFC 4180 quoting, cells that would execute as a spreadsheet formula
 * (leading =, +, -, @, tab, or carriage return) are prefixed with a single
 * quote so a crafted title or tag cannot run when the CSV opens in
 * Excel/Sheets. Purely numeric values stay unescaped so coordinates and
 * signed offsets remain numbers.
 */
export function csvCell(value: unknown): string {
  const text = value === undefined || value === null ? '' : String(value)
  const dangerous = /^[=+\-@\t\r]/u.test(text) && Number.isNaN(Number(text))
  const guarded = dangerous ? `'${text}` : text
  return /[",\r\n]/u.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded
}
