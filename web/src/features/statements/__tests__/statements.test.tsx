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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { Statements } from '..'
import { usd } from '../data'

vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/components/layout', () => {
  const Part = ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
  return {
    SectionPageLayout: Object.assign(Part, {
      Title: Part,
      Content: Part,
      Actions: Part,
    }),
  }
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
function setup(overrides = {}) {
  const day = '2026-01-01'
  const row = {
    Day: day,
    ID: 12,
    Customer: 'Example',
    Model: 'sample',
    Kind: 'consume',
    NetUSD: '6.4',
    BaseUSD: '8',
    Calls: 80,
    Free: 0,
    Input: 5000,
    Output: 15,
    Reads: 100,
    Writes: 30,
    Entries: 80,
    Terms: {
      UserGroup: 'svip',
      UseGroup: 'standard',
      Ratio: 0.8,
      Origin: 'relay.example.test',
      Channel: 'North',
      Method: 'ratio',
      Rates: { p: 8 },
      Source: 'wallet',
    },
  }
  vi.mocked(api.get).mockResolvedValueOnce({
    data: {
      success: true,
      data: {
        Rows: [row],
        Totals: {
          Rows: 1,
          BaseUSD: '8',
          NetUSD: '6.4',
          Calls: 80,
          Input: 5000,
          Output: 15,
        },
        Progress: { Start: 1, Last: 2, VerifiedDay: day },
        Next: 0,
        ...overrides,
      },
    },
  })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <Statements />
    </QueryClientProvider>
  )
  return day
}
it('preserves server decimal precision and distinguishes refunds, zero and unknown', () => {
  expect(usd('-0.082184', 'Unknown')).toBe('-$0.082184')
  expect(usd('0', 'Unknown')).toBe('$0')
  expect(usd('1000000000000.0000000000000001', 'Unknown')).toBe(
    '$1000000000000.0000000000000001'
  )
  expect(usd('', 'Unknown')).toBe('Unknown')
})
it('keeps the complete filtered totals when paging between different amounts', async () => {
  const Totals = {
    Rows: 51,
    BaseUSD: '10',
    NetUSD: '8',
    Calls: 81,
    Input: 5010,
    Output: 19,
  }
  const day = setup({ Totals, Next: 12, NextDay: '2026-01-01' })
  const summary = () => within(screen.getByLabelText('Filtered totals'))
  await screen.findByText('Example')
  expect(summary().getByText('$10')).toBeTruthy()
  expect(summary().getByText('$8')).toBeTruthy()
  expect(summary().getByText('81')).toBeTruthy()
  expect(summary().getByText('19')).toBeTruthy()
  expect(
    screen.getByRole('heading', { name: /Statement rows.*51/ })
  ).toBeTruthy()
  vi.mocked(api.get).mockResolvedValueOnce({
    data: {
      success: true,
      data: {
        Rows: [
          {
            ID: 11,
            Day: day,
            Customer: 'Other',
            Model: 'other',
            Kind: 'consume',
            Terms: {},
            BaseUSD: '2',
            NetUSD: '1.6',
            Calls: 1,
            Input: 10,
            Output: 4,
          },
        ],
        Totals,
        Progress: { Last: 2 },
        Next: 0,
      },
    },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  await screen.findByText('Other')
  expect(summary().getByText('$10')).toBeTruthy()
  expect(summary().getByText('$8')).toBeTruthy()
  expect(within(screen.getByRole('table')).getByText('$1.6')).toBeTruthy()
  expect(api.get).toHaveBeenCalledTimes(2)
})
it('does not substitute a page subtotal when totals are deferred', async () => {
  setup({ Totals: null, Next: 12, Paused: true })
  expect(await screen.findByText('Paused')).toBeTruthy()
  expect(
    screen.getByText('Filtered totals are temporarily unavailable.')
  ).toBeTruthy()
  expect(screen.queryByLabelText('Filtered totals')).toBeNull()
  expect(screen.getAllByText('$6.4')).toHaveLength(1)
})
it('shows unknown original amounts independently of a known billed total', async () => {
  setup({
    Totals: {
      Rows: 2,
      BaseUSD: '',
      NetUSD: '0',
      Calls: 82,
      UnknownInput: true,
      Output: 19,
    },
  })
  const totals = within(await screen.findByLabelText('Filtered totals'))
  expect(totals.getAllByText('Unknown')).toHaveLength(2)
  expect(totals.getByText('$0')).toBeTruthy()
})
it('shows the short page title without the wallet and date hint after loading', async () => {
  setup()
  await screen.findByText('Example')
  expect(screen.getByText('Statements')).toBeTruthy()
  expect(screen.queryByText(/Billed amounts are not confirmed/)).toBeNull()
})
it('shows the last update but not the billing start time', async () => {
  setup()
  expect(
    await screen.findByText('Last updated 1970-01-01 08:00:02')
  ).toBeTruthy()
  expect(screen.queryByText(/Start time|1970-01-01 08:00:01/)).toBeNull()
})
it('uses the same data once for the mobile ledger and keeps its details action', async () => {
  const original = window.matchMedia
  vi.stubGlobal('matchMedia', (q: string) => ({
    ...original(q),
    matches: q.includes('max-width'),
  }))
  setup()
  expect(await screen.findByRole('list')).toBeTruthy()
  const card = within(screen.getByRole('listitem'))
  expect(card.getByText(/Usage group · standard/)).toBeTruthy()
  expect(card.queryByText(/svip/)).toBeNull()
  expect(card.getByText('Original amount')).toBeTruthy()
  expect(card.getByText('$8')).toBeTruthy()
  expect(card.getByText('Amount after ratio')).toBeTruthy()
  expect(card.getAllByText('$6.4')).toHaveLength(1)
  expect(card.getByText('Ratio · 0.8×')).toBeTruthy()
  expect(screen.queryByText(/Start time|1970-01-01 08:00:01/)).toBeNull()
  expect(screen.queryByRole('table')).toBeNull()
  expect(screen.queryByText('Pending reconciliation')).toBeNull()
  expect(screen.getByRole('button', { name: /Details.*Example/ })).toBeTruthy()
  expect(api.get).toHaveBeenCalledTimes(1)
})
it('warns about source gaps and never presents a delayed empty page as zero', async () => {
  setup({ Rows: [], Delayed: true, Incomplete: true })
  expect(await screen.findByText(/Source logs may be incomplete/)).toBeTruthy()
  expect(screen.getByText('Delayed')).toBeTruthy()
  expect(screen.queryByText('Pending reconciliation')).toBeNull()
  expect(screen.getByText('No data available')).toBeTruthy()
  expect(screen.queryByText('Page subtotal')).toBeNull()
})
it('uses the server cursor and does not carry the old subtotal to an empty page', async () => {
  const day = setup({ Next: 12, NextDay: '2026-01-01' })
  vi.mocked(api.get).mockResolvedValueOnce({
    data: {
      success: true,
      data: { Rows: [], Progress: { Start: 1, Last: 2 }, Next: 0 },
    },
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }))
  expect(await screen.findByText('No results')).toBeTruthy()
  expect(api.get).toHaveBeenLastCalledWith(
    '/api/statements/',
    expect.objectContaining({
      params: expect.objectContaining({ after: 12, day }),
    })
  )
  expect(screen.queryByText('Page subtotal')).toBeNull()
})
it('opens pricing first and requests line items only on activation', async () => {
  const user = userEvent.setup()
  setup()
  await user.click(
    await screen.findByRole('button', { name: /Details.*Example/ })
  )
  const dialog = within(await screen.findByRole('dialog'))
  const pricing = dialog.getByRole('tab', { name: 'Pricing details' })
  const logs = dialog.getByRole('tab', { name: 'Line items (80)' })
  expect(api.get).toHaveBeenCalledTimes(1)
  expect(dialog.getAllByRole('tab')).toEqual([pricing, logs])
  expect(pricing.getAttribute('aria-selected')).toBe('true')
  expect(logs.getAttribute('aria-selected')).toBe('false')
  expect(dialog.getByText('Effective ratio')).toBeTruthy()

  await user.click(pricing)
  await user.keyboard('{ArrowRight}')
  expect(document.activeElement).toBe(logs)
  expect(api.get).toHaveBeenCalledTimes(1)
  vi.mocked(api.get).mockResolvedValueOnce({
    data: { success: true, data: { Items: [], Next: 0, Missing: false } },
  })
  await user.keyboard('{Enter}')
  expect(await dialog.findByText('No results')).toBeTruthy()
  expect(logs.getAttribute('aria-selected')).toBe('true')
  expect(api.get).toHaveBeenCalledTimes(2)
  expect(api.get).toHaveBeenLastCalledWith(
    '/api/statements/details',
    expect.objectContaining({ params: { id: 12, after: 0 } })
  )
})
it('returns to pricing without fetching logs when reopening a statement', async () => {
  const user = userEvent.setup()
  const day = setup()
  await user.click(await screen.findByRole('button', { name: day }))
  vi.mocked(api.get).mockResolvedValueOnce({
    data: { success: true, data: { Items: [], Next: 0, Missing: false } },
  })
  await user.click(await screen.findByRole('tab', { name: /Line items/ }))
  await screen.findByText('No results')
  await user.click(screen.getByRole('button', { name: 'Close' }))
  await user.click(await screen.findByRole('button', { name: day }))
  expect(await screen.findByText('Effective ratio')).toBeTruthy()
  expect(api.get).toHaveBeenCalledTimes(2)
})
it('lets the user retry a failed line items request', async () => {
  const day = setup()
  fireEvent.click(await screen.findByRole('button', { name: day }))
  vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(await screen.findByRole('tab', { name: /Line items/ }))
  expect(await screen.findByText('Unable to load statements')).toBeTruthy()
  vi.mocked(api.get).mockResolvedValueOnce({
    data: { success: true, data: { Items: [], Next: 0, Missing: false } },
  })
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Refresh' })
  )
  expect(await screen.findByText('No results')).toBeTruthy()
  expect(api.get).toHaveBeenCalledTimes(3)
})
it('opens linked entries without recomputing totals for deleted logs', async () => {
  const day = setup()
  vi.mocked(api.get).mockResolvedValueOnce({
    data: {
      success: true,
      data: { Entries: 80, Items: [], Next: 0, Missing: true },
    },
  })
  fireEvent.click(await screen.findByRole('button', { name: day }))
  fireEvent.click(await screen.findByRole('tab', { name: 'Line items (80)' }))
  expect(await screen.findByText('Missing logs')).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Line items (80)' })).toBeTruthy()
  expect(screen.queryByText(/^Available/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull()
  expect(screen.queryByText('Pending reconciliation')).toBeNull()
  expect(within(screen.getByRole('dialog')).getByText('$6.4')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Pricing details' }))
  expect(await screen.findByText('relay.example.test')).toBeTruthy()
  const pricing = within(screen.getByRole('dialog'))
  expect(pricing.getByText('svip')).toBeTruthy()
  expect(pricing.getByText('standard')).toBeTruthy()
  expect(screen.getByText('Input tokens $/M')).toBeTruthy()
  expect(within(screen.getByRole('dialog')).getByText('0.8×')).toBeTruthy()
  expect(screen.getByText('Zero-cost calls')).toBeTruthy()
  expect(screen.queryByText('Pending entries')).toBeNull()
  expect(screen.queryByText('Pending amount (USD)')).toBeNull()
})
it('allows paging past a batch of missing logs to retained line items', async () => {
  const day = setup()
  vi.mocked(api.get)
    .mockResolvedValueOnce({
      data: {
        success: true,
        data: { Missing: true, Entries: 80, Items: [], Next: 501 },
      },
    })
    .mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          Missing: false,
          Entries: 80,
          Items: [{ ID: 502, At: 1, NetUSD: '0.25' }],
          Next: 0,
        },
      },
    })
  fireEvent.click(await screen.findByRole('button', { name: day }))
  fireEvent.click(await screen.findByRole('tab', { name: 'Line items (80)' }))
  expect(await screen.findByText('Missing logs')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  expect(await screen.findByText(/Log ID · 502/)).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Pricing details' }))
  expect(await screen.findByText('Effective ratio')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Line items (80)' }))
  expect(
    await screen.findByRole('button', { name: /Log ID · 502/ })
  ).toBeTruthy()
  expect(api.get).toHaveBeenCalledTimes(3)
  expect(screen.queryByText('Missing logs')).toBeNull()
  expect(screen.getByRole('button', { name: 'Next page' })).toHaveProperty(
    'disabled',
    true
  )
})
it('shows the usage group under the customer instead of the user group', async () => {
  setup()
  const ledger = within(await screen.findByRole('table'))
  expect(
    ledger.getByRole('columnheader', { name: 'Customer / Usage group' })
  ).toBeTruthy()
  const customer = ledger.getByRole('cell', { name: /Example/ })
  expect(within(customer).getByText('standard')).toBeTruthy()
  expect(ledger.queryByText('svip')).toBeNull()
})
it('places the ratio between original and billed amounts in its own column', async () => {
  setup()
  const ledger = await screen.findByRole('table')
  const headers = within(ledger).getAllByRole('columnheader')
  expect(headers).toHaveLength(9)
  expect(headers.slice(5, 8).map((h) => h.textContent)).toEqual([
    'Original amount (USD)',
    'Ratio',
    'Amount after ratio (USD)',
  ])
  const cells = within(ledger).getAllByRole('cell')
  expect(cells[5].textContent).toBe('$8')
  expect(cells[6].textContent).toBe('0.8×')
  expect(within(cells[7]).getByText('Wallet')).toBeTruthy()
  expect(within(ledger).getAllByText('$6.4')).toHaveLength(1)
  expect(within(ledger).queryByText('Status')).toBeNull()
  expect(within(ledger).queryByText('Pending reconciliation')).toBeNull()
  expect(within(ledger).getByText('North')).toBeTruthy()
  expect(within(ledger).getByRole('button', { name: /Details/ })).toBeTruthy()
  expect(screen.queryByText('Upstream host')).toBeNull()
  expect(screen.queryByText('Page subtotal')).toBeNull()
  expect(screen.getByLabelText('Filtered totals')).toBeTruthy()
  expect(api.get).toHaveBeenCalledTimes(1)
})
it('does not pass draft filters to export and can reset them', async () => {
  setup()
  await screen.findByText('Example')
  fireEvent.change(screen.getByLabelText('Customer'), {
    target: { value: 'Other' },
  })
  const button = screen.getByRole('button', { name: 'Export CSV' })
  expect(button.hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.queryByDisplayValue('Other')).toBeNull()
  expect(button.hasAttribute('disabled')).toBe(false)
})
it('requires a preview and explicit confirmation before deleting a complete day', async () => {
  const day = setup()
  const preview = {
    From: day,
    To: day,
    Rows: 1,
    Links: 80,
    Net: '6.4',
    Confirm: 'test-preview',
  }
  vi.mocked(api.post)
    .mockResolvedValueOnce({ data: { success: true, data: preview } })
    .mockResolvedValueOnce({
      data: { success: true, data: { Committed: true } },
    })
  await screen.findByText('Example')
  fireEvent.click(
    screen.getByRole('button', { name: 'Clear daily statements' })
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Preview' }))
  await screen.findByText(/Log links: 80/)
  expect(api.post).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() =>
    expect(api.post).toHaveBeenLastCalledWith('/api/statements/clear', {
      From: day,
      To: day,
      Confirm: 'test-preview',
    })
  )
})
