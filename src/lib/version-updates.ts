/** Item do deploy com a data em que entrou nele. */
type Dated = { added_on: string }

/** O que entrou na versão num dia posterior ao deploy. */
export type VersionUpdate<P, C> = { on: string; pullRequests: P[]; commits: C[]; newTasks: string[] }

/**
 * Agrupa por dia o que entrou na mesma versão depois do deploy.
 * @param d Deploy com a data de entrada de cada PR, commit e task.
 * @returns Um grupo por dia posterior ao deploy, do mais antigo ao mais novo; vazio quando tudo subiu junto.
 */
export function versionUpdates<P extends Dated, C extends Dated>(d: {
  deployed_on: string
  pull_requests: P[]
  commits: C[]
  tasks: string[]
  task_added_on: Record<string, string>
}): VersionUpdate<P, C>[] {
  const days = new Map<string, VersionUpdate<P, C>>()
  const day = (on: string) => days.get(on) ?? days.set(on, { on, pullRequests: [], commits: [], newTasks: [] }).get(on)!
  for (const p of d.pull_requests) if (p.added_on > d.deployed_on) day(p.added_on).pullRequests.push(p)
  for (const c of d.commits) if (c.added_on > d.deployed_on) day(c.added_on).commits.push(c)
  for (const t of d.tasks) {
    const on = d.task_added_on[t]
    if (on && on > d.deployed_on) day(on).newTasks.push(t)
  }
  return [...days.values()].sort((a, b) => a.on.localeCompare(b.on))
}

/**
 * Último dia em que algo entrou na versão depois do deploy.
 * @param deployedOn Data do deploy.
 * @param dates Datas de entrada de PRs, commits e tasks.
 * @returns A data mais recente posterior ao deploy, ou null quando tudo subiu junto ou antes.
 */
export function lastUpdateOn(deployedOn: string, dates: Iterable<string | undefined>): string | null {
  let last: string | null = null
  for (const on of dates) if (on && on > deployedOn && (!last || on > last)) last = on
  return last
}
