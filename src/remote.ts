import { z } from 'zod'
import type { InvocationDescriptor, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry'
import { modelPreference, type Status } from './types.js'

// Only a strict, non-sensitive projection crosses the Host/Client boundary.
export const statusSchema: z.ZodType<Status> = z.strictObject({
  needsConsent: z.boolean().optional(),
  authenticated: z.boolean(),
  signingIn: z.boolean(),
  email: z.string().optional(),
  models: z.array(modelPreference.extend({ defaultWindow: z.int().positive() })),
  independent: z.boolean(),
  quotaEnabled: z.boolean(),
  error: z.string().optional(),
  quotaError: z.string().optional(),
  quota: z
    .strictObject({
      updatedAt: z.number(),
      plan: z.string().optional(),
      credits: z.string().optional(),
      windows: z.array(
        z.strictObject({
          label: z.string(),
          remaining: z.number().min(0).max(100),
          resetsAt: z.number().optional(),
        }),
      ),
    })
    .optional(),
})

const signInSchema = z.strictObject({
  status: statusSchema,
  authorizationUrl: z.string().optional(),
})
const methods = [
  'status',
  'signIn',
  'cancel',
  'signOut',
  'refreshModels',
  'saveModels',
  'refreshQuota',
  'setQuota',
  'setIndependent',
]
const descriptors: InvocationDescriptor[] = methods.map((method) => ({
  id: 'dsh-chatgpt#chatgpt/' + method,
  service: 'chatgpt',
  namespace: 'chatgpt',
  method,
  invocation: { kind: 'direct' },
  parameters:
    method === 'signIn'
      ? [
          {
            name: 'port',
            wire: 'port',
            source: 'json',
            codec: { mode: 'strict', typeSymbol: 'number', create: () => z.number().int().min(0).max(65535) },
          },
        ]
      : method === 'saveModels'
        ? [
            {
              name: 'models',
              wire: 'models',
              source: 'json',
              codec: { mode: 'strict', typeSymbol: 'ModelPreference[]', create: () => z.array(modelPreference) },
            },
          ]
        : method.startsWith('set')
          ? [
              {
                name: 'enabled',
                wire: 'enabled',
                source: 'json',
                codec: { mode: 'strict', typeSymbol: 'boolean', create: () => z.boolean() },
              },
            ]
          : [],
  result:
    method === 'signIn'
      ? { mode: 'strict', typeSymbol: 'ChatGPTSignIn', create: () => signInSchema }
      : { mode: 'strict', typeSymbol: 'ChatGPTStatus', create: () => statusSchema },
}))
export const contribution: TypertRemoteContribution = { package: 'dsh-chatgpt', descriptors }
export const host: TypertContribution = {
  package: contribution.package,
  face: 'host',
  schemas: [
    { name: 'ChatGPTSignIn', create: () => signInSchema },
    { name: 'ChatGPTStatus', create: () => statusSchema },
  ],
  model: { services: [], events: [], objects: [] },
  invocations: descriptors,
}
