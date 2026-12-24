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
import { Blob as NodeBlob } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'

import { beforeAll, afterAll, vi, expect, it } from 'vitest'

import { columns, LimitError, type Entry } from '../excel/csv'
import { buildReport } from '../excel/report'

// Use the same Blob implementation as Node fetch/Response. jsdom otherwise
// stringifies compressed Node Blob parts when combining the archive.
beforeAll(() => {
  vi.stubGlobal('Blob', NodeBlob)
})
afterAll(() => vi.unstubAllGlobals())
const filters = {
  from: '2026-12-01',
  to: '2026-12-22',
  customer: '',
  model: '',
  channel: '',
}
const header = `${columns.join(',')}\n`
const entry: Partial<Entry> = {
  'Date (UTC+8)': '2026-12-21',
  Customer: 'same',
  Model: 'alpha',
  Channel: 'east',
  Kind: 'consume',
  Calls: '2',
  'Net USD': '0.117816',
  'User ID': '100',
  'Channel ID': '55',
}
function row(change: Partial<Entry> = {}) {
  const e = { ...entry, ...change }
  return `${columns
    .map((k) => `"${(e[k] ?? '').replaceAll('"', '""')}"`)
    .join(',')}\n`
}
const report = (data: string, zh = true, channel = '') =>
  buildReport({ csv: new Blob([data]), filters: { ...filters, channel }, zh })
async function unpack(data: string, zh = true, channel = '') {
  const file = await report(header + data, zh, channel)
  const bytes = Buffer.from(await file.arrayBuffer())
  const files: Record<string, string> = {}
  let p = 0
  while (bytes.readUInt32LE(p) === 0x04034b50) {
    const length = bytes.readUInt32LE(p + 18)
    const start = p + 30 + bytes.readUInt16LE(p + 26)
    const key = bytes.toString('utf8', p + 30, start)
    files[key] = inflateRawSync(
      bytes.subarray(start, start + length)
    ).toString()
    p = start + length
  }
  expect(bytes.readUInt32LE(p)).toBe(0x02014b50)
  expect(bytes.readUInt32LE(bytes.length - 22)).toBe(0x06054b50)
  return files
}
async function extract(data: string, zh = true, channel = '') {
  const files = await unpack(data, zh, channel)
  return Array.from(
    { length: 5 },
    (_, i) => files[`xl/worksheets/sheet${i + 1}.xml`]
  )
}
it('matches the server CSV column contract', () => {
  expect(columns).toHaveLength(45)
  expect(header).not.toMatch(/Review|Pending count|Pending USD/)
  expect(readFileSync(resolve('../controller/statement.go'), 'utf8')).toContain(
    columns.join(',')
  )
})
it.each([true, false])(
  'shows only the unit price currency in the overview note (zh=%s)',
  async (zh) => {
    const [overview] = await extract(row(), zh)
    const sheet = new DOMParser().parseFromString(overview, 'text/xml')
    expect(sheet.querySelector('c[r="B7"]')?.textContent).toBe(
      zh ? '单价单位为美元。' : 'Prices in USD.'
    )
  }
)
it('preserves daily column order and distinguishes cache write tokens from unit prices', async () => {
  const [, daily] = await extract(
    row({ 'Before USD': '0.14727', Ratio: '0.8' })
  )
  const headings = [
    ...daily.split('</row>')[0].matchAll(/<t [^>]*>([^<]*)<\/t>/g),
  ].map((m) => m[1])
  expect(headings).toHaveLength(32)
  expect(new Set(headings).size).toBe(32)
  expect(headings.slice(4, 15)).toEqual([
    '渠道名称',
    '用户分组',
    '使用分组',
    '渠道标签',
    '上游地址',
    '令牌名称',
    '计费方式',
    '命中阶梯',
    '倍率前总价 (USD)',
    '用户/分组倍率',
    '折算后总价 (USD)',
  ])
  expect(headings.slice(21)).toEqual([
    '输入单价/M',
    '输出单价/M',
    '缓存读单价/M',
    '缓存写单价/M',
    '缓存写 5 分钟 Token',
    '缓存写 1 小时 Token',
    '缓存写 12 小时 Token',
    '缓存写 5 分钟单价/M',
    '缓存写 1 小时单价/M',
    '缓存写 12 小时单价/M',
    '单次价格 (USD)',
  ])
  expect(daily).toMatch(/r="M2"[^>]*><v>0\.14727<\/v>/)
  expect(daily).toMatch(/r="N2"[^>]*><v>0\.8<\/v>/)
  expect(daily).toMatch(/r="O2"[^>]*><v>0\.117816<\/v>/)
})
it.each([true, false])(
  'omits internal fields from every tab even with a channel filter (zh=%s)',
  async (zh) => {
    const sheets = await extract(
      row({
        'User ID': '51201991',
        'Channel ID': '61201992',
        'Token ID': '71201993',
        Unit: '81201994',
        'Special ratio': 'true',
        Source: 'subscription',
        Entries: '9128374',
        'Confirmed wallet USD': '0.812345',
        'Subscription billed USD': '0.912345',
        Quota: '2345678',
        Activated: '2026-12-10 11:22:33',
        Updated: '2026-12-21 12:23:34',
        'Possible loss': '2026-12-20 13:24:35',
      }),
      zh,
      '61201992'
    )
    expect(sheets[0]).toContain('>east</t>')
    expect(sheets[0]).toMatch(/r="B9"[^>]*><v>0\.117816<\/v>/)
    expect(sheets[1]).not.toContain('xSplit=')
    expect(sheets[1]).toContain(
      'ySplit="1" topLeftCell="A2" activePane="bottomLeft"'
    )
    for (const sheet of sheets) {
      expect(sheet).not.toMatch(
        /记录数|扣费来源|>Entries<|>Source<|>订阅<|>subscription<|9128374/
      )
      expect(sheet).not.toMatch(
        /单位额度|特殊倍率|客户 ID|渠道 ID|令牌 ID|>Unit<|Special ratio|User ID|Channel ID|Token ID/
      )
      expect(sheet).not.toMatch(/51201991|61201992|71201993|81201994/)
      expect(sheet).not.toMatch(
        /已确认钱包扣费|订阅计费|>额度<|起算时间|最后更新|可能缺失时间|Confirmed wallet USD|Subscription billed USD|>Quota<|>Activated<|>Updated<|Possible loss/
      )
      expect(sheet).not.toMatch(
        /0\.812345|0\.912345|2345678|11:22:33|12:23:34|13:24:35/
      )
      expect(sheet).not.toMatch(/核对状态|待核对|>Review<|pending/i)
    }
    for (const sheet of sheets.slice(2)) {
      expect(sheet).toContain('xSplit="1"')
      expect(sheet).toContain('autoFilter ref="A1:I2"')
      expect(sheet).toMatch(/r="C2"[^>]*><v>0\.117816<\/v>/)
    }
  }
)
it.each([true, false])(
  'distinguishes totals and groups all prices, including refunds and N/A (zh=%s)',
  async (zh) => {
    const files = await unpack(
      row({ 'Before USD': '0.15', 'Input/M': '1', 'Price/request': 'N/A' }) +
        row({ Kind: 'refund', 'Net USD': '-0.02', 'Price/request': '0.02' }),
      zh
    )
    const parser = new DOMParser()
    const styles = parser.parseFromString(files['xl/styles.xml'], 'text/xml')
    const formats = styles.querySelectorAll('cellXfs > xf')
    const fills = styles.querySelectorAll('fills > fill')
    const sheets = [1, 2, 3, 4, 5].map((i) =>
      parser.parseFromString(files[`xl/worksheets/sheet${i}.xml`], 'text/xml')
    )
    const color = (sheet: Document, ref: string) => {
      const id = sheet.querySelector(`c[r="${ref}"]`)?.getAttribute('s')
      if (!id) throw new Error(`Missing cell style at ${ref}`)
      const fill = formats[Number(id)].getAttribute('fillId')
      if (!fill) throw new Error(`Missing fill at ${ref}`)
      return fills[Number(fill)].querySelector('fgColor')?.getAttribute('rgb')
    }
    const [overview, daily, ...groups] = sheets
    const placeholder = daily.querySelector('c[r="AF2"]')
    expect(placeholder?.textContent).toBe('N/A')
    expect(placeholder?.getAttribute('s')).toBe(
      daily.querySelector('c[r="V2"]')?.getAttribute('s')
    )
    for (const n of [1, 2, 3]) {
      const before = color(daily, `M${n}`)
      const net = color(daily, `O${n}`)
      const price = color(daily, `V${n}`)
      expect(new Set([before, net, price, color(daily, `Z${n}`)]).size).toBe(4)
      for (const key of ['W', 'X', 'Y', 'AC', 'AD', 'AE', 'AF']) {
        expect(color(daily, `${key}${n}`)).toBe(price)
      }
    }
    for (const sheet of groups) {
      for (const n of [1, 2]) {
        expect(color(sheet, `B${n}`)).toBe(color(daily, `M${n}`))
        expect(color(sheet, `C${n}`)).toBe(color(daily, `O${n}`))
      }
    }
    expect(color(overview, 'B8')).toBe(color(daily, 'M2'))
    expect(color(overview, 'B9')).toBe(color(daily, 'O3'))
  }
)
it('groups identical names by ID without displaying IDs and counts refunds only once', async () => {
  const [overview, daily, users, models, channels] = await extract(
    row() +
      row({ Kind: 'refund', 'Net USD': '-0.02', Calls: '0' }) +
      row({ 'User ID': '101', 'Channel ID': '56', 'Net USD': '0.001232' })
  )
  expect(overview).toContain('<v>0.099048</v>')
  expect(overview).toContain('未知')
  expect(daily).toContain('autoFilter ref="A1:AF4"')
  expect(daily).toContain('state="frozen"')
  expect(daily).toContain('退款')
  for (const sheet of [users, channels]) {
    expect(sheet).toContain('<v>0.097816</v>')
    expect(sheet).toContain('<v>0.001232</v>')
  }
  expect(models).toContain('<v>0.099048</v>')
})
it('uses net rather than unknown base amounts to style refund summaries', async () => {
  const [, daily, ...summaries] = await extract(
    row({ Kind: 'refund', 'Net USD': '-0.02' })
  )
  const refundStyle = daily.match(/r="O2" s="(\d+)"/)?.[1]
  expect(refundStyle).toBeDefined()
  for (const sheet of summaries) {
    expect(sheet).toContain(`r="C2" s="${refundStyle}"><v>-0.02</v>`)
  }
})
it('keeps quoted Unicode and formula-like text literal across chunks', async () => {
  const text = '=a,"客户" & <test>\n_x0041_'
  const [overview, daily] = await extract(
    row({
      Customer: text,
      'User ID': '0012345678901234567',
      'Net USD': '0.0000000000000001',
    }).repeat(1200)
  )
  expect(daily).toContain('=a,"客户" &amp; &lt;test&gt;\n_x005F_x0041_')
  expect(daily).not.toContain('<f>')
  expect(daily.includes('0012345678901234567')).toBe(false)
  expect(overview).toContain('<v>0.00000000000012</v>')
  expect(daily.slice(-150)).toContain('AF1201')
})
it('preserves zero and does not turn an empty export into zero spend', async () => {
  expect((await extract(''))[0]).toContain('没有匹配的账单')
  const [overview] = await extract(row({ 'Net USD': '0', Free: '2' }))
  expect(overview).toContain('<v>0</v>')
  expect(overview).toContain('零计费次数')
})
it('rejects malformed or oversized snapshots without partial XLSX', async () => {
  await expect(report('other,header\n')).rejects.toThrow()
  await expect(report(header + row().slice(0, -1))).rejects.toThrow()
  await expect(
    report(header + row({ Customer: 'A'.repeat(32768) }))
  ).rejects.toBeInstanceOf(LimitError)
})
