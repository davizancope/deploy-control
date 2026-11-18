import type { Metadata } from 'next'
import Link from 'next/link'
import { AutoSubmitSelect } from '@/components/auto-submit-select'
import { BranchMap } from '@/components/charts/branch-map'
import { Icon } from '@/components/icons'
import { EnvMark, TypeBadge, TypeMark } from '@/components/ui'
import { branchRelations, buildBranchGraph, layoutBranchTimeline, type BranchDeploy, type BranchGraph, type BranchMerge, type BranchNode } from '@/lib/branch-graph'
import { fetchAllPages, listProjects } from '@/lib/data'
import { addDays, formatDate, plural } from '@/lib/format'
import { todayIso } from '@/lib/parse/dates'
import { requireContext } from '@/lib/session'
import { branchesHref } from '@/lib/branch-url'
import { deleteBranchMerge } from './actions'
import { ClearOnEscape } from './clear-on-escape'
import { MergeForm } from './merge-form'

export const metadata: Metadata = { title: 'Branches' }

const PERIODS = [
  { value: '30', label: '30 dias' },
  { value: '90', label: '90 dias' },
  { value: '180', label: '6 meses' },
  { value: 'all', label: 'Tudo' },
]

export default async function BranchesPage({ searchParams }: PageProps<'/branches'>) {
  const ctx = await requireContext()
  const sp = await searchParams
  const projects = await listProjects(ctx)
  if (projects.length === 0) {
    return (
      <>
        <h1 className="mb-6 text-[28px] font-semibold tracking-tight">Branches</h1>
        <p className="rounded-2xl border border-dashed border-line-strong px-6 py-10 text-center text-ink-2">
          Cadastre um projeto para ver como as branches se ligam. <Link href="/projetos" className="link">Ir para projetos</Link>
        </p>
      </>
    )
  }
  const project = projects.find((p) => p.id === sp.projeto) ?? projects[0]
  const period = PERIODS.some((p) => p.value === sp.periodo) ? String(sp.periodo) : '90'
  const pending = sp.pendentes === '1'
  const selected = typeof sp.branch === 'string' ? sp.branch : ''
  const from = period === 'all' ? null : addDays(todayIso(), -Number(period) + 1)

  const rows = await fetchAllPages((a, b) => {
    let q = ctx.supabase
      .from('deployments')
      .select('id, code_version, branch, source_branch, merged_branches, environment, type, deployed_on')
      .eq('org_id', ctx.org.id)
      .eq('project_id', project.id)
    if (from) q = q.gte('deployed_on', from)
    return q.order('deployed_on').order('id').range(a, b)
  })
  const mergeRows = await fetchAllPages((a, b) =>
    ctx.supabase
      .from('branch_merges')
      .select('id, branch, target_branch, merged_on')
      .eq('org_id', ctx.org.id)
      .eq('project_id', project.id)
      .order('id')
      .range(a, b),
  )
  const graph = buildBranchGraph(rows as unknown as BranchDeploy[], mergeRows as unknown as BranchMerge[])
  const timeline = layoutBranchTimeline(graph, { today: todayIso() })
  const node = selected ? graph.nodes.get(selected) : undefined

  const clearHref = branchesHref({ projectId: project.id, period, pending })
  const hrefFor = (branch: string) => branchesHref({ projectId: project.id, period, pending, branch, selected })

  return (
    <>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight">Branches</h1>
          <p className="max-w-[60ch] text-ink-2">
            De onde cada branch nasceu e quando voltou para a {timeline.trunk} em {project.name}. Clique numa branch para ver o ciclo de vida.
          </p>
        </div>
        <form className="flex flex-wrap items-center gap-2">
          <label htmlFor="projeto" className="sr-only">Projeto</label>
          <AutoSubmitSelect id="projeto" name="projeto" defaultValue={project.id} className="field w-auto py-1.5">
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </AutoSubmitSelect>
          <fieldset className="flex rounded-full border border-line-strong bg-sunken p-0.5">
            <legend className="sr-only">Período</legend>
            {PERIODS.map((p) => (
              <label key={p.value}>
                <input type="radio" name="periodo" value={p.value} defaultChecked={p.value === period} className="peer sr-only" />
                <span className="block cursor-pointer rounded-full px-3.5 py-1 text-sm text-ink-2 peer-checked:lift peer-checked:text-ink peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--focus)]">{p.label}</span>
              </label>
            ))}
          </fieldset>
          <label>
            <input type="checkbox" name="pendentes" value="1" defaultChecked={pending} className="peer sr-only" />
            <span className="block cursor-pointer rounded-full border border-line-strong bg-sunken px-3.5 py-1.5 text-sm text-ink-2 peer-checked:lift peer-checked:text-ink peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--focus)]">Só o que falta subir</span>
          </label>
          <button type="submit" className="btn-quiet py-1.5 text-sm">Aplicar</button>
        </form>
      </header>

      {node && <ClearOnEscape href={clearHref} />}
      {graph.nodes.size === 0 ? (
        <p className="rounded-2xl border border-dashed border-line-strong px-6 py-10 text-center text-ink-2">
          Nenhum deploy com branch neste período. Preencha a branch no registro do deploy para ela aparecer aqui.
        </p>
      ) : (
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
          <section className="glass min-w-0 rounded-2xl" aria-label="Mapa de branches">
            <Legend trunk={timeline.trunk} />
            {timeline.lanes.length > 0 ? (
              <BranchMap timeline={timeline} selected={selected} dimProduction={pending} hrefFor={hrefFor} />
            ) : (
              <p className="px-5 py-8 text-ink-2">Nenhuma branch ligada a outra neste período. As que subiram sem origem estão na lista ao lado.</p>
            )}
          </section>
          <div className="space-y-6">
            {node && <BranchDetail graph={graph} trunk={timeline.trunk} node={node} hrefFor={hrefFor} clearHref={clearHref} projectId={project.id} canWrite={ctx.canWrite} today={todayIso()} />}
            <Orphans items={graph.orphans} hrefFor={hrefFor} selected={selected} />
          </div>
        </div>
      )}
    </>
  )
}

function Legend({ trunk }: { trunk: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-b border-line px-5 py-3 text-sm text-ink-2">
      <span className="inline-flex items-center gap-2">
        <svg width="28" height="8" aria-hidden="true"><path d="M1 4h26" stroke="var(--staging)" strokeWidth="3" strokeLinecap="round" /></svg>
        Só em staging
      </span>
      <span className="inline-flex items-center gap-2">
        <svg width="28" height="8" aria-hidden="true"><path d="M1 4h26" stroke="var(--production)" strokeWidth="3" strokeLinecap="round" /></svg>
        Em produção
      </span>
      <span className="inline-flex items-center gap-2">
        <svg width="28" height="10" aria-hidden="true"><path d="M1 5h22" stroke="var(--production)" strokeWidth="2" strokeLinecap="round" /><path d="M22 1l5 4-5 4z" fill="var(--production)" /></svg>
        Merge na {trunk}
      </span>
      <span className="inline-flex items-center gap-2">
        <svg width="28" height="10" aria-hidden="true"><path d="M1 5h22" stroke="var(--ink-2)" strokeWidth="2" strokeLinecap="round" strokeDasharray="5 4" /><path d="M22 1l5 4-5 4z" fill="var(--ink-2)" /></svg>
        Incluída em outra branch
      </span>
      <span className="inline-flex items-center gap-2">
        <svg width="40" height="20" aria-hidden="true"><circle cx="4" cy="17" r="2.5" fill="var(--muted)" /><path d="M4 17C4 10 30 18 30 14" fill="none" stroke="var(--ink-2)" strokeWidth="2" strokeLinecap="round" /><path d="M26.5 14.5L30 10l3.5 4.5z" fill="var(--ink-2)" /><path d="M30 0l5 5-5 5-5-5z" fill="var(--pop)" stroke="var(--ink)" strokeWidth="2" strokeLinejoin="round" /></svg>
        Atualizada com outra branch (losango na data, passe o mouse)
      </span>
      <span className="inline-flex items-center gap-2">
        <svg width="14" height="14" aria-hidden="true"><path d="M7 2v10" stroke="var(--ink-2)" strokeWidth="2" strokeLinecap="round" /></svg>
        Sem merge próprio, coberta por uma filha
      </span>
      <span className="inline-flex items-center gap-2">
        <svg width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="5" fill="var(--pop)" stroke="var(--staging)" strokeWidth="2" /></svg>
        Aberta
      </span>
      <span className="inline-flex items-center gap-2">
        <svg width="18" height="18" aria-hidden="true"><circle cx="9" cy="9" r="7.5" fill="var(--pop)" stroke="var(--warn)" strokeWidth="2" /><text x="9" y="13" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--warn)">?</text></svg>
        Em produção sem merge registrado
      </span>
    </div>
  )
}

function BranchDetail({
  graph,
  trunk,
  node,
  hrefFor,
  clearHref,
  projectId,
  canWrite,
  today,
}: {
  graph: BranchGraph
  trunk: string
  node: BranchNode
  hrefFor: (b: string) => string
  clearHref: string
  projectId: string
  canWrite: boolean
  today: string
}) {
  const { bornOf, updates, spawned, sent } = branchRelations(graph, node.name)
  const deploys = [...node.deploys].reverse()
  return (
    <section className="glass rounded-2xl p-5" aria-label={`Ciclo de vida de ${node.name}`}>
      <div className="mb-1 flex items-start gap-2">
        <h2 className="code min-w-0 flex-1 font-semibold break-all">{node.name}</h2>
        <Link href={clearHref} aria-label="Limpar seleção" title="Limpar seleção (Esc)" className="-mr-1.5 -mt-1 rounded-full p-1.5 text-ink-2 hover:bg-sunken hover:text-ink">
          <Icon name="close" size={16} />
        </Link>
      </div>
      <p className="mb-4 text-sm text-ink-2">
        {node.firstProductionOn
          ? `Em produção desde ${formatDate(node.firstProductionOn)}.`
          : node.deploys.length
            ? 'Ainda não foi para produção.'
            : 'Só foi citada como origem ou merge; sem deploy no período.'}
      </p>
      <EdgeList title="Nasceu de" edges={bornOf} side="from" hrefFor={hrefFor} />
      <EdgeList title="Atualizada com" edges={updates} side="from" hrefFor={hrefFor} />
      <EdgeList title="Deu origem a" edges={spawned} side="to" hrefFor={hrefFor} />
      <EdgeList title="Incluída em" edges={sent} side="to" hrefFor={hrefFor} />
      {(node.merges.length > 0 || (canWrite && node.deploys.length > 0)) && (
        <div className="mb-4">
          <h3 className="mb-1.5 text-sm font-semibold">Na {trunk}</h3>
          {node.merges.length === 0 && <p className="mb-2 text-sm text-ink-2">Ainda não foi mesclada. Registre quando o merge acontecer.</p>}
          <ul className="mb-2 space-y-1.5">
            {node.merges.map((m) => (
              <li key={m.id} className="flex items-center gap-2 text-sm">
                <span className="text-production"><Icon name="merge" size={16} /></span>
                <span className="min-w-0 flex-1">
                  Mesclada em <span className="code">{m.target_branch}</span>, {formatDate(m.merged_on)}
                </span>
                {canWrite && (
                  <form action={deleteBranchMerge}>
                    <input type="hidden" name="id" value={m.id} />
                    <button type="submit" className="link text-sm">Desfazer</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
          {canWrite && node.deploys.length > 0 && <MergeForm key={node.name} projectId={projectId} branch={node.name} trunk={trunk} today={today} />}
        </div>
      )}
      {deploys.length > 0 && (
        <div>
          <h3 className="mb-1.5 text-sm font-semibold">{plural(deploys.length, 'deploy', 'deploys')}</h3>
          <ol className="divide-y divide-line">
            {deploys.map((d) => (
              <li key={d.id}>
                <Link href={`/deploys/${d.id}`} className="flex items-center gap-2.5 py-2 hover:bg-sunken">
                  <span className={d.environment === 'production' ? 'text-production' : 'text-staging'}><EnvMark env={d.environment} size={16} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="code block truncate text-sm">{d.code_version}</span>
                    <span className="block text-xs text-muted">{formatDate(d.deployed_on)}</span>
                  </span>
                  <TypeBadge type={d.type} />
                </Link>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  )
}

/**
 * Lista de ligações de uma branch: a outra ponta, o dia e o deploy que registrou a ligação.
 * @param props.title Título do grupo; o grupo some quando não há ligações.
 * @param props.edges Ligações do grupo, da mais antiga à mais recente.
 * @param props.side Ponta da ligação que é mostrada: `from` (quem deu) ou `to` (quem recebeu).
 * @param props.hrefFor Link de cada branch.
 * @returns Seção do painel, ou nada quando a lista está vazia.
 */
function EdgeList({ title, edges, side, hrefFor }: { title: string; edges: BranchGraph['edges']; side: 'from' | 'to'; hrefFor: (b: string) => string }) {
  if (edges.length === 0) return null
  return (
    <div className="mb-4">
      <h3 className="mb-1.5 text-sm font-semibold">{title}{edges.length > 1 && <span className="ml-1.5 font-normal text-muted">{edges.length}</span>}</h3>
      <ul className="space-y-2">
        {edges.map((e) => (
          <li key={`${e.kind}|${e.from}|${e.to}`}>
            <Link href={hrefFor(e[side])} className="code inline-block max-w-full rounded-xl border border-line bg-lift px-2 py-0.5 text-sm break-all hover:border-ink">{e[side]}</Link>
            <span className="mt-0.5 block text-xs text-muted">
              {formatDate(e.on)}, {e.kind === 'merge' ? 'incluída no deploy' : 'origem informada no deploy'}{' '}
              <Link href={`/deploys/${e.deployId}`} className="code hover:underline">{e.codeVersion}</Link>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Orphans({ items, hrefFor, selected }: { items: BranchNode[]; hrefFor: (b: string) => string; selected: string }) {
  return (
    <section className="glass rounded-2xl" aria-labelledby="sem-origem">
      <h2 id="sem-origem" className="border-b border-line px-5 py-3 font-semibold">Sem origem informada</h2>
      {items.length === 0 ? (
        <p className="px-5 py-5 text-sm text-ink-2">Todas as branches que subiram têm ligação com outra.</p>
      ) : (
        <>
          <p className="px-5 pt-3 text-sm text-ink-2">Subiram sem “Criada a partir da” nem merge. Preencha no deploy para entrarem no mapa.</p>
          <ol className="divide-y divide-line">
            {items.slice(0, 30).map((n) => (
              <li key={n.name}>
                <Link href={hrefFor(n.name)} aria-current={n.name === selected ? 'true' : undefined} className="flex items-center gap-2.5 px-5 py-2.5 hover:bg-sunken aria-[current=true]:bg-sunken">
                  {n.type && <TypeMark type={n.type} size={16} />}
                  <span className="min-w-0 flex-1">
                    <span className="code block truncate text-sm">{n.name}</span>
                    <span className="block text-xs text-muted">
                      {plural(n.deploys.length, 'deploy', 'deploys')}, último em {formatDate(n.lastDeployedOn!, false)}
                      {n.merges.length > 0 && `, na ${n.merges[0].target_branch} desde ${formatDate(n.merges[0].merged_on, false)}`}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ol>
          {items.length > 30 && <p className="border-t border-line px-5 py-2 text-sm text-muted">E mais {items.length - 30}.</p>}
        </>
      )}
    </section>
  )
}
