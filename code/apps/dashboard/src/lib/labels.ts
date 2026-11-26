import type { Address, Hex } from 'viem'
import labels from '@/data/labels.json'
import { short } from './format'
import { parsePlace } from './places'
import type { PackagePlan } from './register'

// SIMULATED directory: organisations have no name on-chain. The seed writes src/data/labels.json.

type AccountLabel = { name: string; role: string }
type PackageLabel = { name: string; destination: string; legs: string[]; contents: string[] }

const accounts = labels.accounts as Record<string, AccountLabel>
const packages = labels.packages as Record<string, PackageLabel>

// Packages that the NGO registered in this browser: their reference and route, kept for this viewer only.
const LOCAL = 'poa.dashboard.packages'
function localPackages(): Record<string, PackageLabel> {
  try {
    return JSON.parse(localStorage.getItem(LOCAL) ?? '{}') as Record<string, PackageLabel>
  } catch {
    return {}
  }
}

export function rememberPackage(plan: PackagePlan) {
  const place = (text: string) => parsePlace(text).name
  const last = plan.legs.at(-1)!
  const label: PackageLabel = {
    name: plan.reference || `PKG-${plan.packageId.slice(2, 6).toUpperCase()}`,
    destination: place(last.terms.destination),
    legs: plan.legs.map((leg) => `${leg.terms.origin} → ${leg.terms.destination}`),
    contents: plan.items.map((item) => `${item.quantity} × ${item.description}`),
  }
  try {
    localStorage.setItem(LOCAL, JSON.stringify({ ...localPackages(), [plan.packageId]: label }))
  } catch {
    // Storage can be blocked: the package then shows its short id.
  }
}

export function accountLabel(address: string | null | undefined): AccountLabel | null {
  if (!address) return null
  return accounts[address.toLowerCase()] ?? null
}

export const nameOf = (address: string | null | undefined, fallback = 'Unknown account') =>
  address ? (accountLabel(address)?.name ?? short(address)) : fallback

export function packageLabel(packageId: Hex): PackageLabel & { known: boolean } {
  const label = packages[packageId] ?? localPackages()[packageId]
  if (label) return { ...label, known: true }
  return { name: `PKG-${packageId.slice(2, 6).toUpperCase()}`, destination: 'Destination not labelled', legs: [], contents: [], known: false }
}

export const isNgo = (address: Address | null | undefined) => accountLabel(address)?.role === 'NGO'
