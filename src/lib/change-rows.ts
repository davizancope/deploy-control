import { mergeLinks, pairColumns } from '@/lib/parse/changes'
import { extractTokens } from '@/lib/parse/tokens'
import type { AddedOn, LinkedCommit, LinkedPr, PrMetadata } from '@/lib/types'

/** Uma linha do formulário: o PR ou commit, as tasks dele e a descrição (obrigatória quando não há task); metadados só valem para PR; added_on vazio = data automática. */
export type ChangeRow = { ref: string; tasks: string; description: string; has_metadata?: boolean; metadata_path?: string; added_on?: string }

export type ParsedRows = {
  pullRequests: Array<LinkedPr & PrMetadata & AddedOn>
  commits: Array<LinkedCommit & AddedOn>
  tasks: string[]
  /** Data informada nas linhas só de task (sem PR nem commit). */
  taskAddedOn: Record<string, string>
  errors: string[]
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export const emptyRow = (): ChangeRow => ({ ref: '', tasks: '', description: '' })

/**
 * Valida e converte as linhas do formulário em PRs/commits ligados a tasks.
 * @param rows Linhas digitadas.
 * @param repoUrl Repositório do projeto, para aceitar o PR só pelo número.
 * @param jiraPrefix Prefixo do Jira do projeto, para aceitar a task só pelo número.
 * @returns PRs, commits, todas as tasks do deploy, datas das linhas só de task e erros por linha.
 */
export function parseChangeRows(rows: ChangeRow[], repoUrl: string | null, jiraPrefix: string | null = null): ParsedRows {
  const pullRequests: Array<LinkedPr & PrMetadata & AddedOn> = []
  const commits: Array<LinkedCommit & AddedOn> = []
  const tasks: string[] = []
  const taskAddedOn: Record<string, string> = {}
  const errors: string[] = []

  rows.forEach((row, i) => {
    const ref = row.ref.trim()
    const taskText = row.tasks.trim()
    const description = row.description.trim().slice(0, 300) || null
    const wantsMetadata = Boolean(row.has_metadata)
    const metadataPath = (row.metadata_path ?? '').trim().slice(0, 500) || null
    if (!ref && !taskText && !description) return
    const n = i + 1

    let addedOn = (row.added_on ?? '').trim() || null
    if (addedOn && !ISO_DATE.test(addedOn)) {
      errors.push(`Linha ${n}: data de entrada inválida.`)
      addedOn = null
    }

    const t = extractTokens(taskText.replace(/[,;\s]+/g, '\n'), { jiraPrefix })
    const badTasks = [...t.notes.filter((x) => !/^sem task/i.test(x)), ...t.pullRequests.map((p) => p.url), ...t.commits.map((c) => c.sha)]
    if (badTasks.length) {
      const hint = jiraPrefix ? `o número (${jiraPrefix}-123 vira 123), a chave` : 'a chave (ABC-123)'
      errors.push(`Linha ${n}: task "${badTasks[0]}" não reconhecida. Use ${hint} ou o link do Jira.`)
    }
    const keys = t.tasks
    tasks.push(...keys)

    if (!ref) {
      if (!keys.length) errors.push(`Linha ${n}: informe o PR, o commit ou a task.`)
      if (wantsMetadata) errors.push(`Linha ${n}: metadados são do PR. Informe o PR ou desmarque a opção.`)
      if (addedOn) for (const k of keys) taskAddedOn[k] = taskAddedOn[k] && taskAddedOn[k] < addedOn ? taskAddedOn[k] : addedOn
      return
    }

    const r = extractTokens(ref, { repoUrl })
    if (r.notes.length || r.tasks.length || r.pullRequests.length + r.commits.length === 0 || r.pullRequests.length > 1) {
      errors.push(
        repoUrl
          ? `Linha ${n}: não reconheci "${ref}". Use o link do PR, o número dele ou o hash do commit.`
          : `Linha ${n}: não reconheci "${ref}". Use o link completo do PR ou o hash do commit (para aceitar só o número, cadastre o repositório no projeto).`,
      )
      return
    }
    if (!keys.length && !description) {
      errors.push(`Linha ${n}: escolha a task ou descreva a mudança sem task.`)
      return
    }

    if (wantsMetadata && r.pullRequests.length === 0) {
      errors.push(`Linha ${n}: só PR leva metadados. Desmarque a opção nesta linha.`)
      return
    }
    if (wantsMetadata && !metadataPath) {
      errors.push(`Linha ${n}: informe o caminho do import dos metadados.`)
      return
    }

    const link = { tasks: keys, no_task: keys.length === 0, description, added_on: addedOn }
    const metadata: PrMetadata = { has_metadata_import: wantsMetadata, metadata_import_path: wantsMetadata ? metadataPath : null }
    pullRequests.push(...r.pullRequests.map((p) => ({ ...p, ...link, ...metadata, tasks: [...keys] })))
    commits.push(...r.commits.map((c) => ({ ...c, ...link, tasks: [...keys] })))
  })

  // O mesmo PR em duas linhas vira um só; a marcação de metadados de qualquer uma das linhas vale.
  const marked = new Map<string, PrMetadata>()
  for (const p of pullRequests) if (p.has_metadata_import && !marked.has(p.url)) marked.set(p.url, { has_metadata_import: true, metadata_import_path: p.metadata_import_path })

  // Repetido em duas linhas, o item fica com a data mais antiga informada.
  const prDates = earliestDates(pullRequests, (p) => p.url)
  const commitDates = earliestDates(commits, (c) => c.sha)

  return {
    pullRequests: mergeLinks(pullRequests, (p) => p.url).map((p) => ({
      ...p,
      ...(marked.get(p.url) ?? { has_metadata_import: false, metadata_import_path: null }),
      added_on: prDates.get(p.url) ?? null,
    })),
    commits: mergeLinks(commits, (c) => c.sha).map((c) => ({ ...c, added_on: commitDates.get(c.sha) ?? null })),
    tasks: [...new Set(tasks)],
    taskAddedOn,
    errors,
  }
}

/**
 * Data mais antiga informada para cada item.
 * @param items Itens com data opcional.
 * @param key Identidade do item.
 * @returns Mapa identidade → data; itens sem data ficam de fora.
 */
function earliestDates<T extends AddedOn>(items: T[], key: (t: T) => string): Map<string, string> {
  const out = new Map<string, string>()
  for (const item of items) {
    const prev = out.get(key(item))
    if (item.added_on && (!prev || item.added_on < prev)) out.set(key(item), item.added_on)
  }
  return out
}

/**
 * Monta linhas do formulário a partir das duas colunas coladas da planilha (tasks e PRs alinhados por linha).
 * @param taskText Coluna de tasks.
 * @param refText Coluna de PRs/commits.
 * @returns Linhas prontas; PRs que não deu para parear vêm com task e descrição em branco.
 */
export function rowsFromColumns(taskText: string, refText: string): ChangeRow[] {
  const pair = pairColumns(taskText, refText)
  const covered = new Set<string>()
  const rows: ChangeRow[] = []
  for (const p of pair.pullRequests) {
    p.tasks.forEach((t) => covered.add(t))
    rows.push({ ref: p.url, tasks: p.tasks.join(' '), description: p.description ?? '' })
  }
  for (const c of pair.commits) {
    c.tasks.forEach((t) => covered.add(t))
    rows.push({ ref: c.cherry_pick ? `cherry pick ${c.sha}` : c.sha, tasks: c.tasks.join(' '), description: c.description ?? '' })
  }
  for (const t of pair.tasks) if (!covered.has(t)) rows.push({ ref: '', tasks: t, description: '' })
  return rows
}
