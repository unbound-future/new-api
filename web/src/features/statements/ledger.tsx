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
import {
  ArrowRight01Icon,
  Activity01Icon,
  ArrowDownLeft01Icon,
  ArrowUpRight01Icon,
  Money03Icon,
  Invoice01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'

import {
  StaticDataTable,
  TruncatedCell,
  type StaticDataTableColumn,
} from '@/components/data-table'
import { Button } from '@/components/ui/button'
import { useMediaQuery } from '@/hooks/use-media-query'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { usd, type Row, type Summary } from './data'
import { useLabels } from './labels'

export function Totals({ summary }: { summary: Summary }) {
  const { t } = useTranslation()
  const metrics = [
    {
      label: t('Original total'),
      value: usd(summary.BaseUSD, t('Unknown')),
      icon: Invoice01Icon,
    },
    {
      label: t('Total after ratio'),
      value: usd(summary.NetUSD, t('Unknown')),
      icon: Money03Icon,
    },
    {
      label: t('Calls'),
      value: formatNumber(summary.Calls),
      icon: Activity01Icon,
    },
    {
      label: t('Input tokens'),
      value: summary.UnknownInput ? t('Unknown') : formatNumber(summary.Input),
      icon: ArrowDownLeft01Icon,
    },
    {
      label: t('Output tokens'),
      value: formatNumber(summary.Output),
      icon: ArrowUpRight01Icon,
    },
  ]
  return (
    <dl
      aria-label={t('Filtered totals')}
      className='bg-card grid grid-cols-6 overflow-hidden rounded-xl border @4xl:grid-cols-[1.25fr_1.25fr_0.8fr_1fr_1fr]'
    >
      {metrics.map(({ label, value, icon }, i) => (
        <div
          key={label}
          className={cn(
            'min-w-0 px-3 py-3 @md:px-4 @4xl:col-span-1 @4xl:py-4 @6xl:px-6 @6xl:py-5',
            i < 2 ? 'col-span-3' : 'col-span-2 border-t @4xl:border-t-0',
            i === 1 && 'bg-primary/5',
            i === 2 ? '@4xl:border-s' : i > 0 && 'border-s'
          )}
        >
          <dt className='text-muted-foreground flex items-center gap-1.5 text-xs font-medium [overflow-wrap:anywhere]'>
            <HugeiconsIcon
              icon={icon}
              aria-hidden='true'
              className={cn(
                'size-4 shrink-0',
                i === 1 && 'text-primary',
                i > 1 && 'hidden @md:block'
              )}
            />
            {label}
          </dt>
          <dd
            className={cn(
              'mt-2 font-semibold tracking-tight [overflow-wrap:anywhere] tabular-nums @md:text-xl @5xl:text-2xl',
              i < 2 ? 'text-lg' : 'text-base'
            )}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

type LedgerProps = { rows: Row[]; open: (row: Row) => void }
export function Ledger({ rows, open }: LedgerProps) {
  const { t } = useTranslation()
  const label = useLabels()
  const compact = useMediaQuery('(max-width: 1199px)')
  const day = (r: Row) => (
    <Button variant='link' size='sm' className='px-0' onClick={() => open(r)}>
      {r.Day}
    </Button>
  )
  const net = (r: Row) => (
    <span
      className={cn(
        'font-semibold! [overflow-wrap:anywhere]',
        r.Kind === 'refund' && 'text-success'
      )}
    >
      {usd(r.NetUSD, t('Unknown'))}
    </span>
  )
  const action = (r: Row) => (
    <Button
      variant='ghost'
      size='sm'
      title={t('View details')}
      aria-label={`${t('Details')} · ${r.Day} · ${r.Customer} · ${r.Model} · ${r.ID}`}
      onClick={() => open(r)}
    >
      {t('Details')}
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        data-icon='inline-end'
        aria-hidden='true'
      />
    </Button>
  )
  const channel = (r: Row) =>
    r.Terms.Channel || String(r.Terms.ChannelID || '—')
  const ratio = (r: Row) => (r.Terms.Ratio == null ? '—' : `${r.Terms.Ratio}×`)
  const input = (r: Row) =>
    r.UnknownInput ? t('Unknown') : formatNumber(r.Input)
  if (compact) {
    return (
      <ul className='divide-y rounded-xl border tabular-nums'>
        {rows.map((r) => (
          <li key={r.ID} className='flex min-w-0 flex-col gap-3 p-4 text-sm'>
            <div className='flex flex-wrap items-center gap-3'>
              {day(r)}
              <span className='text-muted-foreground'>{label(r.Kind)}</span>
              <span className='text-muted-foreground ms-auto text-xs'>
                {label(r.Terms.Source)}
              </span>
            </div>
            <div className='flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]'>
              <strong>{r.Model}</strong>
              <span className='text-muted-foreground'>
                {r.Customer} · {channel(r)}
              </span>
              <span className='text-muted-foreground text-xs'>
                {t('Usage group')} · {r.Terms.UseGroup || '—'}
              </span>
            </div>
            <dl className='grid grid-cols-2 gap-3 [overflow-wrap:anywhere]'>
              <div>
                <dt className='text-muted-foreground text-xs'>
                  {t('Original amount')}
                </dt>
                <dd className='mt-1 text-base'>
                  {usd(r.BaseUSD, t('Unknown'))}
                </dd>
              </div>
              <div className='text-end'>
                <dt className='text-muted-foreground text-xs'>
                  {t('Amount after ratio')}
                </dt>
                <dd className='mt-1 grid gap-1 text-base'>
                  {net(r)}
                  <span className='text-muted-foreground text-xs'>
                    {t('Ratio')} · {ratio(r)}
                  </span>
                </dd>
              </div>
            </dl>
            <div className='flex flex-wrap items-end justify-between gap-2'>
              <dl className='flex min-w-0 flex-wrap gap-4'>
                {[
                  [t('Calls'), formatNumber(r.Calls)],
                  [t('Input'), input(r)],
                  [t('Output'), formatNumber(r.Output)],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt className='text-muted-foreground text-xs'>{k}</dt>
                    <dd className='mt-1'>{v}</dd>
                  </div>
                ))}
              </dl>
              {action(r)}
            </div>
          </li>
        ))}
      </ul>
    )
  }
  const columns: StaticDataTableColumn<Row>[] = [
    {
      id: 'day',
      header: t('Date'),
      className: 'w-29 ps-4',
      cellClassName: 'ps-4',
      cell: (r) => (
        <div>
          {day(r)}
          <div data-table-text='secondary' className='text-muted-foreground'>
            {label(r.Kind)}
          </div>
        </div>
      ),
    },
    {
      id: 'customer',
      header: `${t('Customer')} / ${t('Usage group')}`,
      className: 'w-[13%]',
      cell: (r) => (
        <div className='grid gap-1'>
          <TruncatedCell>{r.Customer || t('Unknown')}</TruncatedCell>
          <div
            data-table-text='secondary'
            className='text-muted-foreground min-w-0'
          >
            <TruncatedCell>{r.Terms.UseGroup || '—'}</TruncatedCell>
          </div>
        </div>
      ),
    },
    {
      id: 'model',
      header: `${t('Model')} / ${t('Channel')}`,
      cell: (r) => (
        <div className='grid gap-1'>
          <TruncatedCell>{r.Model || '—'}</TruncatedCell>
          <span data-table-text='secondary' className='text-muted-foreground'>
            <TruncatedCell>{channel(r)}</TruncatedCell>
          </span>
        </div>
      ),
    },
    {
      id: 'calls',
      header: t('Calls'),
      className: 'w-[7%] text-end',
      cellClassName: 'text-end',
      cell: (r) => formatNumber(r.Calls),
    },
    {
      id: 'tokens',
      header: `${t('Input')} / ${t('Output')}`,
      className: 'w-[13%] text-end',
      cellClassName: 'text-end',
      cell: (r) => (
        <div className='flex flex-wrap justify-end gap-x-1.5'>
          {input(r)}
          <span className='text-muted-foreground'>/</span>
          {formatNumber(r.Output)}
        </div>
      ),
    },
    {
      id: 'base',
      header: `${t('Original amount')} (USD)`,
      className: 'w-[13%] text-end',
      cellClassName: 'text-end align-top whitespace-normal',
      cell: (r) => (
        <div className='[overflow-wrap:anywhere]'>
          <span>{usd(r.BaseUSD, t('Unknown'))}</span>
        </div>
      ),
    },
    {
      id: 'ratio',
      header: t('Ratio'),
      className: 'w-[8%] text-end',
      cellClassName: 'text-end align-top',
      cell: ratio,
    },
    {
      id: 'net',
      header: `${t('Amount after ratio')} (USD)`,
      className: 'w-[13%] text-end',
      cellClassName: 'text-end align-top whitespace-normal',
      cell: (r) => (
        <div className='grid gap-1'>
          {net(r)}
          <span data-table-text='secondary' className='text-muted-foreground'>
            {label(r.Terms.Source)}
          </span>
        </div>
      ),
    },
    {
      id: 'details',
      header: <span className='sr-only'>{t('Details')}</span>,
      className: 'w-24',
      cellClassName: 'text-end pe-3',
      cell: action,
    },
  ]
  return (
    <StaticDataTable
      data={rows}
      getRowKey={(r) => r.ID}
      columns={columns}
      className='rounded-xl'
      headerRowClassName='bg-muted/50'
      tableClassName='table-fixed tabular-nums [&_th]:whitespace-normal [&_th]:text-muted-foreground [&_th]:text-xs [&_td]:py-3'
    />
  )
}
