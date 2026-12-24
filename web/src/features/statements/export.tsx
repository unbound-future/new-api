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
import { Download04Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api'
import { handleServerError } from '@/lib/handle-server-error'

import { base, type Filters } from './data'
import type { Request } from './excel/report'

type Format = 'csv' | 'xlsx'
function convert(request: Request, signal: AbortSignal) {
  const worker = new Worker(new URL('./excel.worker.ts', import.meta.url), {
    type: 'module',
  })
  return new Promise<Blob>((resolve, reject) => {
    const fail = () => reject(new Error('conversion'))
    worker.addEventListener('error', fail)
    worker.addEventListener('messageerror', fail)
    worker.addEventListener(
      'message',
      ({ data }: MessageEvent<Blob | string>) => {
        if (data instanceof Blob) resolve(data)
        else reject(new Error(data))
      }
    )
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    })
    worker.postMessage(request)
  }).finally(() => worker.terminate())
}

export function Exports({
  filters,
  disabled,
}: {
  filters: Filters
  disabled: boolean
}) {
  const { t, i18n } = useTranslation()
  const current = useRef<AbortController | null>(null)
  useEffect(() => () => current.current?.abort(), [])
  const task = useMutation({
    retry: false,
    mutationFn: async (format: Format) => {
      if (current.current) return
      const controller = new AbortController()
      current.current = controller
      const { signal } = controller
      const timeout = window.setTimeout(
        () => controller.abort(new Error('timeout')),
        220000
      )
      try {
        const { data: csv } = await api.get<Blob>(`${base}export`, {
          params: filters,
          responseType: 'blob',
          timeout: 100000,
          disableDuplicate: true,
          signal,
        })
        signal.throwIfAborted()
        if (!csv.type.includes('text/csv')) throw new Error('Not a snapshot')
        const zh = i18n?.language?.startsWith('zh') ?? false
        const blob =
          format === 'csv' ? csv : await convert({ csv, filters, zh }, signal)
        signal.throwIfAborted()
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = `statements-${filters.from}-${filters.to}.${format}`
        a.click()
        window.setTimeout(() => URL.revokeObjectURL(a.href), 30000)
      } catch (error) {
        if (!signal.aborted) throw error
        if (signal.reason?.name !== 'AbortError') throw signal.reason
      } finally {
        window.clearTimeout(timeout)
        current.current = null
      }
    },
    onError: (error, format) =>
      handleServerError(error, undefined, {
        title: t('Export failed'),
        description:
          format === 'xlsx'
            ? t('Narrow the date range or export CSV.')
            : undefined,
      }),
  })
  return (
    <>
      {(['csv', 'xlsx'] as const).map((format) => {
        const running = task.isPending && task.variables === format
        const label = format === 'csv' ? t('Export CSV') : t('Export Excel')
        return (
          <Button
            key={format}
            size='sm'
            variant='outline'
            type='button'
            aria-label={running ? t('Cancel') : label}
            title={running ? t('Cancel') : label}
            disabled={!running && (disabled || task.isPending)}
            onClick={() => {
              if (running) current.current?.abort()
              else task.mutate(format)
            }}
          >
            {running ? (
              <Spinner data-icon='inline-start' aria-hidden='true' />
            ) : (
              <HugeiconsIcon
                icon={Download04Icon}
                data-icon='inline-start'
                aria-hidden='true'
              />
            )}
            {running ? t('Cancel') : label}
          </Button>
        )
      })}
    </>
  )
}
