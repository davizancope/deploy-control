import { describe, expect, it } from 'vitest'
import { entryTitle, prLabel } from './format'

describe('prLabel', () => {
  it('usa o número quando existe', () => {
    expect(prLabel(42, 'https://bitbucket.org/ws/repo/pull-requests/42')).toBe('PR #42')
  })

  it('sem número, usa o último trecho da URL', () => {
    expect(prLabel(null, 'https://git.example.com/ws/repo/pull/feature-x?tab=diff#top')).toBe('PR feature-x')
  })

  it('sem número e sem caminho, devolve só PR', () => {
    expect(prLabel(null, '')).toBe('PR')
  })
})

describe('entryTitle', () => {
  it('distingue o que subiu antes, junto e depois do deploy', () => {
    expect(entryTitle('2026-12-01', '2026-12-10')).toBe('Já tinha subido em 1 dez 2026, antes desta versão')
    expect(entryTitle('2026-12-10', '2026-12-10')).toBe('Subiu com o deploy, em 10 dez 2026')
    expect(entryTitle('2026-12-14', '2026-12-10')).toBe('Entrou na versão em 14 dez 2026, depois do deploy')
  })
})
