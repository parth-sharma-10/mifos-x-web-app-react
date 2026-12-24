/**
 * Copyright since 2025 Mifos Initiative
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getMock, putMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  putMock: vi.fn(),
}))

vi.mock('@/lib/axios', () => ({ default: { get: getMock, put: putMock } }))

// The Radix select needs a real browser; a native one is enough here
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string
    onValueChange: (v: string) => void
    children: React.ReactNode
  }) => (
    <select value={value} onChange={e => onValueChange(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: (props: React.ComponentProps<'button'>) => (
    <button type="button" {...props} />
  ),
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => children,
  SelectItem: ({
    value,
    children,
  }: {
    value: string
    children: React.ReactNode
  }) => <option value={value}>{children}</option>,
}))

import WorkflowJobs from '../WorkflowJobs'

const serve = () =>
  getMock.mockImplementation((url: string) => {
    if (url === 'v1/jobs/names')
      return Promise.resolve({ data: { businessJobs: ['LOAN_CLOSE'] } })
    if (url.endsWith('available-steps'))
      return Promise.resolve({
        data: {
          availableBusinessSteps: ['A', 'B', 'C'].map(n => ({
            stepName: n,
            stepDescription: `Step ${n}`,
          })),
        },
      })
    return Promise.resolve({
      data: {
        businessSteps: [
          { stepName: 'B', order: 2 },
          { stepName: 'A', order: 1 },
        ],
      },
    })
  })

// The breadcrumbs are list items too, so look only inside the step list
const rows = () =>
  Array.from(document.querySelectorAll('ol.divide-y > li')).map(li =>
    li.textContent?.slice(1)
  )
const button = (name: string) =>
  screen.getByRole('button', { name }) as HTMLButtonElement

async function openJob() {
  serve()
  render(
    <MemoryRouter>
      <WorkflowJobs />
    </MemoryRouter>
  )
  await screen.findByText('LOAN CLOSE')
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'LOAN_CLOSE' },
  })
  await screen.findByRole('button', { name: 'jobs.workflow.apply' })
}

describe('WorkflowJobs', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    putMock.mockResolvedValue({})
  })

  afterEach(() => {
    cleanup()
  })

  it('lists the steps by order and offers only unlinked ones', async () => {
    await openJob()

    expect(rows()).toEqual(['Step A', 'Step B'])
    const offered = Array.from(
      (screen.getAllByRole('combobox')[1] as HTMLSelectElement).options
    ).map(o => o.value)
    expect(offered).toEqual(['', 'C'])
    expect(button('jobs.workflow.apply').disabled).toBe(true)
  })

  it('sends the new order numbered from 1', async () => {
    await openJob()
    fireEvent.change(screen.getAllByRole('combobox')[1], {
      target: { value: 'C' },
    })
    fireEvent.click(button('jobs.workflow.addStep'))
    // The third row is the added step
    fireEvent.click(
      screen.getAllByRole('button', { name: 'jobs.workflow.moveUp' })[2]
    )
    fireEvent.click(button('jobs.workflow.apply'))

    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1))
    expect(putMock).toHaveBeenCalledWith('v1/jobs/LOAN_CLOSE/steps', {
      businessSteps: [
        { stepName: 'A', order: 1 },
        { stepName: 'C', order: 2 },
        { stepName: 'B', order: 3 },
      ],
    })
  })

  it('removes only after confirmation, and cancel restores', async () => {
    await openJob()
    fireEvent.click(
      screen.getAllByRole('button', { name: 'jobs.workflow.remove' })[0]
    )
    expect(rows()).toHaveLength(2)

    fireEvent.click(button('jobs.workflow.confirmRemove'))
    expect(rows()).toEqual(['Step B'])
    await waitFor(() =>
      expect(document.activeElement).toBe(button('jobs.workflow.step'))
    )

    fireEvent.click(button('Cancel'))
    expect(rows()).toEqual(['Step A', 'Step B'])
    expect(putMock).not.toHaveBeenCalled()
  })

  it('keeps the edit and shows the server message when saving fails', async () => {
    putMock.mockRejectedValue({
      response: { data: { defaultUserMessage: 'Not allowed' } },
    })
    await openJob()
    fireEvent.click(
      screen.getAllByRole('button', { name: 'jobs.workflow.moveDown' })[0]
    )
    fireEvent.click(button('jobs.workflow.apply'))

    expect((await screen.findByRole('alert')).textContent).toBe('Not allowed')
    expect(rows()).toEqual(['Step B', 'Step A'])
  })

  it('cancel also clears a picked but not yet added step', async () => {
    await openJob()
    fireEvent.click(
      screen.getAllByRole('button', { name: 'jobs.workflow.remove' })[0]
    )
    fireEvent.click(button('jobs.workflow.confirmRemove'))
    fireEvent.change(screen.getAllByRole('combobox')[1], {
      target: { value: 'A' },
    })
    fireEvent.click(button('Cancel'))

    expect(button('jobs.workflow.addStep').disabled).toBe(true)
  })

  it('takes the applied order as the new baseline', async () => {
    await openJob()
    fireEvent.click(
      screen.getAllByRole('button', { name: 'jobs.workflow.moveDown' })[0]
    )
    fireEvent.click(button('jobs.workflow.apply'))

    await screen.findByText('jobs.workflow.saved')
    expect(rows()).toEqual(['Step B', 'Step A'])
    expect(button('jobs.workflow.apply').disabled).toBe(true)
  })

  it('shows the server message when the job names fail to load', async () => {
    getMock.mockRejectedValue({
      response: { data: { defaultUserMessage: 'No access' } },
    })
    render(
      <MemoryRouter>
        <WorkflowJobs />
      </MemoryRouter>
    )

    expect((await screen.findByRole('alert')).textContent).toBe('No access')
  })
})
