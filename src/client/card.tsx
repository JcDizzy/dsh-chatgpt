import { useEffect, useId, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { Button, Modal, Switch, Tag, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { Quota } from '../types.js'
import type { ChatGPTClient } from './controller.js'

const border = '0.5px solid var(--dsw-alias-settings-card-stroke)'
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }
const grow: CSSProperties = { flex: '1 1 155px', minWidth: 0, overflowWrap: 'anywhere' }
const hint: CSSProperties = { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }
const card: CSSProperties = {
  display: 'grid',
  gap: 16,
  border,
  background: 'var(--dsw-alias-settings-card-fill)',
  borderRadius: 'var(--dsw-radius-xl)',
  padding: '12px 14px',
  fontSize: 14,
  lineHeight: '22px',
  color: 'var(--dsw-alias-label-primary)',
  overflowWrap: 'anywhere',
}
const locale = () => (typeof document === 'undefined' ? 'zh' : document.documentElement.lang || 'zh')
const usageLink = { href: 'https://chatgpt.com/settings/usage', target: '_blank', rel: 'noopener noreferrer' }
const time = (ms: number) =>
  new Date(ms).toLocaleString(locale(), {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

function Welcome({ client }: { client: ChatGPTClient }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (client.claimWelcome()) setOpen(true)
  }, [client])
  if (!open) return null
  const zh = locale().startsWith('zh')
  const close = () => setOpen(false)
  return (
    <Modal
      open
      onClose={close}
      closeLabel={zh ? '关闭' : 'Close'}
      title={zh ? '已启用 ChatGPT 订阅' : 'You’re using your ChatGPT plan'}
      footer={
        <Button data-modal-autofocus variant="primary" onClick={close}>
          {zh ? '知道了' : 'Got it'}
        </Button>
      }
    >
      {zh ? (
        <>
          符合条件的请求将使用 ChatGPT 订阅额度。可在 <a {...usageLink}>ChatGPT 设置</a> 中管理用量。
        </>
      ) : (
        <>
          Eligible requests use your ChatGPT plan. Manage usage in <a {...usageLink}>ChatGPT settings</a>.
        </>
      )}
    </Modal>
  )
}

function QuotaDetails({ quota }: { quota: Quota }) {
  const zh = locale().startsWith('zh')
  return (
    <div style={{ display: 'grid', gap: 10, fontVariantNumeric: 'tabular-nums' }}>
      {quota.windows.map(({ label, remaining, resetsAt }, i) => (
        <div key={i}>
          <div style={{ ...row, justifyContent: 'space-between', marginBottom: 5 }}>
            <span>
              {label} · {zh ? '剩余' : 'Left'} {remaining}%
            </span>
            {resetsAt !== undefined && (
              <span style={hint}>
                {zh ? '重置于' : 'Resets'} {time(resetsAt)}
              </span>
            )}
          </div>
          <div
            role="meter"
            aria-label={label}
            aria-valuenow={remaining}
            aria-valuemin={0}
            aria-valuemax={100}
            style={{ height: 4, borderRadius: 4, background: 'var(--dsw-alias-interactive-bg-hover)' }}
          >
            <div
              style={{
                height: '100%',
                width: remaining + '%',
                borderRadius: 4,
                background:
                  remaining <= 15
                    ? 'var(--dsw-alias-state-warn-label)'
                    : 'var(--dsw-alias-state-business-primary)',
              }}
            />
          </div>
        </div>
      ))}
      <div style={{ ...row, ...hint }}>
        {quota.plan && <Tag tone="neutral">{quota.plan}</Tag>}
        {quota.credits !== undefined && (
          <span>
            {zh ? '可用积分' : 'Credits'} {quota.credits}
          </span>
        )}
        <span>
          {zh ? '更新于' : 'Updated'} {time(quota.updatedAt)}
        </span>
      </div>
    </div>
  )
}

export function SettingsCard({ client }: { client: ChatGPTClient }) {
  const { status, pending, failed } = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  )
  const [confirm, setConfirm] = useState(false)
  const zh = locale().startsWith('zh')
  const quotaNote = useId()
  const independentNote = useId()
  const busy = !!pending && pending !== 'status'
  const signedIn = status?.authenticated
  const signingIn = status?.signingIn
  const error = failed
    ? zh
      ? '无法更新连接状态，请重试。'
      : 'Could not update the connection. Please retry.'
    : status?.error
  useEffect(() => client.watchView(), [client])
  useEffect(() => setConfirm(false), [signedIn, status?.email])
  return (
    <section aria-label="ChatGPT" style={card}>
      <div style={row}>
        <div style={grow}>
          <div style={{ ...row, gap: 6 }}>
            <span style={{ fontWeight: 500 }}>ChatGPT</span>
            {signedIn && <Tag tone="success">{zh ? '已连接' : 'Connected'}</Tag>}
            {signedIn && (
              <a style={hint} {...usageLink}>
                {zh ? '在 ChatGPT 中查看用量' : 'View usage in ChatGPT'}
              </a>
            )}
          </div>
          <div style={hint} role="status">
            {!status
              ? failed
                ? null
                : zh
                  ? '正在读取账号…'
                  : 'Loading account…'
              : signingIn
                ? zh
                  ? '请在浏览器中完成授权。'
                  : 'Finish signing in in your browser.'
                : signedIn
                  ? status.email
                  : zh
                    ? '使用 ChatGPT 订阅，无需 API 密钥。'
                    : 'Use your ChatGPT plan without an API key.'}
          </div>
        </div>
        {signingIn ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void client.run('cancel')}>
            {zh ? '取消登录' : 'Cancel'}
          </Button>
        ) : signedIn ? (
          confirm ? (
            <>
              <Button size="sm" disabled={busy} onClick={() => setConfirm(false)}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void client.run('signOut')}>
                {zh ? '确认退出' : 'Confirm sign out'}
              </Button>
            </>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => setConfirm(true)}>
              {zh ? '退出登录' : 'Sign out'}
            </Button>
          )
        ) : (
          status && (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void client.run('signIn')}>
              {pending === 'signIn'
                ? zh
                  ? '正在打开…'
                  : 'Opening…'
                : status.needsConsent
                  ? zh
                    ? '启用 ChatGPT 订阅'
                    : 'Enable ChatGPT plan'
                  : zh
                    ? '使用 ChatGPT 登录'
                    : 'Continue with ChatGPT'}
            </Button>
          )
        )}
      </div>
      {error && (
        <div style={row}>
          <span role="alert" style={{ ...grow, ...hint, color: 'var(--dsw-alias-state-error-primary)' }}>
            {error}
          </span>
          {failed && (
            <Button size="sm" disabled={!!pending} onClick={() => void client.run('status')}>
              {zh ? '重试' : 'Retry'}
            </Button>
          )}
        </div>
      )}
      {signedIn && !signingIn && (
        <>
          <Welcome client={client} />
          <div style={row}>
            <div style={grow}>
              {zh ? '可用模型' : 'Available models'} · {status.models.length}
              <div style={hint}>
                {zh ? '在对话输入框旁选择模型。' : 'Choose a model in the message composer.'}
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void client.run('refreshModels')}
            >
              {pending === 'refreshModels'
                ? zh
                  ? '正在刷新…'
                  : 'Refreshing…'
                : zh
                  ? '刷新模型'
                  : 'Refresh models'}
            </Button>
          </div>
          <div style={{ ...row, borderTop: border, paddingTop: 12 }}>
            <div style={grow}>
              {zh ? '显示本机 Codex 额度' : 'Show local Codex quota'}
              <div id={quotaNote} style={hint}>
                {zh
                  ? '插件会读取 DSH 主机上的 ~/.codex/auth.json，使用其中的登录凭据向 chatgpt.com 查询额度。页面可见时每 5 分钟刷新。Codex 账号可能与上方账号不同，账号额度与应用限额也可能不同。'
                  : 'Uses the login in ~/.codex/auth.json on the DSH host to query chatgpt.com every 5 minutes while visible. The account may differ from the one above. App limits can differ too.'}
              </div>
            </div>
            <Switch
              label={zh ? '显示本机 Codex 额度' : 'Show local Codex quota'}
              describedBy={quotaNote}
              checked={status.quotaEnabled}
              disabled={busy}
              onChange={(v) => void client.run('setQuota', v)}
            />
          </div>
          {status.quotaEnabled && (
            <div style={{ display: 'grid', gap: 8 }}>
              {status.quota && <QuotaDetails quota={status.quota} />}
              {status.quotaError && (
                <div style={{ ...hint, color: 'var(--dsw-alias-state-warn-label)' }} role="status">
                  {status.quotaError}
                </div>
              )}
              <div style={{ ...row, justifyContent: 'flex-end' }}>
                <Button
                  size="sm"
                  disabled={busy}
                  variant="outline"
                  onClick={() => void client.run('refreshQuota')}
                >
                  {pending === 'refreshQuota'
                    ? zh
                      ? '正在刷新…'
                      : 'Refreshing…'
                    : zh
                      ? '刷新额度'
                      : 'Refresh quota'}
                </Button>
              </div>
            </div>
          )}
          <div style={row}>
            <div style={grow}>
              {zh ? '允许辅助任务和独立调用' : 'Allow auxiliary and standalone requests'}
              <div id={independentNote} style={hint}>
                {zh
                  ? '允许自动生成标题、工具审核等辅助任务及无会话请求使用订阅额度。'
                  : 'Allow titles, tool reviews and requests outside a conversation to use your plan.'}
              </div>
            </div>
            <Switch
              label={zh ? '允许辅助任务和独立调用' : 'Allow auxiliary and standalone requests'}
              describedBy={independentNote}
              checked={status.independent}
              disabled={busy}
              onChange={(v) => void client.run('setIndependent', v)}
            />
          </div>
        </>
      )}
    </section>
  )
}

interface Directory {
  getSnapshot(): ModelDirectoryState
  subscribe(listener: () => void): () => void
}

export function Indicator({ client, directory }: { client: ChatGPTClient; directory: Directory }) {
  const { current } = useSyncExternalStore(directory.subscribe, directory.getSnapshot, directory.getSnapshot)
  const { status, pending } = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot)
  const model = current?.provider === 'chatgpt' ? current.model : undefined
  useEffect(() => (model ? client.watchView() : undefined), [client, model])
  if (!model || !status?.authenticated || status.signingIn) return null
  const zh = locale().startsWith('zh')
  const quota = status.quotaEnabled && !status.quotaError ? status.quota : undefined
  return (
    <div style={{ ...row, gap: 4 }}>
      <Welcome client={client} />
      <a {...usageLink} style={{ ...hint, whiteSpace: 'nowrap' }} title={zh ? '管理用量' : 'Manage usage'}>
        {zh ? '使用 ChatGPT 订阅' : 'Using ChatGPT plan'}
      </a>
      {!!quota?.windows.length && <QuotaButton client={client} quota={quota} pending={pending} />}
    </div>
  )
}

function QuotaButton({ client, quota, pending }: { client: ChatGPTClient; quota: Quota; pending?: string }) {
  const zh = locale().startsWith('zh')
  const remaining = Math.min(...quota.windows.map((w) => w.remaining))
  const label = [
    zh ? '本机 Codex 账号剩余量' : 'Remaining on local Codex account',
    ...quota.windows.map(
      (w) => w.label + ' ' + w.remaining + '%' + (w.resetsAt ? ' ↻ ' + time(w.resetsAt) : ''),
    ),
    zh ? '点击刷新' : 'Click to refresh',
  ].join(' · ')
  return (
    <Tooltip label={label} side="top" portal>
      <Button
        size="sm"
        variant="ghost"
        aria-label={label}
        disabled={!!pending}
        onClick={() => void client.run('refreshQuota')}
        style={{ ...hint, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', paddingInline: 6 }}
      >
        Codex {pending === 'refreshQuota' ? '…' : remaining + '%'}
      </Button>
    </Tooltip>
  )
}
