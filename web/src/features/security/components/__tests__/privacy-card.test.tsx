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
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'

import { PrivacyCard } from '../privacy-card'

it('explains mandatory IP logging without offering an opt-out', async () => {
  const user = userEvent.setup()
  render(<PrivacyCard />)
  const toggle = screen.getByRole('switch', { name: 'Record IP Address' })
  expect(toggle).toBeChecked()
  expect(toggle).toHaveAttribute('data-disabled')
  expect(
    screen.getByText(
      'IP addresses are always recorded in usage and error logs. This setting cannot be disabled.'
    )
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Save Settings' })
  ).not.toBeInTheDocument()
  await user.click(toggle)
  await user.tab()
  expect(toggle).not.toHaveFocus()
  expect(toggle).toBeChecked()
})
