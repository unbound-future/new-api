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

import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import {
  sideDrawerContentClassName,
  sideDrawerHeaderClassName,
  sideDrawerFormClassName,
} from '@/components/drawer-layout'
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from '@/components/ui/accordion'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatNumber } from '@/lib/format'

import { get, time, usd, type Row, type Usage, type Page } from './data'
import { useLabels } from './labels'

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className='grid min-w-0 grid-cols-2 gap-x-5 gap-y-4 text-sm tabular-nums sm:grid-cols-3'>
      {items.map(([k, v]) => (
        <div className='min-w-0' key={k}>
          <dt className='text-muted-foreground mb-1 text-xs'>{k}</dt>
          <dd className='font-medium [overflow-wrap:anywhere]'>{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  )
}

function UsageFacts({ item: r }: { item: Usage }) {
  const { t } = useTranslation()
  return (
    <Facts
      items={[
        [
          t('Input tokens'),
          r.UnknownInput ? t('Unknown') : formatNumber(r.Input),
        ],
        [t('Output tokens'), formatNumber(r.Output)],
        [t('Calls'), formatNumber(r.Calls)],
        [t('Cache read'), formatNumber(r.Reads)],
        [t('Cache write'), formatNumber(r.Writes)],
        [t('Zero-cost calls'), formatNumber(r.Free)],
        [`${t('Cache write')} · 5m`, formatNumber(r.Write5m)],
        [`${t('Cache write')} · 1h`, formatNumber(r.Write1h)],
        [`${t('Cache write')} · 12h`, formatNumber(r.Write12h)],
        [t('Before ratio (USD)'), r.BaseUSD || t('Unknown')],
        [t('Quota'), formatNumber(r.Quota)],
      ]}
    />
  )
}

function Pricing({ row: r }: { row: Row }) {
  const { t } = useTranslation()
  const label = useLabels()
  const s = r.Terms
  const unknown = t('Unknown')
  const rates: [string, ReactNode][] =
    s.Method === 'request'
      ? [[`${t('Per request')} $`, s.Rates?.fixed ?? unknown]]
      : Object.entries({
          p: t('Input tokens'),
          c: t('Output tokens'),
          cr: t('Cache read'),
          cc: t('Cache write'),
          cc5m: `${t('Cache write')} · 5m`,
          cc1h: `${t('Cache write')} · 1h`,
          cc12h: `${t('Cache write')} · 12h`,
        }).map(([k, name]): [string, ReactNode] => [
          `${name} $/M`,
          s.Rates?.[k] ?? unknown,
        ])
  const ratio =
    s.Ratio == null
      ? unknown
      : `${s.Ratio}×${s.Special ? ` (${t('User')})` : ''}`
  return (
    <div className='flex flex-col gap-5 divide-y [&>section]:pb-5'>
      <section>
        <h3 className='mb-3 font-semibold'>{t('Pricing')}</h3>
        <Facts
          items={[
            [t('Billing method'), label(s.Method)],
            [
              t('Matched tier'),
              `${s.Tier || '—'}${s.Estimate ? ` (${t('Estimated')})` : ''}`,
            ],
            [t('Effective ratio'), ratio],
            ...rates,
          ]}
        />
      </section>
      <section>
        <h3 className='mb-3 font-semibold'>{t('Usage')}</h3>
        <UsageFacts item={r} />
      </section>
      <section>
        <h3 className='mb-3 font-semibold'>{t('Billing source')}</h3>
        <Facts
          items={[
            [t('User group'), s.UserGroup || '—'],
            [t('Usage group'), s.UseGroup || '—'],
            [t('Token name'), s.Token || s.TokenID || '—'],
            [t('Channel'), s.Channel || s.ChannelID || '—'],
            [t('Channel tag'), s.Tag || '—'],
            [t('Upstream host'), s.Origin || '—'],
          ]}
        />
      </section>
    </div>
  )
}

function LinkedEntries({ row }: { row: Row }) {
  const { t } = useTranslation()
  const [pages, setPages] = useState<number[]>([0])
  const after = pages.at(-1)
  const { data, isError, refetch } = useQuery({
    queryKey: ['statements', 'details', row.ID, after],
    queryFn: ({ signal }) =>
      get<Page>('details', { id: row.ID, after }, signal),
    gcTime: 0,
  })
  if (isError) {
    return (
      <Alert variant='destructive'>
        <AlertDescription>
          {t('Unable to load statements')}
          <Button variant='outline' onClick={() => void refetch()}>
            {t('Refresh')}
          </Button>
        </AlertDescription>
      </Alert>
    )
  }
  if (!data) return <Skeleton className='h-24' />
  return (
    <div className='flex min-w-0 flex-col gap-3'>
      {data.Missing && data.Items.length > 0 && (
        <p className='text-muted-foreground text-xs' role='status'>
          {t('Missing logs')}
        </p>
      )}
      {!data.Items.length && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              {data.Missing ? t('Missing logs') : t('No results')}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
      <Accordion key={after}>
        {data.Items.map((item) => (
          <AccordionItem key={item.ID} value={item.ID}>
            <AccordionTrigger className='items-center gap-2'>
              <span className='flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 pe-1 tabular-nums'>
                <span className='flex flex-col gap-1'>
                  {time(item.At)}
                  <span className='text-muted-foreground text-xs'>
                    {t('Log ID')} · {item.ID}
                  </span>
                </span>
                <span className='min-w-0 [overflow-wrap:anywhere]'>
                  {usd(item.NetUSD, t('Unknown'))}
                </span>
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <div className='bg-muted/40 flex flex-col gap-4 rounded-lg p-4'>
                <div className='flex min-w-0 items-center justify-between gap-3'>
                  <div className='min-w-0 [overflow-wrap:anywhere]'>
                    <p className='text-muted-foreground text-xs'>
                      {t('Request ID')}
                    </p>
                    {item.Request || '—'}
                  </div>
                  {item.Request && <CopyButton value={item.Request} />}
                </div>
                <div>
                  {t('Original day')}:{' '}
                  {row.Kind === 'consume'
                    ? row.Day
                    : item.OriginalDay || t('Unknown')}
                </div>
                <UsageFacts item={item} />
              </div>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
      {(pages.length > 1 || !!data.Next) && (
        <div className='flex items-center justify-end gap-3'>
          <Button
            size='sm'
            variant='outline'
            disabled={pages.length === 1}
            onClick={() => setPages(pages.slice(0, -1))}
          >
            {t('Previous page')}
          </Button>
          {pages.length}
          <Button
            size='sm'
            variant='outline'
            disabled={!data.Next}
            onClick={() => setPages([...pages, data.Next])}
          >
            {t('Next page')}
          </Button>
        </div>
      )}
    </div>
  )
}
export function Details({ row, close }: { row: Row; close: () => void }) {
  const { t } = useTranslation()
  const label = useLabels()
  const [logsVisited, setLogsVisited] = useState(false)
  return (
    <Sheet
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <SheetContent className={sideDrawerContentClassName('sm:max-w-2xl')}>
        <SheetHeader className={sideDrawerHeaderClassName('pe-14 sm:pe-14')}>
          <SheetTitle className='[overflow-wrap:anywhere]'>
            {row.Customer || t('Unknown')} · {row.Model}
          </SheetTitle>
          <SheetDescription className='[overflow-wrap:anywhere]'>
            {row.Day} · UTC+8 ·{' '}
            {row.Terms.Channel || row.Terms.ChannelID || '—'}
          </SheetDescription>
        </SheetHeader>
        <div className={sideDrawerFormClassName('gap-4')}>
          <div className='bg-muted/40 flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4'>
            <div className='flex min-w-0 flex-col gap-1'>
              <span className='text-muted-foreground text-xs'>
                {t('Net billed (USD)')}
              </span>
              <strong className='text-xl [overflow-wrap:anywhere] tabular-nums'>
                {usd(row.NetUSD, t('Unknown'))}
              </strong>
            </div>
            <span className='text-sm'>
              {label(row.Kind)} · {label(row.Terms.Source)}
            </span>
          </div>
          <Tabs
            defaultValue='pricing'
            onValueChange={(value) => {
              if (value === 'logs') setLogsVisited(true)
            }}
            className='shrink-0 gap-4'
          >
            <TabsList className='w-full' aria-label={t('Details')}>
              <TabsTrigger value='pricing'>{t('Pricing details')}</TabsTrigger>
              <TabsTrigger value='logs'>
                {t('Line items')} ({formatNumber(row.Entries)})
              </TabsTrigger>
            </TabsList>
            <TabsContent value='pricing'>
              <Pricing row={row} />
            </TabsContent>
            <TabsContent value='logs' keepMounted>
              {logsVisited && <LinkedEntries row={row} />}
            </TabsContent>
          </Tabs>
        </div>
      </SheetContent>
    </Sheet>
  )
}
