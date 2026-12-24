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
export const columns = [
  'Date (UTC+8)',
  'Customer',
  'User group',
  'Usage group',
  'Channel tag',
  'Channel',
  'Origin',
  'Model',
  'Token',
  'Method',
  'Tier',
  'Input',
  'Output',
  'Read',
  'Write',
  'Calls',
  'Before USD',
  'Ratio',
  'Net USD',
  'Input/M',
  'Output/M',
  'Read/M',
  'Write/M',
  'Kind',
  'Source',
  'Free',
  'Entries',
  'Write5m',
  'Write1h',
  'Write12h',
  'Write5m/M',
  'Write1h/M',
  'Write12h/M',
  'Price/request',
  'Confirmed wallet USD',
  'Subscription billed USD',
  'Quota',
  'Unit',
  'Special ratio',
  'User ID',
  'Channel ID',
  'Token ID',
  'Activated',
  'Updated',
  'Possible loss',
] as const
export type Key = (typeof columns)[number]
export type Entry = Record<Key, string>
export class LimitError extends Error {}

// The statement endpoint uses Go encoding/csv: doubled quotes, embedded
// line breaks and a terminating LF. Reject truncated or changed snapshots.
export async function* readEntries(csv: Blob): AsyncGenerator<Entry> {
  if (csv.size > 64 * 1024 * 1024) throw new LimitError()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const block = 128 * 1024
  let quoted = false,
    closing = false,
    field = '',
    cells: string[] = [],
    line = 0
  function finishCell() {
    if (field.length > 32767) throw new LimitError()
    if (cells.length >= columns.length) throw new Error('Extra column')
    cells.push(field)
    field = ''
    closing = false
  }
  for (let i = 0; i < csv.size; i += block) {
    const chunk = decoder.decode(await csv.slice(i, i + block).arrayBuffer(), {
      stream: i + block < csv.size,
    })
    for (const char of chunk) {
      if (field.length > 32767) throw new LimitError()
      if (quoted) {
        if (char === '"') {
          quoted = false
          closing = true
        } else field += char
      } else if (char === ',' || char === '\n') {
        finishCell()
        if (char !== '\n') continue
        if (cells.length !== columns.length) throw new Error('Missing column')
        if (line === 0) {
          if (columns.some((key, j) => key !== cells[j])) {
            throw new Error('Unexpected export schema')
          }
        } else {
          if (line > 100000) throw new LimitError()
          const item = {} as Entry
          columns.forEach((key, j) => {
            item[key] = cells[j]
          })
          yield item
        }
        line++
        cells = []
      } else if (char === '"') {
        if (closing) field += '"'
        else if (field) throw new Error('Unexpected quote')
        closing = false
        quoted = true
      } else if (char !== '\r') {
        if (closing) throw new Error('Invalid quoted field')
        field += char
      }
    }
  }
  if (!line || cells.length || field || quoted || closing) {
    throw new Error('Incomplete export')
  }
}
