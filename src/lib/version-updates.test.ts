import { describe, expect, it } from 'vitest'
import { lastUpdateOn, versionUpdates } from './version-updates'

describe('versionUpdates', () => {
  it('fica vazio quando tudo subiu com o deploy', () => {
    const r = versionUpdates({
      deployed_on: '2026-12-10',
      pull_requests: [{ n: 1, added_on: '2026-12-10' }],
      commits: [],
      tasks: ['WW-1'],
      task_added_on: { 'WW-1': '2026-12-10' },
    })
    expect(r).toEqual([])
  })

  it('agrupa por dia o que entrou depois, inclusive novo PR de task que já estava na versão', () => {
    const r = versionUpdates({
      deployed_on: '2026-12-10',
      pull_requests: [
        { n: 1, added_on: '2026-12-10' },
        { n: 3, added_on: '2026-12-14' },
        { n: 2, added_on: '2026-12-12' },
      ],
      commits: [{ sha: 'abc1234', added_on: '2026-12-12' }],
      tasks: ['WW-1', 'WW-2'],
      task_added_on: { 'WW-1': '2026-12-10', 'WW-2': '2026-12-12' },
    })
    expect(r).toEqual([
      { on: '2026-12-12', pullRequests: [{ n: 2, added_on: '2026-12-12' }], commits: [{ sha: 'abc1234', added_on: '2026-12-12' }], newTasks: ['WW-2'] },
      { on: '2026-12-14', pullRequests: [{ n: 3, added_on: '2026-12-14' }], commits: [], newTasks: [] },
    ])
  })
})

describe('lastUpdateOn', () => {
  it('pega a data mais recente depois do deploy e ignora a do deploy e as herdadas', () => {
    expect(lastUpdateOn('2026-11-18', ['2026-11-18', '2026-11-24', '2026-11-20', '2026-10-01', undefined])).toBe('2026-11-24')
    expect(lastUpdateOn('2026-11-18', ['2026-11-18', '2026-10-01'])).toBeNull()
  })
})
