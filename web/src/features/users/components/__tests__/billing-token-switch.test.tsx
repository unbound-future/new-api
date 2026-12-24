import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'

import { BillingTokenSwitch } from '../billing-token-switch'

function Account() {
  const [enabled, setEnabled] = useState(false)
  return (
    <BillingTokenSwitch
      username='chaowei'
      enabled={enabled}
      onSaved={setEnabled}
    />
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

test('only saves the billing switch on confirmation and retains the saved value on failure', async () => {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  const save = vi
    .spyOn(api, 'put')
    .mockResolvedValueOnce({ data: { success: true } })
    .mockResolvedValueOnce({ data: { success: false, message: 'failed' } })
  render(
    <QueryClientProvider client={client}>
      <Account />
    </QueryClientProvider>
  )
  const toggle = screen.getByRole('switch', { name: 'Billable tokens ×2' })
  expect(toggle).not.toBeChecked()
  fireEvent.click(toggle)
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(toggle)
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
  await waitFor(() => expect(toggle).toBeChecked())
  expect(save).toHaveBeenCalledWith('/api/option/', {
    key: 'BillingTokenDoubleUser2',
    value: true,
  })
  fireEvent.click(toggle)
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
  await waitFor(() =>
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  )
  expect(save).toHaveBeenCalledWith('/api/option/', {
    key: 'BillingTokenDoubleUser2',
    value: false,
  })
  expect(toggle).toBeChecked()
  client.clear()
})
