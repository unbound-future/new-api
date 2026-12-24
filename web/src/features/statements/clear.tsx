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
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { FieldGroup, Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

import { base, type Preview } from './data'

export function Clear({ max, close }: { max: string; close: () => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [from, setFrom] = useState(max)
  const [to, setTo] = useState(max)
  const [preview, setPreview] = useState<Preview>()
  const action = useMutation({
    mutationFn: async (token: string) => {
      const res = await api.post<{ data: Preview; success: boolean }>(
        `${base}clear`,
        { From: from, To: to, Confirm: token }
      )
      return requireServerSuccess(res.data).data
    },
    onSuccess: (v) => {
      if (!v.Committed) {
        setPreview(v)
        return
      }
      toast.success(t('Statements cleared'))
      void qc.invalidateQueries({ queryKey: ['statements'] })
      close()
    },
    onError: () => {
      setPreview(undefined)
      toast.error(t('Unable to clear. Check dates and preview again.'))
    },
  })
  if (preview) {
    return (
      <ConfirmDialog
        destructive
        open
        isLoading={action.isPending}
        onOpenChange={(v) => {
          if (!v) setPreview(undefined)
        }}
        title={t('Clear daily statements')}
        desc={
          <div className='flex flex-col gap-2'>
            <strong>
              {preview.From} — {preview.To} · UTC+8
            </strong>
            <p>
              {t('Rows')}: {preview.Rows} · {t('Log links')}: {preview.Links}
            </p>
            <p>
              {t('Net billed (USD)')}: {preview.Net || t('Unknown')}
            </p>
            <p>
              {t(
                'All customers. No refunds. Source logs are kept. This cannot be undone.'
              )}
            </p>
          </div>
        }
        confirmText={t('Delete')}
        handleConfirm={() => action.mutate(preview.Confirm)}
      />
    )
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('Clear daily statements')}</DialogTitle>
          <DialogDescription>
            UTC+8 ·{' '}
            {t(
              'All customers. No refunds. Source logs are kept. This cannot be undone.'
            )}
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor='clear-from'>{t('Start date')}</FieldLabel>
            <Input
              id='clear-from'
              type='date'
              max={max}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor='clear-to'>{t('End date')}</FieldLabel>
            <Input
              id='clear-to'
              type='date'
              min={from}
              max={max}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </Field>
        </FieldGroup>
        <Button
          disabled={action.isPending || !from || !to || from > to || to > max}
          onClick={() => action.mutate('')}
        >
          {t('Preview')}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
