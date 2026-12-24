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
import type { Filters } from '../data'
import { LimitError, readEntries, type Entry, type Key } from './csv'
import {
  workbook,
  type Sheet,
  type Cell,
  type Line,
  type Tone,
} from './workbook'

export type Request = { csv: Blob; filters: Filters; zh: boolean }
// Explicit display order: internal CSV fields must not leak into the workbook.
const labels = {
  'Date (UTC+8)': '日期 (UTC+8)',
  Customer: '客户',
  Model: '模型',
  Kind: '账单类型',
  Channel: '渠道名称',
  'User group': '用户分组',
  'Usage group': '使用分组',
  'Channel tag': '渠道标签',
  Origin: '上游地址',
  Token: '令牌名称',
  Method: '计费方式',
  Tier: '命中阶梯',
  'Before USD': '倍率前总价 (USD)',
  Ratio: '用户/分组倍率',
  'Net USD': '折算后总价 (USD)',
  Calls: '调用次数',
  Free: '零计费次数',
  Input: '输入 Token',
  Output: '输出 Token',
  Read: '缓存读 Token',
  Write: '缓存写 Token',
  'Input/M': '输入单价/M',
  'Output/M': '输出单价/M',
  'Read/M': '缓存读单价/M',
  'Write/M': '缓存写单价/M',
  Write5m: '缓存写 5 分钟 Token',
  Write1h: '缓存写 1 小时 Token',
  Write12h: '缓存写 12 小时 Token',
  'Write5m/M': '缓存写 5 分钟单价/M',
  'Write1h/M': '缓存写 1 小时单价/M',
  'Write12h/M': '缓存写 12 小时单价/M',
  'Price/request': '单次价格 (USD)',
} satisfies Partial<Record<Key, string>>
type DisplayKey = keyof typeof labels
const order = Object.keys(labels) as DisplayKey[]
const terms = new Map(
  Object.entries({
    consume: '消费',
    refund: '退款',
    supplement: '补扣',
    unknown: '未知',
    request: '按次',
    expression: '阶梯计费',
    ratio: '倍率',
  })
)
const integer = new Set<DisplayKey>([
  'Input',
  'Output',
  'Read',
  'Write',
  'Calls',
  'Free',
  'Write5m',
  'Write1h',
  'Write12h',
])
const localized = new Set<DisplayKey>(['Kind', 'Method'])
function columnTone(key: DisplayKey): Tone {
  if (key === 'Before USD') return 'before'
  if (key === 'Net USD') return 'net'
  if (key.endsWith('/M') || key === 'Price/request') return 'price'
  return 'standard'
}
function dailyCell(key: DisplayKey, row: Entry, zh: boolean): Cell {
  const value = row[key]
  if (key === 'Date (UTC+8)') {
    const days = Date.parse(`${value}T00:00:00Z`) / 86400000 + 25569
    return { value: String(days), format: 'date' }
  }
  if (key === 'Ratio') return { value, format: 'ratio' }
  if (integer.has(key)) return { value, format: 'integer' }
  if (key.endsWith(' USD') || key.endsWith('/M') || key === 'Price/request') {
    return { value, format: 'usd' }
  }
  if (zh && localized.has(key)) return { value: terms.get(value) ?? value }
  return { value }
}

const metrics = [
  'Before USD',
  'Net USD',
  'Calls',
  'Free',
  'Input',
  'Output',
  'Read',
  'Write',
] as const
const netIndex = metrics.indexOf('Net USD')
type Amount = bigint | null
type Group = { name: string; amounts: Amount[] }
function group(name = ''): Group {
  return { name, amounts: metrics.map(() => 0n) }
}
// The Go decimal division used by statementRecord returns up to 16
// fractional digits. Unknown input and prices must never become zero.
function amounts(row: Entry): Amount[] {
  return metrics.map((key) => {
    const raw = row[key]
    if (!raw) return null
    if (!key.endsWith(' USD')) return BigInt(raw)
    if (!/^-?\d+(\.\d{1,16})?$/.test(raw)) throw new Error('Invalid USD')
    const [whole, fraction = ''] = raw.split('.')
    return BigInt(whole + fraction.padEnd(16, '0'))
  })
}
function add(target: Group, values: Amount[]) {
  values.forEach((n, i) => {
    const old = target.amounts[i]
    target.amounts[i] = n === null || old === null ? null : old + n
  })
}
function totals(target: Group, zh: boolean): Cell[] {
  return target.amounts.map((n, i) => {
    if (n === null) return { value: zh ? '未知' : 'Unknown' }
    if (!metrics[i].endsWith(' USD')) {
      return { value: n.toString(), format: 'integer' }
    }
    const digits = (n < 0n ? -n : n).toString().padStart(17, '0')
    const raw = `${digits.slice(0, -16)}.${digits.slice(-16)}`
    return {
      value: (n < 0n ? '-' : '') + raw.replace(/\.?0+$/, ''),
      format: 'usd',
    }
  })
}
export function buildReport({ csv, filters, zh }: Request) {
  const label = (key: DisplayKey) => (zh ? labels[key] : key)
  const dimensions = [
    { name: 'Customer', id: 'User ID', title: zh ? '客户汇总' : 'Customers' },
    { name: 'Model', id: null, title: zh ? '模型汇总' : 'Models' },
    { name: 'Channel', id: 'Channel ID', title: zh ? '渠道汇总' : 'Channels' },
  ] as const
  const groups = dimensions.map(() => new Map<string, Group>())
  const total = group()
  let filteredChannel = ''
  let count = 0
  let groupCount = 0
  async function* daily(): AsyncGenerator<Line> {
    for await (const row of readEntries(csv)) {
      count++
      if (filters.channel && !filteredChannel) filteredChannel = row.Channel
      const values = amounts(row)
      add(total, values)
      dimensions.forEach(({ name, id }, i) => {
        const key = id ? row[id] : ''
        const identity = key && key !== '0' ? `id:${key}` : `name:${row[name]}`
        let current = groups[i].get(identity)
        if (!current) {
          if (++groupCount > 60000) throw new LimitError()
          current = group(row[name])
          groups[i].set(identity, current)
        }
        add(current, values)
      })
      yield {
        cells: order.map((key) => dailyCell(key, row, zh)),
        refund: row.Kind === 'refund',
      }
    }
  }
  function* summary(i: number): Generator<Line> {
    for (const item of groups[i].values()) {
      yield {
        cells: [{ value: item.name }, ...totals(item, zh)],
        refund: (item.amounts[netIndex] ?? 0n) < 0n,
      }
    }
    groups[i].clear()
  }
  function* overview(): Generator<Line> {
    const all = zh ? '全部' : 'All'
    const channel = filters.channel ? filteredChannel || '—' : all
    const items: [string, Cell][] = [
      [
        zh ? '日期范围 (UTC+8)' : 'Dates (UTC+8)',
        { value: `${filters.from} — ${filters.to}` },
      ],
      [label('Customer'), { value: filters.customer || all }],
      [label('Model'), { value: filters.model || all }],
      [label('Channel'), { value: channel }],
      [
        zh ? '账单行数' : 'Statement rows',
        { value: String(count), format: 'integer' },
      ],
      [
        zh ? '金额说明' : 'Scope',
        { value: zh ? '单价单位为美元。' : 'Prices in USD.' },
      ],
    ]
    if (!count) {
      items.push([
        zh ? '状态' : 'Status',
        { value: zh ? '没有匹配的账单' : 'No matching statements' },
      ])
    }
    for (const [value, cell] of items) yield { cells: [{ value }, cell] }
    if (count) {
      for (const [i, cell] of totals(total, zh).entries()) {
        const key = metrics[i]
        yield { cells: [{ value: label(key) }, cell], tone: columnTone(key) }
      }
    }
  }
  const sheets: Sheet[] = [
    {
      title: zh ? '账单总览' : 'Overview',
      headers: zh
        ? ['账单总览', '筛选范围及合计']
        : ['Overview', 'Filters and totals'],
      freeze: 1,
      rows: overview(),
      overview: true,
    },
    {
      title: zh ? '每日账单' : 'Daily statements',
      headers: order.map(label),
      tones: order.map(columnTone),
      freeze: 0,
      rows: daily(),
    },
    ...dimensions.map(({ name, title }, i) => ({
      title,
      headers: [label(name), ...metrics.map(label)],
      tones: [columnTone(name), ...metrics.map(columnTone)],
      rows: summary(i),
      freeze: 1,
    })),
  ]
  return workbook(sheets)
}
