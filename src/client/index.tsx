import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { contribution } from '../remote.js'
import { ChatGPTClient, type Remote } from './controller.js'
import { Indicator, SettingsCard } from './card.js'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    chatgpt: Remote
  }
}

export const inject = ['slots', 'remote']

export async function apply(ctx: Context) {
  const unmount = await ctx.remote.$mount(contribution)
  const binding = ctx.inject(['remote:chatgpt'], (scope) => {
    const client = new ChatGPTClient(scope.remote.chatgpt)
    scope.effect(() => () => client.dispose())
    const Settings = () => <SettingsCard client={client} />
    scope.slots.inject('settings.models.footer', () =>
      scope.slots.register(
        {
          name: 'settings.models.footer',
          id: 'dsh-chatgpt',
        },
        Settings,
      ),
    )
    scope.slots.inject('plugins.bundle.config', () =>
      scope.slots.register(
        {
          name: 'plugins.bundle.config',
          key: 'dsh-chatgpt',
        },
        Settings,
      ),
    )
    scope.inject(['modelDirectories', 'remote:session'], (child) => {
      child.slots.inject('conversation.input.right', () =>
        child.slots.register(
          {
            name: 'conversation.input.right',
            id: 'dsh-chatgpt-quota',
            inject: (sessionId) => ({
              directory: child.modelDirectories.directoryFor(sessionId as SessionId).store,
            }),
          },
          ({ directory }) => <Indicator directory={directory} client={client} />,
        ),
      )
    })
  })
  return async () => {
    await binding.dispose()
    await unmount()
  }
}
