import { execFile } from 'node:child_process'
import { ISSUER } from './auth/index.js'

export async function openBrowser(value: string) {
  const url = new URL(value)
  if (
    url.origin !== ISSUER ||
    url.pathname !== '/api/accounts/authorize' ||
    url.username ||
    url.password ||
    url.searchParams.has('id_token_hint')
  )
    throw new Error('登录地址无效。')
  const win = process.platform === 'win32'
  const command = win ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  await new Promise<void>((resolve, reject) => {
    execFile(
      command,
      win ? ['url.dll,FileProtocolHandler', value] : [value],
      { timeout: 12_000, windowsHide: true },
      (err) => (err ? reject(new Error('无法打开系统浏览器。')) : resolve()),
    )
  })
}
