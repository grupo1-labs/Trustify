import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, isNull } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { ROLES, ZERO_HASH, deviceCertificateTypes, deviceIdOf, poaDomain, routes } from '@poa/protocol'
import { getAddress, recoverMessageAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem'
import { createSiweMessage, generateSiweNonce, parseSiweMessage } from 'viem/siwe'
import type { Deps } from './app.ts'
import type { Db } from './db/index.ts'
import { authChallenges, authTokens, devices, packages } from './db/schema.ts'
import { ApiFailure, handle, type Caller } from './http.ts'

const SIGN_IN_TTL_MS = 5 * 60_000
const TOKEN_TTL_MS = 12 * 60 * 60_000
const CONTRACT_ROLES = ['NGO', 'NOTARY', 'IDENTITY_ATTESTER', 'ARBITER'] as const

const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex')

/** Resolves the bearer token of a request. Only the SHA-256 of each token is in the database. */
export async function authenticate({ db, now }: Deps, request: FastifyRequest): Promise<Caller> {
  const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1]
  if (!token) throw new ApiFailure('UNAUTHORIZED', 'A bearer token is required.')
  const [row] = await db
    .select()
    .from(authTokens)
    .where(and(eq(authTokens.tokenHash, sha256Hex(token)), gt(authTokens.expiresAt, now())))
  if (!row) throw new ApiFailure('UNAUTHORIZED', 'The token is unknown or expired.')
  return { address: row.address as Address }
}

/** The device certified by `participant`. A device of another account is FORBIDDEN. */
export async function ownDevice(db: Db, deviceId: Hex, participant: Address) {
  const [device] = await db
    .select()
    .from(devices)
    .where(and(eq(devices.deviceId, deviceId), eq(devices.participant, participant)))
  if (!device) throw new ApiFailure('FORBIDDEN', 'The device is not certified by the signed-in account.')
  return device
}

async function signer(message: string, signature: `0x${string}`): Promise<Address | null> {
  try {
    return (await recoverMessageAddress({ message, signature })).toLowerCase() as Address
  } catch {
    return null
  }
}

/** The site that the phone app declares to MetaMask (dapp.url in src/platform/wallet.ts of the app). */
const APP_SITE = 'trustify.app'

/**
 * The site named in the SIWE message. SIWE_DOMAIN lists the sites of the project, comma-separated: the app's
 * site first, then for example the dashboard. A browser whose Origin is listed gets its own site, so MetaMask
 * shows no domain warning; any other caller (the phone app sends no Origin) gets the first site. Unset: the
 * app's site. Never the Host header: a phishing server could ask for a message that names its own site, and
 * MetaMask would not warn on that site's page.
 */
function siweSite(configured: string | undefined, request: FastifyRequest): { domain: string; uri: string } {
  const listed = (configured ?? '').split(',').map((site) => site.trim()).filter(Boolean)
  const sites = listed.length > 0 ? listed : [APP_SITE]
  let origin: URL | null = null
  try {
    origin = request.headers.origin ? new URL(request.headers.origin) : null
  } catch {
    origin = null
  }
  if (origin && sites.includes(origin.host)) return { domain: origin.host, uri: origin.origin }
  return { domain: sites[0]!, uri: `https://${sites[0]}` }
}

export function identityRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, chain, now } = deps

  // Sign-In with Ethereum (EIP-4361). The app signs the message with personal_sign.
  handle(app, routes.authChallenge, async ({ body, request }) => {
    const issuedAt = now()
    const expiresAt = issuedAt + SIGN_IN_TTL_MS
    const nonce = generateSiweNonce()
    const { domain, uri } = siweSite(deps.config.siweDomain, request)
    const message = createSiweMessage({
      address: getAddress(body.address),
      chainId: deps.config.chainId,
      domain,
      uri,
      version: '1',
      statement: 'Sign in to Trustify.',
      nonce,
      issuedAt: new Date(issuedAt),
      expirationTime: new Date(expiresAt),
    })
    await db.insert(authChallenges).values({ nonce, address: body.address, message, expiresAt })
    return { message, expiresAt }
  })

  handle(app, routes.authSession, async ({ body }) => {
    const { nonce } = parseSiweMessage(body.message)
    const address = await signer(body.message, body.signature)
    if (!nonce || !address) throw new ApiFailure('UNAUTHORIZED', 'The sign-in message or its signature is malformed.')

    // The issued message must come back unchanged, signed by its account, once and in time.
    const [challenge] = await db
      .update(authChallenges)
      .set({ usedAt: now() })
      .where(
        and(
          eq(authChallenges.nonce, nonce),
          eq(authChallenges.message, body.message),
          eq(authChallenges.address, address),
          isNull(authChallenges.usedAt),
          gt(authChallenges.expiresAt, now()),
        ),
      )
      .returning()
    if (!challenge) throw new ApiFailure('UNAUTHORIZED', 'The sign-in message is unknown, used, expired or signed by another account.')

    const token = randomBytes(32).toString('base64url')
    const expiresAt = now() + TOKEN_TTL_MS
    await db.insert(authTokens).values({ tokenHash: sha256Hex(token), address, expiresAt })

    // Roles come from the contract at sign-in time.
    const [orgId, held, received] = await Promise.all([
      chain.orgOf(address),
      Promise.all(CONTRACT_ROLES.map((role) => chain.hasRole(ROLES[role], address))),
      db.select({ packageId: packages.packageId }).from(packages).where(eq(packages.beneficiary, address)).limit(1),
    ])
    const member = orgId !== ZERO_HASH
    const roles = [
      ...CONTRACT_ROLES.filter((_, i) => held[i]),
      ...(member ? (['MEMBER'] as const) : []),
      ...(received.length > 0 ? (['BENEFICIARY'] as const) : []),
    ]
    return { token, expiresAt, address, orgId: member ? orgId : null, roles }
  })

  // The participant certifies the device key with MetaMask (EIP-712). The key then signs evidence and approvals.
  handle(app, routes.registerDevice, async ({ body: { certificate, context }, caller }) => {
    if (certificate.participant !== caller.address) {
      throw new ApiFailure('FORBIDDEN', 'The certificate must name the signed-in account.')
    }
    const { signature, ...message } = certificate
    const certifier = await recoverTypedDataAddress({
      domain: poaDomain(deps.config.chainId, deps.config.contract),
      types: deviceCertificateTypes,
      primaryType: 'DeviceCertificate',
      message: { ...message, issuedAt: BigInt(message.issuedAt) },
      signature,
    }).catch(() => null)
    if (certifier?.toLowerCase() !== caller.address) {
      throw new ApiFailure('SIGNATURE_INVALID', 'The certificate is not signed by its participant for this contract.')
    }

    const deviceId = deviceIdOf(certificate.devicePublicKey)
    const [row] = await db
      .insert(devices)
      .values({ deviceId, participant: caller.address, certificate, context, registeredAt: now() })
      .onConflictDoUpdate({ target: devices.deviceId, set: { certificate, context }, setWhere: eq(devices.participant, caller.address) })
      .returning()
    if (!row) throw new ApiFailure('INVALID_STATE', 'This device key is certified by another account.')
    return { deviceId }
  })
}
