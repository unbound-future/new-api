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
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

export type Usage = {
  ID: number
  NetUSD: string
  BaseUSD: string
  Quota: number
  Calls: number
  Free: number
  Input: number
  UnknownInput: number
  Output: number
  Reads: number
  Writes: number
  Write5m: number
  Write1h: number
  Write12h: number
}
export type Row = Usage & {
  Day: string
  Customer: string
  Kind: string
  Model: string
  Entries: number
  Terms: {
    UserGroup: string
    UseGroup: string
    Tag: string
    Channel: string
    ChannelID: number
    Origin: string
    Token: string
    TokenID: number
    Source: string
    Method: string
    Tier: string
    Estimate: boolean
    Special: boolean
    Ratio: number | null
    Rates: Record<string, number> | null
  }
}
export type Detail = Usage & {
  At: number
  Request: string
  OriginalDay: string
}
export type Page = {
  Items: Detail[]
  Available: number
  Entries: number
  Next: number
}
export type Summary = Pick<
  Usage,
  'BaseUSD' | 'NetUSD' | 'Calls' | 'Input' | 'Output'
> & {
  Rows: number
  UnknownInput: boolean
}
export type List = {
  Rows: Row[]
  Totals: Summary | null
  Progress: { Start: number; Last: number; Loss: number; VerifiedDay: string }
  Delayed: boolean
  Paused: boolean
  Incomplete: boolean
  Next: number
  NextDay: string
}
export type Preview = {
  From: string
  To: string
  Rows: number
  Links: number
  Net: string
  Confirm: string
  Committed: boolean
}
export type Cursor = { day: string; after: number }
export const base = '/api/statements/'
export const time = (ts: number) =>
  ts
    ? new Date((ts + 28800) * 1000).toISOString().slice(0, 19).replace('T', ' ')
    : '—'
export const today = () => time(Date.now() / 1000).slice(0, 10)

export async function get<T>(
  path: string,
  params: object,
  signal: AbortSignal
) {
  const res = await api.get<{ success: boolean; data: T }>(base + path, {
    params,
    signal,
  })
  return requireServerSuccess(res.data).data
}

export const initialFilters = () => ({
  from: `${today().slice(0, 8)}01`,
  to: today(),
  customer: '',
  model: '',
  channel: '',
})
export type Filters = ReturnType<typeof initialFilters>

export function usd(value: string, unknown: string) {
  if (!value) return unknown
  return value.startsWith('-') ? `-$${value.slice(1)}` : `$${value}`
}
