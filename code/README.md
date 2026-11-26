# Code

Implementation of the Trustify custody protocol.
The interface contracts come first, so that each part can be built in parallel against them.

- [Architecture](../docs/ARCHITECTURE.md): complete system design.
- [Runbook](../docs/RUNBOOK.md): setup, run, validation, and demo instructions.
- [Submission](../docs/SUBMISSION.md): scope, evidence, and limitations.

## Layout

| Path | Content | Specification and tests |
| --- | --- | --- |
| `contracts/` | Foundry project. `src/interfaces/IProofOfAid.sol` is the interface contract. | NatSpec of [`IProofOfAid.sol`](contracts/src/interfaces/IProofOfAid.sol); [`contracts/test/`](contracts/test/) |
| `packages/protocol/` | Shared TypeScript: ABI, enums, EIP-712 types, hashing, manifest and API schemas, golden vectors. The event decoding and package derivation (`@poa/protocol/decode`, `@poa/protocol/derive`) of the indexer and the dashboard. | This README; [`vectors/golden.json`](packages/protocol/vectors/golden.json); [`packages/protocol/test/`](packages/protocol/test/) |
| `apps/api/` | Fastify API: sessions, evidence, notary and relayer. Local infrastructure. | `routes` in [`api.ts`](packages/protocol/src/api.ts); [`apps/api/test/`](apps/api/test/) |
| `apps/mobile/` | Expo app, Android development build. | `routes` in [`api.ts`](packages/protocol/src/api.ts); [`apps/mobile/test/`](apps/mobile/test/) |
| `apps/indexer/` | Event indexer: contract events into PostgreSQL, derived packages, public read routes. Sepolia seed of the dashboard. | `indexerRoutes` in [`indexer.ts`](packages/protocol/src/indexer.ts); [`apps/indexer/test/`](apps/indexer/test/) |
| `apps/dashboard/` | NGO dashboard (Vite, React, ReUI, Bklit): overview, packages, handovers, browser checks against the chain. The pitch deck at `#/pitch`. | [`apps/dashboard/test/`](apps/dashboard/test/); Playwright in [`apps/dashboard/e2e/`](apps/dashboard/e2e/) |
| `.env.example` | Names of every configuration variable. | — |

The design of each rule is in [ARCHITECTURE.md](../docs/ARCHITECTURE.md). The interfaces and tests above pin its behavior.

## Interface contracts

| Boundary | Contract | Checked by |
| --- | --- | --- |
| Smart contract ↔ API and app | `contracts/src/interfaces/IProofOfAid.sol`. Generated into `packages/protocol/src/generated/contract.ts`: ABI, enums, `TransferRecord` fields. | Test: the generated module matches the interface |
| Signatures: app ↔ API ↔ contract | `src/eip712.ts`: domain, `TransferRecord`, `DeviceCertificate` | Vectors: typehash, struct hash, digest, recovered signers |
| Hashes and commitments | `src/hashing.ts`: canonical JSON (RFC 8785), SHA-256, Merkle roots, `head_0`, receipt and assessment commitments | `vectors/golden.json` |
| Device signatures | `src/device.ts`: bytes to sign, P-256 format, high-S accepted | Tests |
| Custody manifest: API ↔ app | `src/manifest.ts`: `CustodyManifest` v0 and its invariants | `fixtures/manifest.exception.json` |
| HTTP: app ↔ API | `src/api.ts`: request and response schemas, `routes` table, error codes | `fixtures/api.*.json` |
| HTTP: indexer ↔ dashboard | `src/indexer.ts`: stored events, packages, routes, legs, alerts, overview | Indexer and dashboard tests |
| QR code: app ↔ app | `src/api.ts`: `encodeQr` and `decodeQr` | Tests |
| Audit bundle: API ↔ auditors | `src/api.ts`: `AuditBundle`, `FinalizationRecord` | Schema |
| Configuration | `.env.example` | Review |

The fixture manifest is a complete example: 5 boxes declared, 4 received, a contested exception, mutual QR, two photos, real signatures from public test keys.

## Rules

Every part follows these rules:

- Hashed and signed data use lowercase hex and integers only. Coordinates are in 1e-7 degrees; wei amounts are decimal strings.
- JSON times are Unix milliseconds. Fields that end in `Sec` mirror on-chain seconds.
- An app never asks to sign a hash that it cannot recompute from the manifest.

## Change a contract

1. Change the Solidity interface or the TypeScript module.
2. Run `pnpm contracts:generate`. It regenerates the ABI, enums, vectors and fixtures.
3. Run `pnpm test`. Commit the source and the generated files together.

Schemas carry a version (`poa.custody-manifest/0`). A breaking change after the first demo moves to `/1`.

## Commands

Requirements: Node.js ≥ 24, pnpm 11 and Foundry 1.8.3 (`forge` on `PATH`). Node runs TypeScript natively, so there is no build step.

```bash
pnpm install              # also installs OpenZeppelin and forge-std for contracts/
pnpm test                 # protocol tests (ABI, golden vectors, fixtures, signatures) and forge tests
pnpm typecheck
pnpm contracts:generate   # after a change to IProofOfAid.sol or to the protocol encodings
pnpm --filter @poa/api test:integration   # API with PostgreSQL and RustFS: docker compose up -d --wait
pnpm --filter @poa/api e2e                # whole custody scenario on Anvil: see docs/RUNBOOK.md
pnpm --filter @poa/indexer start          # event indexer on port 3100
pnpm --filter @poa/dashboard dev          # NGO dashboard on http://localhost:5173
pnpm --filter @poa/dashboard e2e          # Playwright against the running API, indexer and Sepolia
```
