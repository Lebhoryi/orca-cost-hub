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

interface PatchStatus {
  platform: string
  supported: boolean
  installed: boolean
  available: boolean
  decision: 'allowed' | 'declined' | null
}

interface PatchActionResult {
  ok: boolean
  message: string
  status: PatchStatus
}

const snapshotAtom = atom<CostSnapshot | null>(null)
const refreshingAtom = atom<boolean>(false)
const errorAtom = atom<string | null>(null)
const patchStatusAtom = atom<PatchStatus | null>(null)
const patchBusyAtom = atom<boolean>(false)
const patchMessageAtom = atom<string | null>(null)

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

async function requestPatchStatus(): Promise<void> {
  try {
    const status = (await plugin.request('cost.patch.status')) as PatchStatus
    set(patchStatusAtom, status)
  } catch {
    // Ignore patch status errors on older workers.
  }
}

async function handlePatchChoice(action: 'allow' | 'decline'): Promise<void> {
  if (read(patchBusyAtom)) return
  set(patchBusyAtom, true)
  set(patchMessageAtom, null)
  try {
    const res = (await plugin.request(`cost.patch.${action}`)) as PatchActionResult
    set(patchStatusAtom, res.status)
    set(patchMessageAtom, res.message)
  } catch (err) {
    set(patchMessageAtom, err instanceof Error ? err.message : String(err))
  } finally {
    set(patchBusyAtom, false)
  }
}

export function setup(ctx: PanelContext): void {
  void requestSnapshot()
  void requestPatchStatus()
  const timer = setInterval(() => {
    void requestSnapshot()
  }, 5000)
  ctx.subscriptions.push({
    dispose: () => {
      clearInterval(timer)
    }
  })
}

export default function CostHudPanel() {
  const snap = read(snapshotAtom)
  const loading = read(refreshingAtom)
  const error = read(errorAtom)
  const patch = read(patchStatusAtom)
  const patchBusy = read(patchBusyAtom)
  const patchMessage = read(patchMessageAtom)
  const isReapply = Boolean(patch && patch.decision === 'allowed')
  const showPatchPrompt = Boolean(patch && patch.supported && !patch.installed && patch.available && patch.decision !== 'declined')
  const today = snap?.today
  const breakdown = today?.breakdown ?? []
  const total = today?.costCny ?? 0

  return (
    <Stack gap="md">
      <Row align="center" justify="between">
        <Stack gap="none">
          <Heading level={2}>消费 HUD</Heading>
          <Text size="xs" muted>
            {today?.day ? `${today.day} · 本机汇总（每 5 秒自动刷新）` : 'Orca Cost Hub'}
          </Text>
        </Stack>
        <Button
          size="xs"
          variant="outline"
          icon="refresh"
          disabled={loading}
          onPress={() => void requestSnapshot()}
        >
          {loading ? '刷新中…' : '刷新'}
        </Button>
      </Row>

      {error ? (
        <Callout tone="warning" title="数据加载失败">
          <Text size="xs">{error}</Text>
        </Callout>
      ) : null}

      {showPatchPrompt ? (
        <Card title={isReapply ? '检测到补丁已被 Orca 更新覆盖' : '是否启用聊天界面内联补丁？'}>
          <Stack gap="xs">
            <Text size="xs" muted>
              {isReapply
                ? '你此前已允许启用聊天界面内联补丁，但当前客户端中未检测到补丁（通常是 Orca 升级覆盖所致）。是否立即重新应用？'
                : '输入框下方 tok/s · cache · cost 与回复末尾费用需要修改 Orca 客户端文件（会自动备份）。允许后应用，暂不修改则不影响本面板和状态栏。'}
            </Text>
            <Row align="center" gap="xs">
              <Button
                size="xs"
                variant="solid"
                disabled={patchBusy}
                onPress={() => void handlePatchChoice('allow')}
              >
                {patchBusy ? '处理中…' : isReapply ? '重新应用' : '允许修改'}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={patchBusy}
                onPress={() => void handlePatchChoice('decline')}
              >
                {isReapply ? '不再提示' : '暂不修改'}
              </Button>
            </Row>
          </Stack>
        </Card>
      ) : null}

      {patchMessage ? (
        <Callout tone="neutral" title="界面补丁">
          <Text size="xs">{patchMessage}</Text>
        </Callout>
      ) : null}

      {!snap && loading ? (
        <Box padding="md" align="center" justify="center" border radius="md" background="card">
          <Row align="center" gap="xs">
            <Spinner label="正在读取消费数据" />
            <Text size="xs" muted>
              正在读取消费数据…
            </Text>
          </Row>
        </Box>
      ) : null}

      {today ? (
        <Stack gap="sm">
          <Card title="今日消费">
            <Stack gap="xs">
              <Row align="center" justify="between">
                <Heading level={1}>{money(total)}</Heading>
                <Badge tone="neutral">{`${today.turns} 次调用`}</Badge>
              </Row>
              <Row align="center" justify="between">
                <Text size="xs" muted>
                  {`缓存命中 ${Number(today.hitPct || 0).toFixed(1)}%`}
                </Text>
                <Text size="xs" muted>
                  {`in ${tok(today.tokens?.input)} · out ${tok(today.tokens?.output)}`}
                </Text>
              </Row>
            </Stack>
          </Card>

          <Card title="按模型明细">
            <Stack gap="sm">
              {breakdown.length === 0 ? (
                <Text size="xs" muted>
                  今日暂无消费记录
                </Text>
              ) : (
                breakdown.slice(0, 12).map((row, idx) => {
                  const pct = total > 0 && row.priced ? Math.min(100, (row.costCny / total) * 100) : 0
                  return (
                    <Stack key={row.label} gap="xs">
                      {idx > 0 ? <Separator /> : null}
                      <Row align="center" justify="between">
                        <Text size="xs" weight="medium">
                          {`${row.provider} · ${row.model}`}
                        </Text>
                        <Text size="xs">
                          {row.priced ? money(row.costCny) : '未定价'}
                        </Text>
                      </Row>
                      <Progress label={row.label} labelHidden value={Math.round(pct)} />
                      <Row align="center" justify="between">
                        <Text size="xs" muted>
                          {`占比 ${pct.toFixed(1)}%`}
                        </Text>
                        <Text size="xs" muted>
                          {`${row.calls} 次调用`}
                        </Text>
                      </Row>
                    </Stack>
                  )
                })
              )}
            </Stack>
          </Card>
        </Stack>
      ) : null}
    </Stack>
  )
}
