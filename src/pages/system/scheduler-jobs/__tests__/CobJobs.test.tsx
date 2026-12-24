/**
 * Copyright since 2025 Mifos Initiative
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getMock, postMock, navigateMock, canMock } = vi.hoisted(() => ({
  canMock: vi.fn(),
  getMock: vi.fn(),
  postMock: vi.fn(),
  navigateMock: vi.fn(),
}))

vi.mock('@/lib/axios', () => ({ default: { get: getMock, post: postMock } }))
vi.mock('react-router-dom', async importOriginal => ({
  ...(await importOriginal<object>()),
  useNavigate: () => navigateMock,
}))
vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ can: canMock }),
}))

import CobJobs, { IDLE_READS, POLL_MS } from '../CobJobs'

const loan = (loanId: number) => ({
  loanId,
  lockOwner: 'LOAN_COB_CHUNK_PROCESSING',
  error: `boom ${loanId}`,
  stacktrace: '<b>at Step</b>',
})

let running = false
let locked = [loan(7), loan(8)]

const serve = () =>
  getMock.mockImplementation((url: string) => {
    if (url === 'v1/loans/is-catch-up-running')
      return Promise.resolve({ data: { catchUpRunning: running } })
    if (url === 'v1/loans/oldest-cob-closed')
      return Promise.resolve({ data: {} })
    if (url === 'v1/loans/locked')
      return Promise.resolve({ data: { content: locked } })
    return Promise.resolve({ data: { clientId: 3 } })
  })

const statusCalls = () =>
  getMock.mock.calls.filter(c => c[0] === 'v1/loans/is-catch-up-running').length

const button = (name: string) =>
  screen.getByRole('button', { name }) as HTMLButtonElement

const renderPage = async () => {
  const view = render(
    <MemoryRouter>
      <CobJobs />
    </MemoryRouter>
  )
  await act(async () => {})
  return view
}

describe('CobJobs', () => {
  beforeEach(() => {
    running = false
    locked = [loan(7), loan(8)]
    serve()
    postMock.mockResolvedValue({ status: 202 })
    canMock.mockReturnValue(true)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('offers Run Catch-Up only while no catch-up is running', async () => {
    running = true
    await renderPage()
    expect(button('jobs.cob.runCatchUp').disabled).toBe(true)
  })

  it('polls after starting, though the status is not yet true', async () => {
    vi.useFakeTimers()
    await renderPage()
    fireEvent.click(button('jobs.cob.runCatchUp'))
    await act(async () => {})
    expect(postMock).toHaveBeenCalledWith('v1/loans/catch-up', {})
    expect(button('jobs.cob.runCatchUp').disabled).toBe(true)

    // One false read between two business days does not end it
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    running = true
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    running = false
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * (IDLE_READS - 1)))
    expect(button('jobs.cob.runCatchUp').disabled).toBe(true)

    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    expect(button('jobs.cob.runCatchUp').disabled).toBe(false)
    const after = statusCalls()
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 3))
    expect(statusCalls()).toBe(after)
  })

  it('says so when every loan is already up to date', async () => {
    postMock.mockResolvedValue({ status: 200 })
    await renderPage()
    fireEvent.click(button('jobs.cob.runCatchUp'))
    expect(await screen.findByText('jobs.cob.upToDate')).toBeTruthy()
    expect(button('jobs.cob.runCatchUp').disabled).toBe(false)
  })

  it('stops polling when the page is left', async () => {
    vi.useFakeTimers()
    running = true
    const view = await renderPage()
    const first = statusCalls()

    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    expect(statusCalls()).toBe(first + 1)

    view.unmount()
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 3))
    expect(statusCalls()).toBe(first + 1)
  })

  it('does not poll when no catch-up is running', async () => {
    vi.useFakeTimers()
    await renderPage()
    const first = statusCalls()
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 3))
    expect(statusCalls()).toBe(first)
  })

  it('runs inline COB for the selected loans and reloads them', async () => {
    await renderPage()
    fireEvent.click(screen.getAllByRole('checkbox')[2])
    locked = [loan(7)]
    fireEvent.click(button('jobs.cob.runInline'))

    await waitFor(() =>
      expect(postMock).toHaveBeenCalledWith('v1/jobs/LOAN_COB/inline', {
        loanIds: [8],
      })
    )
    await waitFor(() => expect(screen.queryByText('boom 8')).toBeNull())
    expect(button('jobs.cob.runInline').disabled).toBe(true)
  })

  it('shows the server message when inline COB fails', async () => {
    postMock.mockRejectedValue({
      response: { data: { defaultUserMessage: 'Loan is closed' } },
    })
    await renderPage()
    fireEvent.click(screen.getAllByRole('checkbox')[0])
    fireEvent.click(button('jobs.cob.runInline'))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Loan is closed'
    )
  })

  it('filters the page and drops the selection', async () => {
    await renderPage()
    fireEvent.click(screen.getAllByRole('checkbox')[0])
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'boom 7' },
    })
    expect(screen.queryByText('boom 8')).toBeNull()
    expect(button('jobs.cob.runInline').disabled).toBe(true)
  })

  it('shows the stacktrace as text and opens the client of a loan', async () => {
    await renderPage()
    fireEvent.click(
      screen.getAllByRole('button', { name: 'jobs.cob.stacktraceTitle' })[0]
    )
    expect(screen.getByText('<b>at Step</b>')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })

    fireEvent.click(
      screen.getAllByRole('button', { name: 'jobs.cob.openLoan' })[0]
    )
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith('/clients/3/general')
    )
  })

  it('polls when starting is refused because one is already running', async () => {
    postMock.mockImplementation(() => {
      running = true
      return Promise.reject(new Error('400'))
    })
    await renderPage()
    fireEvent.click(button('jobs.cob.runCatchUp'))

    expect(await screen.findByText('jobs.cob.running')).toBeTruthy()
    expect(button('jobs.cob.runCatchUp').disabled).toBe(true)
  })

  it('keeps the running status when the dates fail to load', async () => {
    running = true
    const answer = getMock.getMockImplementation()!
    getMock.mockImplementation((url: string) =>
      url === 'v1/loans/oldest-cob-closed'
        ? Promise.reject(new Error('down'))
        : answer(url)
    )
    await renderPage()
    expect(screen.getByText('jobs.cob.running')).toBeTruthy()
  })

  it('says when no loans are locked', async () => {
    locked = []
    await renderPage()
    expect(screen.getByText('jobs.cob.empty')).toBeTruthy()
  })

  it('pages on the server and offers no rows while a page loads', async () => {
    locked = Array.from({ length: 10 }, (_, i) => loan(i + 1))
    await renderPage()
    getMock.mockImplementation(() => new Promise(() => {}))
    fireEvent.click(button('Next'))

    expect(getMock).toHaveBeenCalledWith('v1/loans/locked', {
      params: { page: 1, limit: 10 },
    })
    expect(screen.queryByText('boom 1')).toBeNull()
    expect(screen.getByText('jobs.cob.loading')).toBeTruthy()
  })

  it('offers a retry, not an empty list, when loading fails', async () => {
    getMock.mockRejectedValue(new Error('down'))
    await renderPage()
    expect(screen.queryByText('jobs.cob.empty')).toBeNull()

    serve()
    fireEvent.click(button('jobs.cob.retry'))
    expect(await screen.findByText('boom 7')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('hides inline COB without the permission', async () => {
    canMock.mockReturnValue(false)
    await renderPage()
    expect(
      screen.queryByRole('button', { name: 'jobs.cob.runInline' })
    ).toBeNull()
  })
})
