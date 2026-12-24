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

const { getMock, postMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
}))

vi.mock('@/lib/axios', () => ({ default: { get: getMock, post: postMock } }))
vi.mock('@/fineract-api', () => ({
  Configuration: class {},
  SchedulerApi: class {
    retrieveStatus = vi.fn().mockResolvedValue({ data: { active: true } })
  },
}))

import SchedulerJobs from '../SchedulerJobs'

const job = (jobId: number, displayName: string, currentlyRunning = false) => ({
  jobId,
  displayName,
  currentlyRunning,
  active: true,
})

const serveJobs = (...jobs: ReturnType<typeof job>[]) =>
  getMock.mockResolvedValue({ data: jobs })

// Row order: the header checkbox, then one per job
const checkboxes = () => screen.getAllByRole('checkbox')
const runButton = () =>
  screen.getByRole('button', { name: /run ?selected/i }) as HTMLButtonElement

const confirmButton = () =>
  screen.getByRole('button', { name: 'jobs.run.confirm' }) as HTMLButtonElement

const startRun = () => {
  fireEvent.click(runButton())
  fireEvent.click(confirmButton())
}

async function renderJobs() {
  render(
    <MemoryRouter>
      <SchedulerJobs />
    </MemoryRouter>
  )
  await waitFor(() => expect(checkboxes().length).toBeGreaterThan(1))
}

describe('SchedulerJobs selection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    postMock.mockResolvedValue({})
  })

  afterEach(() => {
    cleanup()
  })

  it('does not let a running job be selected', async () => {
    serveJobs(job(1, 'Idle'), job(2, 'Busy', true))
    await renderJobs()

    const running = checkboxes()[2] as HTMLButtonElement
    expect(running.disabled).toBe(true)
    fireEvent.click(running)
    expect(running.getAttribute('aria-checked')).toBe('false')
    expect(runButton().disabled).toBe(true)
  })

  it('leaves running jobs out of select all and shows it as checked', async () => {
    serveJobs(job(1, 'Idle'), job(2, 'Busy', true), job(3, 'Waiting'))
    await renderJobs()

    fireEvent.click(checkboxes()[0])
    expect(checkboxes()[0].getAttribute('aria-checked')).toBe('true')
    expect(checkboxes()[2].getAttribute('aria-checked')).toBe('false')

    startRun()
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2))
    expect(postMock.mock.calls.map(c => c[0])).toEqual([
      'v1/jobs/1',
      'v1/jobs/3',
    ])
  })

  it('keeps select all unchecked and disabled when every job is running', async () => {
    serveJobs(job(1, 'Busy', true))
    await renderJobs()

    const all = checkboxes()[0] as HTMLButtonElement
    expect(all.disabled).toBe(true)
    expect(all.getAttribute('aria-checked')).toBe('false')
  })

  it('drops a selected job that a refresh reports as running', async () => {
    serveJobs(job(1, 'Idle'))
    await renderJobs()
    fireEvent.click(checkboxes()[1])
    expect(runButton().disabled).toBe(false)

    serveJobs(job(1, 'Idle', true))
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }))

    await waitFor(() => expect(runButton().disabled).toBe(true))
    expect(checkboxes()[1].getAttribute('aria-checked')).toBe('false')
  })

  it('ignores an older refresh that finishes after a newer one', async () => {
    serveJobs(job(1, 'Idle'))
    await renderJobs()

    let finishOlder: (res: { data: unknown }) => void = () => {}
    getMock.mockReturnValueOnce(
      new Promise(resolve => {
        finishOlder = resolve
      })
    )
    const refresh = screen.getByRole('button', { name: /refresh/i })
    fireEvent.click(refresh)
    fireEvent.click(refresh)
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(3))
    fireEvent.click(checkboxes()[1])

    await act(async () => finishOlder({ data: [job(1, 'Idle', true)] }))

    expect(checkboxes()[1].getAttribute('aria-checked')).toBe('true')
    expect(runButton().disabled).toBe(false)
  })

  it('does not start a selected job that is running by the time its turn comes', async () => {
    serveJobs(job(1, 'First'), job(2, 'Second'))
    await renderJobs()
    fireEvent.click(checkboxes()[1])
    fireEvent.click(checkboxes()[2])

    getMock.mockImplementation((url: string) =>
      Promise.resolve({
        data:
          url === 'v1/jobs/2'
            ? job(2, 'Second', true)
            : url === 'v1/jobs/1'
              ? job(1, 'First')
              : [job(1, 'First'), job(2, 'Second', true)],
      })
    )
    startRun()

    await waitFor(() =>
      expect(screen.getByText(/Second.*alreadyRunning/)).toBeTruthy()
    )
    expect(postMock).toHaveBeenCalledTimes(1)
    expect(postMock).toHaveBeenCalledWith(
      'v1/jobs/1',
      {},
      { params: { command: 'executeJob' } }
    )
  })
})

describe('SchedulerJobs run confirmation and error log', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    postMock.mockResolvedValue({})
  })

  afterEach(() => {
    cleanup()
  })

  const selectBothAndOpenDialog = async () => {
    serveJobs(job(1, 'First'), job(2, 'Second'))
    getMock.mockImplementation((url: string) =>
      Promise.resolve({
        data:
          url === 'v1/jobs'
            ? [job(1, 'First'), job(2, 'Second')]
            : job(1, 'First'),
      })
    )
    await renderJobs()
    fireEvent.click(checkboxes()[0])
    fireEvent.click(runButton())
  }

  it('starts nothing when the confirmation is cancelled', async () => {
    await selectBothAndOpenDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(postMock).not.toHaveBeenCalled()
  })

  it('runs only the jobs left checked, with their named parameters', async () => {
    await selectBothAndOpenDialog()
    // Dialog checkboxes, in list order: First, Second
    fireEvent.click(checkboxes()[1])
    const add = screen.getAllByRole('button', {
      name: 'jobs.run.addParameterTo',
    })[0]
    fireEvent.click(add)
    fireEvent.click(add)
    fireEvent.change(screen.getAllByLabelText('jobs.run.parameterName')[0], {
      target: { value: 'officeId' },
    })
    fireEvent.change(screen.getAllByLabelText('jobs.run.parameterValue')[0], {
      target: { value: '1' },
    })

    fireEvent.click(confirmButton())

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1))
    expect(postMock).toHaveBeenCalledWith(
      'v1/jobs/1',
      { jobParameters: [{ parameterName: 'officeId', parameterValue: '1' }] },
      { params: { command: 'executeJob' } }
    )
  })

  it('blocks the run while a parameter value has no name', async () => {
    await selectBothAndOpenDialog()
    fireEvent.click(
      screen.getAllByRole('button', { name: 'jobs.run.addParameterTo' })[0]
    )
    fireEvent.change(screen.getByLabelText('jobs.run.parameterValue'), {
      target: { value: '1' },
    })
    expect(confirmButton().disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('jobs.run.parameterName'), {
      target: { value: ' officeId ' },
    })
    fireEvent.click(confirmButton())

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2))
    expect(postMock.mock.calls[0][1]).toEqual({
      jobParameters: [{ parameterName: 'officeId', parameterValue: '1' }],
    })
    expect(postMock.mock.calls[1][1]).toEqual({})
  })

  it('reports the started and the rejected job separately', async () => {
    postMock.mockImplementation((url: string) =>
      url === 'v1/jobs/2'
        ? Promise.reject(new Error('no'))
        : Promise.resolve({})
    )
    await selectBothAndOpenDialog()
    getMock.mockImplementation((url: string) =>
      Promise.resolve({
        data:
          url === 'v1/jobs'
            ? [job(1, 'First'), job(2, 'Second')]
            : url === 'v1/jobs/2'
              ? job(2, 'Second')
              : job(1, 'First'),
      })
    )

    fireEvent.click(confirmButton())

    expect((await screen.findByRole('status')).textContent).toContain('First')
    expect(screen.getByRole('alert').textContent).toContain('Second')
  })

  it('opens the full error log of a failed run', async () => {
    getMock.mockResolvedValue({
      data: [
        {
          ...job(1, 'Broken'),
          lastRunHistory: {
            status: 'failed',
            jobRunErrorMessage: 'boom',
            jobRunErrorLog: 'java.lang.IllegalStateException: boom at Line 1',
          },
        },
      ],
    })
    await renderJobs()

    fireEvent.click(
      screen.getByRole('button', { name: 'jobs.errorLog.openFor' })
    )

    expect(screen.getByRole('dialog').textContent).toContain(
      'java.lang.IllegalStateException: boom at Line 1'
    )
  })
})
