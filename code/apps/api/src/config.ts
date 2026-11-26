import { AddressInput } from '@poa/protocol'
import { z } from 'zod'

// Variable names come from code/.env.example.
const Env = z.object({
  API_PORT: z.coerce.number().int().positive().default(3000),
  RPC_URL: z.url(),
  // Optional second node: it answers the requests that RPC_URL refuses or drops (rate limit, timeout).
  RPC_FALLBACK_URL: z.preprocess((value) => (value === '' ? undefined : value), z.url().optional()),
  CHAIN_ID: z.coerce.number().int().positive(),
  PROOF_OF_AID_ADDRESS: AddressInput,
  // Notary and relayer key. Testnet only: never a key that holds real funds.
  NOTARY_PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, 'expected a 0x-prefixed 32-byte private key')
    .transform((key) => key as `0x${string}`),
  // Sign-In with Ethereum sites, comma-separated: the app's dapp.url first, then the dashboard. MetaMask warns
  // when the message names another site than the page. Unset: trustify.app, the app's site.
  SIWE_DOMAIN: z.string().min(1).optional(),
  DATABASE_URL: z.url(),
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET: z.string().min(3),
  // 32 random bytes, base64: openssl rand -base64 32
  EVIDENCE_MASTER_KEY: z
    .base64()
    .transform((value) => Buffer.from(value, 'base64'))
    .refine((key) => key.length === 32, 'expected 32 bytes in base64'),
})

export type Config = z.output<typeof Env>

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = Env.safeParse(env)
  if (!result.success) throw new Error(`Invalid configuration in .env:\n${z.prettifyError(result.error)}`)
  return result.data
}
