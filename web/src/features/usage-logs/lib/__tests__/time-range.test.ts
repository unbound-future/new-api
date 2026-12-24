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
import { afterEach, expect, it, vi } from 'vitest'

import { buildApiParams, buildBaseParams, getDefaultTimeRange } from '../utils'

afterEach(() => vi.useRealTimers())

const query = { page: 1, pageSize: 20, searchParams: {} }

it.each([0, 12, 23])(
  'uses the full local day for common logs at %i:45',
  (hour) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 31, hour, 45))
    const start = new Date(2026, 11, 31)
    const end = new Date(2026, 11, 31, 23, 59, 59, 999)
    expect(getDefaultTimeRange('common')).toEqual({ start, end })
    expect(buildApiParams({ ...query, isAdmin: false })).toMatchObject({
      start_timestamp: start.getTime() / 1000,
      end_timestamp: Math.floor(end.getTime() / 1000),
    })
  }
)

it('keeps explicit usage log timestamps unchanged', () => {
  const startTime = new Date(2026, 1, 17, 9, 30, 12).getTime()
  const endTime = new Date(2026, 1, 18, 19, 30, 14).getTime()
  expect(
    buildApiParams({
      ...query,
      isAdmin: true,
      searchParams: { startTime, endTime },
    })
  ).toMatchObject({
    start_timestamp: startTime / 1000,
    end_timestamp: endTime / 1000,
  })
})

it('keeps the rolling task and drawing default in seconds and milliseconds', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 1, 17, 10, 15))
  const nextHour = new Date(2026, 1, 17, 11, 15)
  expect(getDefaultTimeRange().end).toEqual(nextHour)
  expect(buildBaseParams(query).end_timestamp).toBe(nextHour.getTime() / 1000)
  expect(
    buildBaseParams({ ...query, useMilliseconds: true }).end_timestamp
  ).toBe(nextHour.getTime())
})
