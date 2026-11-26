// A mock of MetaMask for the tests: an EIP-1193 provider in the page whose signatures come from the test process.
// The private key stays in Node (code/.env, NGO_PRIVATE_KEY or DEPLOYER_PRIVATE_KEY); the page only sees signatures.
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { createWalletClient, hexToBigInt, hexToString, http, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'

// Reads that MetaMask would send to its own RPC.
const RPC = process.env.VITE_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com'

function envKey(): Hex {
  const fromEnv = process.env.NGO_PRIVATE_KEY ?? process.env.DEPLOYER_PRIVATE_KEY
  if (fromEnv) return fromEnv as Hex
  const file = readFileSync(new URL('../../../.env', import.meta.url), 'utf8')
  const match = /^(?:NGO|DEPLOYER)_PRIVATE_KEY=(0x[0-9a-fA-F]{64})$/m.exec(file)
  if (!match) throw new Error('Set NGO_PRIVATE_KEY in code/.env for the wallet mock.')
  return match[1] as Hex
}

export type MockWallet = { address: string; requests: string[]; transactions: Hex[] }

/**
 * Installs window.ethereum. It signs messages and sends transactions with the NGO key, and forwards reads to a
 * public RPC, like MetaMask. `reject: true` refuses signatures and transactions, like a user who clicks Reject.
 */
export async function installWallet(page: Page, options: { reject?: boolean } = {}): Promise<MockWallet> {
  const account = privateKeyToAccount(envKey())
  const wallet: MockWallet = { address: account.address, requests: [], transactions: [] }
  const sender = createWalletClient({ account, chain: sepolia, transport: http(RPC) })
  await page.exposeFunction('__poaWallet', async (method: string, params: unknown[]) => {
    wallet.requests.push(method)
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account.address]
    if (method === 'eth_chainId') return '0xaa36a7'
    if (method === 'personal_sign') {
      if (options.reject) throw new Error('User rejected the request.')
      const [message] = params as [Hex]
      return account.signMessage({ message: hexToString(message) })
    }
    if (method === 'wallet_switchEthereumChain') return null
    if (method === 'eth_sendTransaction') {
      if (options.reject) throw new Error('User rejected the request.')
      const [tx] = params as [{ to: Hex; data?: Hex; value?: Hex; gas?: Hex }]
      const hash = await sender.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? hexToBigInt(tx.value) : undefined })
      wallet.transactions.push(hash)
      return hash
    }
    const response = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    const body = (await response.json()) as { result?: unknown; error?: { message: string } }
    if (body.error) throw new Error(body.error.message)
    return body.result
  })
  await page.addInitScript(() => {
    const call = (window as unknown as { __poaWallet: (method: string, params: unknown[]) => Promise<unknown> }).__poaWallet
    ;(window as unknown as { ethereum: unknown }).ethereum = {
      isMetaMask: true,
      request: ({ method, params }: { method: string; params?: unknown[] }) =>
        call(method, params ?? []).catch((error: Error) => {
          throw Object.assign(new Error(error.message), { code: 4001 })
        }),
      on: () => {},
      removeListener: () => {},
    }
  })
  return wallet
}
