import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Heading,
  plugin,
  Progress,
  read,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'

interface TokenSummary {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  reasoning?: number
}

interface BreakdownRow {
  provider: string
  model: string
  label: string
  costCny: number
  costUsd: number
  calls: number
  priced: boolean
  estimated?: boolean
}

interface TodayReport {
  day: string
  costCny: number
  costUsd: number
  hitPct: number
  turns: number
  tokens: TokenSummary
  breakdown: BreakdownRow[]
}

interface CostSnapshot {
  now: number
  today: TodayReport
}

const snapshotAtom = atom<CostSnapshot | null>(null)
const refreshingAtom = atom<boolean>(false)
const errorAtom = atom<string | null>(null)

function money(value: number): string {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '¥0.00'
  if (n < 0.001) return '¥<0.001'
  if (n < 0.01) return `¥${n.toFixed(3)}`
  if (n < 100) return `¥${n.toFixed(2)}`
  return `¥${Math.round(n)}`
}

function tok(value: number): string {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

async function requestSnapshot(): Promise<void> {
  if (read(refreshingAtom)) return
  set(refreshingAtom, true)
  set(errorAtom, null)
  try {
    const res = (await plugin.request('cost.snapshot')) as CostSnapshot
    set(snapshotAtom, res)
  } catch (err) {
    set(errorAtom, err instanceof Error ? err.message : String(err))
  } finally {
    set(refreshingAtom, false)
  }
}

export function mount(ctx: PanelContext): () => void {
  void requestSnapshot()
  const timer = setInterval(() => {
    void requestSnapshot()
  }, 5000)

  const handle = ctx.render(() => {
    const snap = read(snapshotAtom)
    const loading = read(refreshingAtom)
    const error = read(errorAtom)
    const today = snap?.today
    const breakdown = today?.breakdown ?? []
    const total = today?.costCny ?? 0

    return (
      <Stack gap="md" padding="md">
        <Row align="center" justify="between">
          <Stack gap="xs">
            <Heading level={3}>消费 HUD</Heading>
            <Text size="xs" color="muted">
              {today?.day ? `${today.day} · 本机汇总` : 'Orca Cost Hub'}
            </Text>
          </Stack>
          <Button
            size="sm"
            variant="secondary"
            disabled={loading}
            onClick={() => void requestSnapshot()}
          >
            {loading ? '刷新中…' : '刷新'}
          </Button>
        </Row>

        {error ? (
          <Callout tone="warning" title="数据加载失败">
            {error}
          </Callout>
        ) : null}

        {!snap && loading ? (
          <Row align="center" gap="sm">
            <Spinner />
            <Text size="sm" color="muted">
              正在读取消费数据…
            </Text>
          </Row>
        ) : null}

        {today ? (
          <>
            <Card padding="md">
              <Stack gap="sm">
                <Row align="baseline" justify="between">
                  <Text size="sm" color="muted">
                    今日消费
                  </Text>
                  <Badge tone="neutral">{today.turns} 次调用</Badge>
                </Row>
                <Heading level={2}>{money(total)}</Heading>
                <Row align="center" justify="between">
                  <Text size="xs" color="muted">
                    缓存命中 {Number(today.hitPct || 0).toFixed(1)}%
                  </Text>
                  <Text size="xs" color="muted">
                    {`in ${tok(today.tokens?.input)} · out ${tok(today.tokens?.output)}`}
                  </Text>
                </Row>
              </Stack>
            </Card>

            <Card padding="md">
              <Stack gap="sm">
                <Text size="sm" weight="medium">
                  按模型明细
                </Text>
                <Separator />
                {breakdown.length === 0 ? (
                  <Text size="xs" color="muted">
                    今日暂无消费记录
                  </Text>
                ) : (
                  breakdown.slice(0, 12).map((row) => {
                    const pct = total > 0 && row.priced ? Math.min(100, (row.costCny / total) * 100) : 0
                    return (
                      <Box key={row.label}>
                        <Stack gap="xs">
                          <Row align="center" justify="between">
                            <Text size="xs" truncate>
                              {`${row.provider} · ${row.model}`}
                            </Text>
                            <Text size="xs">
                              {row.priced ? money(row.costCny) : '未定价'}
                            </Text>
                          </Row>
                          <Row align="center" justify="between">
                            <Box grow>
                              <Progress value={pct} max={100} />
                            </Box>
                            <Text size="xs" color="muted">
                              {`${pct.toFixed(0)}% · ${row.calls}次`}
                            </Text>
                          </Row>
                        </Stack>
                      </Box>
                    )
                  })
                )}
              </Stack>
            </Card>
          </>
        ) : null}
      </Stack>
    )
  })

  return () => {
    clearInterval(timer)
    handle?.dispose?.()
  }
}
