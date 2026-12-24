/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { archive } from './archive'
import { LimitError } from './csv'

const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships'
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
const formats = { text: 0, integer: 3, usd: 164, date: 165, ratio: 166 }
type Format = keyof typeof formats
// Header and two alternating body fills. Reuse the same styles across sheets.
const palette = {
  standard: ['174662', null, 'F0F6FA'],
  before: ['914B0B', 'FFF6E0', 'FFEBC2'],
  net: ['006354', 'E5F8F2', 'D0F0E7'],
  price: ['594293', 'F4F1FD', 'EAE4FB'],
} as const
export type Tone = keyof typeof palette
export type Cell = { value: string; format?: Format }
export type Line = { cells: Cell[]; refund?: boolean; tone?: Tone }
export type Sheet = {
  title: string
  headers: string[]
  tones?: Tone[]
  rows: AsyncIterable<Line> | Iterable<Line>
  freeze: number
  overview?: boolean
}

function escape(value: string) {
  if (value.length > 32767) throw new LimitError()
  return value
    .replaceAll(/_x[\da-f]{4}_/gi, (match) => `_x005F_${match.slice(1)}`)
    .replaceAll(
      /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu,
      '�'
    )
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}
const formatKeys = Object.keys(formats) as Format[]
const fills = [
  '<fill><patternFill patternType="none"/></fill>',
  '<fill><patternFill patternType="gray125"/></fill>',
]
const styleRows = [
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
]
function registerStyles(tone: Tone) {
  const [header, light, stripe] = palette[tone].map((rgb) => {
    if (!rgb) return 0
    fills.push(
      `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`
    )
    return fills.length - 1
  })
  const start = styleRows.length
  styleRows.push(
    `<xf numFmtId="0" fontId="1" fillId="${header}" borderId="0" xfId="0" applyFill="1" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>`
  )
  // Body variants: normal / refund, then even / odd.
  for (const font of [0, 2]) {
    for (const fill of [light, stripe]) {
      for (const key of formatKeys) {
        styleRows.push(
          `<xf numFmtId="${formats[key]}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFill="1" applyFont="1" applyAlignment="1"><alignment vertical="center" indent="1" horizontal="${key === 'text' ? 'left' : 'right'}"/></xf>`
        )
      }
    }
  }
  return start
}
const styleStart = {
  standard: registerStyles('standard'),
  before: registerStyles('before'),
  net: registerStyles('net'),
  price: registerStyles('price'),
}
const styles = `${xml}<styleSheet xmlns="${ns}">
<numFmts count="3"><numFmt numFmtId="164" formatCode="#,##0.000000##########"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/><numFmt numFmtId="166" formatCode="0.00############&quot;×&quot;"/></numFmts>
<fonts count="3">${['FF182F42', 'FFFFFFFF', 'FF005539'].map((rgb, i) => `<font>${i === 1 ? '<b/>' : ''}<sz val="10"/><color rgb="${rgb}"/><name val="Calibri"/></font>`).join('')}</fonts>
<fills count="${fills.length}">${fills.join('')}</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${styleRows.length}">${styleRows.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

function column(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26))
  return index < 26 ? letter : column(Math.floor(index / 26) - 1) + letter
}
function cellXML(
  ref: string,
  { value, format = 'text' }: Cell,
  variant: number,
  start: number
) {
  const base = variant < 0 ? start : start + 1 + variant * formatKeys.length
  const style = base + formatKeys.indexOf(format)
  if (format !== 'text' && value && value !== 'N/A') {
    if (
      !/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value) ||
      !Number.isFinite(Number(value))
    ) {
      throw new Error('Invalid number')
    }
    // Excel numbers have 15 significant digits. Keep longer values verbatim.
    if (
      value.split(/e/i)[0].replaceAll(/[-.]/g, '').replace(/^0+/, '').length <=
      15
    ) {
      return `<c r="${ref}" s="${style}"><v>${value}</v></c>`
    }
  }
  // Keep text placeholders aligned with their numeric column.
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`
}

async function* worksheet({ headers, tones, rows, freeze, overview }: Sheet) {
  const letters = headers.map((_, i) => column(i))
  const starts = headers.map((_, i) => styleStart[tones?.[i] ?? 'standard'])
  const pane = freeze
    ? `<pane xSplit="${freeze}" ySplit="1" topLeftCell="${column(freeze)}2" activePane="bottomRight" state="frozen"/>`
    : '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
  const width = (s: string) => s.replaceAll(/[^\p{ASCII}]/gu, 'xx').length + 6
  const widths = headers.map((h) => Math.max(15, width(h)))
  let count = 1,
    buffer = ''
  const head = () =>
    `${xml}<worksheet xmlns="${ns}"><sheetViews><sheetView showGridLines="0" workbookViewId="0">${pane}</sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(w, 72)}" customWidth="1"/>`).join('')}</cols><sheetData><row r="1" ht="30" customHeight="1">${headers.map((h, i) => cellXML(`${letters[i]}1`, { value: h }, -1, starts[i])).join('')}</row>`
  let started = false
  for await (const { cells, refund, tone } of rows) {
    const variant = (refund ? 2 : 0) + ((count - 1) % 2)
    count++
    buffer += `<row r="${count}" ht="22" customHeight="1">`
    cells.forEach((cell, i) => {
      if (!started) {
        widths[i] = Math.max(
          widths[i],
          width(cell.value),
          cell.format === 'usd' ? 24 : 17
        )
      }
      buffer += cellXML(
        letters[i] + count,
        cell,
        variant,
        tone ? styleStart[tone] : starts[i]
      )
    })
    buffer += '</row>'
    // Sample the first block for widths. Never retain the whole sheet.
    if (buffer.length >= 256 * 1024) {
      if (!started) {
        yield head()
        started = true
      }
      yield buffer
      buffer = ''
    }
  }
  if (!started) yield head()
  yield `${buffer}</sheetData>`
  if (!overview && count > 1) {
    yield `<autoFilter ref="A1:${letters.at(-1)}${count}"/>`
  }
  yield '</worksheet>'
}

export function workbook(sheets: Sheet[]) {
  const path = (i: number) => `worksheets/sheet${i + 1}.xml`
  const type = (file: string, kind: string) =>
    `<Override PartName="/xl/${file}" ContentType="${mime}${kind}+xml"/>`
  const link = (i: number, file: string, kind: string) =>
    `<Relationship Id="rId${i + 1}" Type="${rel}/${kind}" Target="${file}"/>`
  const links = (children: string) =>
    `${xml}<Relationships xmlns="${pkg}">${children}</Relationships>`
  const parts: Record<string, string | AsyncIterable<string>> = {
    '[Content_Types].xml': `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${type('workbook.xml', 'sheet.main')}${type('styles.xml', 'styles')}${sheets.map((_, i) => type(path(i), 'worksheet')).join('')}</Types>`,
    '_rels/.rels': links(link(0, 'xl/workbook.xml', 'officeDocument')),
    'xl/workbook.xml': `${xml}<workbook xmlns="${ns}" xmlns:r="${rel}"><bookViews><workbookView/></bookViews><sheets>${sheets.map(({ title }, i) => `<sheet name="${escape(title)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': links(
      sheets.map((_, i) => link(i, path(i), 'worksheet')).join('') +
        link(sheets.length, 'styles.xml', 'styles')
    ),
    'xl/styles.xml': styles,
  }
  // Data sheet feeds the aggregates. ZIP entry order is independent of tab order.
  for (const [i, sheet] of sheets.entries()) {
    if (!sheet.overview) parts[`xl/${path(i)}`] = worksheet(sheet)
  }
  for (const [i, sheet] of sheets.entries()) {
    if (sheet.overview) parts[`xl/${path(i)}`] = worksheet(sheet)
  }
  return archive(parts)
}
