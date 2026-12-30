import { useEffect, useId, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { Button, Checkbox, Input, Modal, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Quota, Status } from '../types.js'
import type { ChatGPTClient } from './controller.js'

const border = '0.5px solid var(--dsw-alias-settings-card-stroke)'
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }
const grow: CSSProperties = { flex: '1 1 155px', minWidth: 0, overflowWrap: 'anywhere' }
const hint: CSSProperties = { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }
const card: CSSProperties = {
  display: 'grid',
  gap: 12,
  gridTemplateColumns: 'minmax(0, 1fr)',
  border,
  background: 'var(--dsw-alias-settings-card-fill)',
  borderRadius: 'var(--dsw-radius-xl)',
  padding: '8px 12px',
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
        {quota.plan && <span>{quota.plan}</span>}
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

function ModelEditor({ client, models, busy, refreshing, saving, onDirty }: {
  client: ChatGPTClient
  models: Status['models']
  busy: boolean
  refreshing: boolean
  saving: boolean
  onDirty: (dirty: boolean) => void
}) {
  const zh = locale().startsWith('zh')
  const [draft, setDraft] = useState(new Map<string, { enabled: boolean; window: string }>())
  const rows = models.map(({ id, enabled, contextWindow, defaultWindow }) => {
    const saved = contextWindow?.toString() ?? ''
    const edit = draft.get(id) ?? { enabled, window: saved }
    const length = Number(edit.window)
    const invalid = edit.window !== '' && (!/^\d+$/.test(edit.window) || !Number.isSafeInteger(length) || length < 1)
    return { id, defaultWindow, edit, invalid, dirty: enabled !== edit.enabled || saved !== edit.window }
  })
  const invalid = rows.some((r) => r.invalid)
  const dirty = rows.some((r) => r.dirty)
  useEffect(() => onDirty(dirty), [dirty, onDirty])
  const reset = () => setDraft(new Map())
  const save = async () => {
    const result = await client.run('saveModels', rows.map(({ id, edit }) => ({
      id, enabled: edit.enabled, ...(edit.window && { contextWindow: Number(edit.window) }),
    })))
    if (result && !result.error) reset()
  }
  const context = zh ? '上下文长度' : 'Context window'
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 6, borderTop: border, paddingTop: 8 }}>
      <div style={{ ...row, gap: 4 }}>
        <span style={{ flex: '1 1 auto' }}>
          {zh ? '模型' : 'Models'} · {rows.filter((r) => r.edit.enabled).length}/{rows.length}
        </span>
        <Button size="sm" disabled={busy} onClick={() => void client.run('refreshModels')}>
          {refreshing ? (zh ? '刷新中…' : 'Refreshing…') : (zh ? '刷新模型' : 'Refresh models')}
        </Button>
        {dirty && (
          <>
            <Button size="sm" disabled={saving} onClick={reset}>{zh ? '取消' : 'Cancel'}</Button>
            <Button size="sm" variant="primary" disabled={busy || invalid} onClick={() => void save()}>
              {saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存' : 'Save')}
            </Button>
          </>
        )}
      </div>
      {!!rows.length && (
        <div style={hint}>
          {zh ? '上下文长度（tokens）· 留空使用默认值' : 'Context window (tokens) · Leave blank for default'}
        </div>
      )}
      {invalid && (
        <span role="alert" style={{ ...hint, color: 'var(--dsw-alias-state-error-primary)' }}>
          {zh ? '请输入正整数或留空。' : 'Enter a positive integer or leave blank.'}
        </span>
      )}
      {rows.map(({ id, defaultWindow, edit, invalid }) => (
        <div key={id} style={{ ...row, flexWrap: 'nowrap' }}>
          <div style={grow}>
            <Checkbox label={id} checked={edit.enabled} disabled={saving}
              onChange={(enabled) => setDraft(new Map(draft).set(id, { ...edit, enabled }))} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', width: 112, maxWidth: '45%' }}>
            <Input inputMode="numeric" aria-label={`${id} ${context}`} aria-invalid={invalid}
              disabled={saving} placeholder={String(defaultWindow)} value={edit.window}
              style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', ...hint,
                color: invalid ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-primary)' }}
              onChange={(e) => setDraft(new Map(draft).set(id, { ...edit, window: e.target.value }))} />
          </div>
        </div>
      ))}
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
  const [dirty, setDirty] = useState(false)
  const [open, setOpen] = useState(false)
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
  useEffect(() => setConfirm(false), [signedIn, status?.email, open])
  const connected = signedIn && !signingIn
  const count = status?.models.filter((m) => m.enabled).length ?? 0
  return (
    <section aria-label="ChatGPT" style={card}>
      {connected && (
        <Button aria-expanded={open} onClick={() => setOpen(!open)}
          style={{ width: '100%', justifyContent: 'space-between', paddingInline: 2 }}>
          <span>ChatGPT</span>
          <span style={{ ...row, ...hint, flexWrap: 'nowrap' }}>
            {dirty && !open ? (zh ? '未保存' : 'Unsaved') : (zh ? `已连接 · ${count} 个模型` : `Connected · ${count} models`)}
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" style={{ transform: open ? 'rotate(90deg)' : undefined }}>
              <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
        </Button>
      )}
      <div style={{ ...row, display: connected && !open ? 'none' : 'flex' }}>
        <div style={grow}>
          {!connected && <span style={{ fontWeight: 500 }}>ChatGPT</span>}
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
        {connected && <a style={hint} {...usageLink}>{zh ? '查看用量' : 'View usage'}</a>}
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
      {connected && (
        <>
          <Welcome client={client} />
          <div style={{ display: open ? 'grid' : 'none', gap: 12, paddingBottom: 6, gridTemplateColumns: 'minmax(0, 1fr)' }}>
            <ModelEditor key={status.email} client={client} models={status.models} busy={busy}
              refreshing={pending === 'refreshModels'} saving={pending === 'saveModels'} onDirty={setDirty} />
            <div style={{ ...row, borderTop: border, paddingTop: 12 }}>
              <div style={grow}>
                {zh ? '显示本机 Codex 额度' : 'Show local Codex quota'}
                <div id={quotaNote} style={hint}>
                  {zh
                    ? '使用主机 ~/.codex/auth.json 凭据向 chatgpt.com 查询，账号可能不同。'
                    : 'Queries chatgpt.com with the host’s ~/.codex/auth.json login. Accounts may differ.'}
                </div>
              </div>
              {status.quotaEnabled && (
                <Button size="sm" disabled={busy} onClick={() => void client.run('refreshQuota')}>
                  {pending === 'refreshQuota' ? (zh ? '刷新中…' : 'Refreshing…') : (zh ? '刷新额度' : 'Refresh quota')}
                </Button>
              )}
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
              </div>
            )}
            <div style={row}>
              <div style={grow}>
                {zh ? '允许辅助任务和独立调用' : 'Allow auxiliary and standalone requests'}
                <div id={independentNote} style={hint}>
                  {zh
                    ? '生成标题、工具审核等请求会消耗订阅额度。'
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
          </div>
        </>
      )}
    </section>
  )
}

// DSH 0.4: the observed 40px center gap includes half the 28px button
// and half the 44px signed-in account row, leaving 4px between them.
// Collapse only our own box and align the button with the row's midpoint.
const quotaLayout = `
  .dsh-chatgpt-quota {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 28px;
    pointer-events: none;
  }
  .dsh-chatgpt-quota[data-wide="true"] {
    position: relative;
    z-index: 1;
    width: 100%;
    min-width: 0;
    height: 0;
    margin-inline-start: auto;
    justify-content: flex-end;
    top: calc(4px + 44px / 2);
  }
  .dsh-chatgpt-quota button { pointer-events: auto; }
  .dsh-chatgpt-quota-value { overflow: hidden; max-width: 5ch; margin-inline-start: 4px; }
  .dsh-chatgpt-quota[data-wide="false"] .dsh-chatgpt-quota-value {
    max-width: 0;
    margin-inline-start: 0;
    opacity: 0;
  }
  @media (prefers-reduced-motion: no-preference) {
    .dsh-chatgpt-quota[data-wide="true"] .dsh-chatgpt-quota-value {
      transition: opacity 110ms ease, max-width 150ms ease, margin-inline-start 150ms ease;
    }
    .dsh-chatgpt-quota[data-wide="true"] button { animation: dsh-chatgpt-expand 160ms ease-out; }
    .dsh-chatgpt-quota[data-wide="false"] button { animation: dsh-chatgpt-collapse 160ms ease-out; }
    @keyframes dsh-chatgpt-expand { from { translate: -12px -8px; opacity: 0; } }
    @keyframes dsh-chatgpt-collapse { from { translate: 12px 8px; opacity: 0; } }
  }
`

export function Indicator({ client, wide }: { client: ChatGPTClient; wide: boolean }) {
  const { status, pending } = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot)
  useEffect(() => client.watchView(), [client])
  if (!status?.authenticated || status.signingIn || !status.quotaEnabled) return null
  const { quota, quotaError } = status
  if (!quota?.windows.length && !quotaError) return null
  const zh = locale().startsWith('zh')
  const windows = quota?.windows ?? []
  const remaining = quotaError ? null : Math.min(...windows.map((w) => w.remaining))
  const color = remaining === null || remaining <= 15 ? 'var(--dsw-alias-state-warn-label)' : 'currentColor'
  const label = [
    zh ? '本机 Codex 账号剩余量' : 'Remaining on local Codex account',
    ...(quotaError ? [quotaError] : windows.map(
      (w) => w.label + ' ' + w.remaining + '%' + (w.resetsAt ? ' ↻ ' + time(w.resetsAt) : ''),
    )),
    zh ? '点击刷新' : 'Click to refresh',
  ].join(' · ')
  return (
    <div className="dsh-chatgpt-quota" data-wide={wide}>
      <style>{quotaLayout}</style>
      <Tooltip label={label} side={wide ? 'top' : 'right'} portal>
        <Button
          size="sm"
          variant="ghost"
          aria-label={label}
          aria-busy={pending === 'refreshQuota'}
          disabled={!!pending}
          onClick={() => void client.run('refreshQuota')}
          style={{ ...hint, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', paddingInline: 6, flexShrink: 0, gap: 0 }}
        >
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth="1.75">
            <circle cx="8" cy="8" r="6.5" opacity={remaining ? 0.22 : 0.65} />
            {remaining === null ? (
              <path d="M8 4.5v4M8 11.4v.1" strokeLinecap="round" />
            ) : (
              <circle cx="8" cy="8" r="6.5" pathLength="100" strokeDasharray={`${remaining} 100`} transform="rotate(-90 8 8)" />
            )}
          </svg>
          {remaining !== null && <span className="dsh-chatgpt-quota-value" aria-hidden="true">{remaining}%</span>}
        </Button>
      </Tooltip>
    </div>
  )
}
