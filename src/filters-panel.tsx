import { atom, Button, Checkbox, Collapsible, Grid, read, Row, Select, set, Stack } from 'orca'
import { activeNames, ALL, filterChoices, FIELDS, NO_FILTERS, NONE, resolveFilters, type Choices, type Filters } from './filters.ts'
import type { Board, Task } from './protocol.ts'

// Remembered per board, most recently changed first: milestone ids repeat across boards.
type Entry = { root: string; filters: Partial<Filters> }
const MAX_BOARDS = 20
const remembered = atom<unknown>('filters', null, { persist: 'plugin' })

// Keeps only well-formed entries; anything else in storage is ignored.
function entries(): Entry[] {
  const value = read(remembered)
  const result: Entry[] = []
  if (!Array.isArray(value)) return result
  for (const item of value) {
    if (!item || typeof item !== 'object' || typeof item.root !== 'string') continue
    const saved = item.filters
    if (!saved || typeof saved !== 'object') continue
    const filters: Record<string, string | boolean> = {}
    for (const field of FIELDS) if (typeof saved[field] === 'string') filters[field] = saved[field]
    if (typeof saved.ready === 'boolean') filters.ready = saved.ready
    result.push({ root: item.root, filters })
  }
  return result
}

const remember = (root: string, filters: Filters) =>
  set(remembered, [{ root, filters }, ...entries().filter(item => item.root !== root)].slice(0, MAX_BOARDS))

export function currentFilters(board: Board, tasks: Task[], nameProjects?: boolean): { filters: Filters; choices: Choices } {
  const choices = filterChoices(board, tasks, nameProjects)
  const saved = entries().find(item => item.root === board.root)?.filters
  return { choices, filters: resolveFilters({ ...NO_FILTERS, ...saved }, choices) }
}

export function FiltersPanel({ root, current: { filters, choices } }: { root: string; current: ReturnType<typeof currentFilters> }) {
  const names = activeNames(filters, choices)
  const change = (next: Filters) => remember(root, next)
  if (!choices.fields.length && !choices.ready) return null
  return <Collapsible title="Filters" description={names.join(', ') || 'None'}>
    <Stack gap="sm">
      <Grid minItemWidth="sm" gap="sm">
        {choices.fields.map(({ field, title, options, hasNone }) => <Select key={field} label={title} value={filters[field]}
          options={[{ value: ALL, label: 'All' }, ...options, ...(hasNone ? [{ value: NONE, label: 'None' }] : [])]}
          onChange={value => change({ ...filters, [field]: value })} />)}
      </Grid>
      <Row justify="between" wrap>
        <Checkbox label="Ready to start only" checked={filters.ready} onChange={ready => change({ ...filters, ready })} />
        {names.length ? <Button variant="ghost" size="sm" onPress={() => change(NO_FILTERS)}>Clear all</Button> : null}
      </Row>
    </Stack>
  </Collapsible>
}
