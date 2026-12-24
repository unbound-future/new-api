import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { SettingsSwitchField } from '@/features/system-settings/components/settings-form-layout'
import { useUpdateOption } from '@/features/system-settings/hooks/use-update-option'

type BillingTokenSwitchProps = {
  username: string
  enabled: boolean
  onSaved: (enabled: boolean) => void
}

export function BillingTokenSwitch(props: BillingTokenSwitchProps) {
  const { t } = useTranslation()
  const [next, setNext] = useState<boolean>()
  const update = useUpdateOption()
  const label = t('Billable tokens ×2')

  return (
    <>
      <SettingsSwitchField
        controlId='billing-token-double'
        label={label}
        description={t(
          'Double token counts before tier selection and pricing. Applies to new requests on confirmation.'
        )}
        checked={props.enabled}
        disabled={update.isPending}
        onCheckedChange={setNext}
      />
      <ConfirmDialog
        open={next !== undefined}
        onOpenChange={(open) => {
          if (!open && !update.isPending) setNext(undefined)
        }}
        title={t('Confirm changes')}
        desc={`${props.username} · ${label} · ${next ? t('Enabled') : t('Disabled')}`}
        isLoading={update.isPending}
        handleConfirm={() => {
          if (next === undefined || update.isPending) return
          update.mutate(
            { key: 'BillingTokenDoubleUser2', value: next },
            {
              onSuccess: () => props.onSaved(next),
              onSettled: () => setNext(undefined),
            }
          )
        }}
      />
    </>
  )
}
