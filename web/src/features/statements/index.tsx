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
  Delete02Icon,
  Search01Icon,
  RefreshIcon,
  Clock01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SectionPageLayout } from '@/components/layout'
import { StatusBadge } from '@/components/status-badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { FieldGroup, Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { formatNumber } from '@/lib/format'

import { Clear } from './clear'
import {
  get,
  initialFilters,
  time,
  today,
  type List,
  type Row,
  type Cursor,
  type Filters,
} from './data'
import { Details } from './details'
import { Exports } from './export'
import { Ledger, Totals } from './ledger'

function FilterBar({
  filters,
  change,
  apply,
  busy,
}: {
  filters: Filters
  change: (value: Filters) => void
  apply: (value: Filters) => void
  busy: boolean
}) {
  const { t } = useTranslation()
  const fields = {
    from: t('Start date'),
    to: t('End date'),
    customer: t('Customer'),
    model: t('Model'),
    channel: t('Channel ID'),
  }
  const types = {
    from: 'date',
    to: 'date',
    customer: 'text',
    model: 'text',
    channel: 'number',
  }
  const placeholders: Partial<Filters> = {
    customer: t('All users'),
    model: t('All models'),
    channel: t('All channels'),
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        apply(filters)
      }}
    >
      <FieldGroup className='grid grid-cols-2 items-end gap-3 @2xl:grid-cols-3 @5xl:grid-cols-[minmax(9.8rem,1fr)_minmax(9.8rem,1fr)_1.15fr_1.35fr_0.8fr_auto]'>
        {(Object.keys(fields) as (keyof Filters)[]).map((k) => {
          const date = types[k] === 'date'
          const min = {
            to: filters.from,
            channel: 1,
            from: undefined,
            customer: undefined,
            model: undefined,
          }[k]
          return (
            <Field key={k} className='min-w-0 gap-1.5'>
              <FieldLabel
                className='text-muted-foreground text-xs'
                htmlFor={`bill-${k}`}
              >
                {fields[k]}
              </FieldLabel>
              <Input
                id={`bill-${k}`}
                type={types[k]}
                required={date}
                min={min}
                max={date ? today() : undefined}
                placeholder={placeholders[k]}
                value={filters[k]}
                onChange={(e) => change({ ...filters, [k]: e.target.value })}
              />
            </Field>
          )
        })}
        <div className='flex flex-wrap items-end gap-1.5'>
          <Button className='flex-1' type='submit' disabled={busy}>
            <HugeiconsIcon
              icon={Search01Icon}
              data-icon='inline-start'
              aria-hidden='true'
            />
            {t('Search')}
          </Button>
          <Button
            type='button'
            variant='outline'
            size='icon'
            title={t('Reset')}
            aria-label={t('Reset')}
            onClick={() => apply(initialFilters())}
          >
            <HugeiconsIcon icon={RefreshIcon} aria-hidden='true' />
          </Button>
        </div>
      </FieldGroup>
    </form>
  )
}
function SyncStatus({ data }: { data: List }) {
  const { t } = useTranslation()
  const stale = data.Paused || data.Delayed
  const updated = data.Paused ? t('Paused') : t('Delayed')
  return (
    <div className='text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs tabular-nums'>
      <StatusBadge
        type='text'
        showDot
        copyable={false}
        variant={stale ? 'warning' : 'success'}
        label={stale ? updated : t('Up to date')}
      />
      <span className='inline-flex items-center gap-1.5'>
        <HugeiconsIcon
          icon={Clock01Icon}
          aria-hidden='true'
          className='size-3.5'
        />
        {t('Last updated')} {time(data.Progress.Last)}
      </span>
    </div>
  )
}
export function Statements() {
  const { t } = useTranslation()
  const [filters, setFilters] = useState(initialFilters)
  const [applied, setApplied] = useState(filters)
  const [history, setHistory] = useState<Cursor[]>([])
  const [selected, setSelected] = useState<Row>()
  const [clear, setClear] = useState(false)
  const cursor = history.at(-1)
  const query = useQuery({
    queryKey: ['statements', applied, cursor],
    queryFn: ({ signal }) => get<List>('', { ...applied, ...cursor }, signal),
    refetchInterval: 300000,
    gcTime: 0,
  })
  const data = query.data
  const pending = JSON.stringify(filters) !== JSON.stringify(applied)
  function apply(values: Filters) {
    setFilters(values)
    setApplied(values)
    setHistory([])
    if (!cursor && JSON.stringify(values) === JSON.stringify(applied)) {
      void query.refetch()
    }
  }
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Statements')}</SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        <div className='flex flex-wrap items-center gap-2'>
          <Exports filters={applied} disabled={!data || pending} />
          <Button
            variant='ghost'
            size='icon'
            aria-label={t('Clear daily statements')}
            title={t('Clear daily statements')}
            disabled={!data?.Progress.VerifiedDay}
            onClick={() => setClear(true)}
          >
            <HugeiconsIcon icon={Delete02Icon} aria-hidden='true' />
          </Button>
        </div>
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        <div className='@container mx-auto flex min-w-0 flex-col gap-5 pb-3'>
          <FilterBar
            filters={filters}
            change={setFilters}
            apply={apply}
            busy={query.isFetching && !pending}
          />
          {query.isError && (
            <Alert variant='destructive'>
              <AlertDescription>
                {t('Unable to load statements')}
              </AlertDescription>
            </Alert>
          )}
          {query.isPending && <Skeleton className='h-44' />}
          {data && (
            <>
              {data.Incomplete && (
                <Alert variant='destructive'>
                  <AlertDescription>
                    {t('Source logs may be incomplete')} ·{' '}
                    {time(data.Progress.Loss)}
                  </AlertDescription>
                </Alert>
              )}
              {!!data.Rows.length &&
                (data.Totals ? (
                  <Totals summary={data.Totals} />
                ) : (
                  <p className='text-muted-foreground text-sm' role='status'>
                    {t('Filtered totals are temporarily unavailable.')}
                  </p>
                ))}
              <section className='flex min-w-0 flex-col gap-3'>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <h3 className='text-sm font-semibold'>
                    {t('Statement rows')}{' '}
                    {data.Totals && (
                      <span className='text-muted-foreground ms-1 font-normal'>
                        ({formatNumber(data.Totals.Rows)})
                      </span>
                    )}
                  </h3>
                  <SyncStatus data={data} />
                </div>
                {data.Rows.length ? (
                  <Ledger rows={data.Rows} open={setSelected} />
                ) : (
                  <Empty className='border'>
                    <EmptyHeader>
                      <EmptyTitle>
                        {data.Delayed || data.Paused || data.Incomplete
                          ? t('No data available')
                          : t('No results')}
                      </EmptyTitle>
                    </EmptyHeader>
                  </Empty>
                )}
                {(!!cursor || !!data.Next) && (
                  <div className='ms-auto flex items-center gap-3 text-sm'>
                    <Button
                      variant='outline'
                      size='icon-sm'
                      aria-label={t('Previous page')}
                      disabled={!cursor || pending}
                      onClick={() => setHistory(history.slice(0, -1))}
                    >
                      <HugeiconsIcon
                        icon={ArrowLeft01Icon}
                        aria-hidden='true'
                      />
                    </Button>
                    {history.length + 1}
                    <Button
                      variant='outline'
                      size='icon-sm'
                      aria-label={t('Next page')}
                      disabled={!data.Next || pending}
                      onClick={() =>
                        setHistory([
                          ...history,
                          { day: data.NextDay, after: data.Next },
                        ])
                      }
                    >
                      <HugeiconsIcon
                        icon={ArrowRight01Icon}
                        aria-hidden='true'
                      />
                    </Button>
                  </div>
                )}
              </section>
              {clear && (
                <Clear
                  max={data.Progress.VerifiedDay}
                  close={() => setClear(false)}
                />
              )}
            </>
          )}
          {selected && (
            <Details row={selected} close={() => setSelected(undefined)} />
          )}
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
