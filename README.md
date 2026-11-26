<div align="center">

# Trustify

**Every handover of humanitarian aid becomes a record signed by both hands, chained on Ethereum and paid only on proof, so a donor can check where the aid went without taking the NGO's word for it.**

![Solidity](https://img.shields.io/badge/Solidity-Foundry-363636?logo=solidity&logoColor=white) ![Ethereum](https://img.shields.io/badge/Ethereum-Sepolia-627EEA?logo=ethereum&logoColor=white) ![EIP-712](https://img.shields.io/badge/signatures-EIP--712-3C3C3D) ![Android](https://img.shields.io/badge/Android-Expo-3DDC84?logo=android&logoColor=white) ![Fastify](https://img.shields.io/badge/API-Fastify-000000?logo=fastify&logoColor=white) ![React](https://img.shields.io/badge/dashboard-React-61DAFB?logo=react&logoColor=black) ![License: MIT](https://img.shields.io/badge/license-MIT-green)

<sub>🥉 <b>3rd place</b> at <a href="https://www.uma.es/sala-de-prensa/noticias/grupos-de-estudiantes-disenan-aplicaciones-para-mejorar-el-funcionamiento-de-las-ong/"><b>Blockchain for Good · Proof of Aid</b></a>, the hackathon of the Cátedra FinTech, Universidad de Málaga · built in two days, 24–25 September 2026</sub>

<br>

![Trustify: every handover of aid, signed by both hands and paid only on proof](docs/images/hero.png)

</div>

---

## The problem

Between the warehouse and the family, aid passes through several hands, and that is where it goes missing. Waybills record each handover, but they stay inside the NGO. Today, the report a donor gets back is the NGO's own word.

## How Trustify fixes it

At each handover, sender and receiver meet with the app. **Both sign the same record, a notary service co-signs, and one smart contract chains it to the previous link.** The same transaction pays the carrier for that leg, or freezes the money if something is missing.

![Every handover becomes a signed link: the two phones scan each other, both parties sign, and the contract chains the link and pays or freezes the leg](docs/images/signed-link.png)

| Step | What happens | Where |
|:-:|---|---|
| 1 | The NGO registers a package and auctions each leg of the route; carriers bid with a stake | Contract · dashboard |
| 2 | At the handover, both phones scan each other's rotating QR, take GPS and photos, and count the goods | Android app |
| 3 | The app checks the record, both parties sign it with MetaMask, and the notary co-signs | App · API |
| 4 | `recordTransfer` chains the link and **pays** the leg, or **freezes** it on an exception | Contract on Sepolia |
| 5 | Anyone can re-check every link from public data; the NGO follows it all in one dashboard | Indexer · dashboard |

**What changes for a donor:**

- **Anyone, from public chain data:** the custody chain of each package, and every payment and freeze.
- **Auditors and the arbiter:** the manifest and photos behind each link, checked against the hashes on-chain.
- **Nobody, from the chain alone:** that a photo shows the truth. That part is designed for random field checks.

> **Prototype boundary.** In this prototype the team runs the notary, the relayer and the arbiter, and on Sepolia one team account holds the admin, NGO, attester and arbiter roles. Separating those duties (an independent operator, an arbiter panel, a multisig with a timelock) is designed, not built: see [what is implemented, simulated or only designed](docs/SUBMISSION.md#implementation-boundary).

---

## What we built

Five working parts, built around one shared protocol package so the app, the API and the contract cannot disagree on a hash.

| Part | What it does | Stack |
|---|---|---|
| [`ProofOfAid` contract](code/contracts/) | Custody chain, reverse auctions, escrow, payouts, freezes, verification jobs and disputes. **124 Foundry tests**, including fuzz and invariant tests, live on Sepolia | Solidity, OpenZeppelin, Foundry |
| [Android app](code/apps/mobile/) | Guides each handover: mutual QR, GPS, photos signed by the phone's own device key, 15 checks before MetaMask signs | Expo (React Native), TypeScript |
| [Custody API](code/apps/api/) | Handover sessions, proximity levels, encrypted write-once evidence, manifests, notary and relayer | Fastify, PostgreSQL, S3 Object Lock (RustFS) |
| [Event indexer](code/apps/indexer/) | Copies contract events into PostgreSQL and derives packages, legs, payments and alerts | Node.js, viem, PostgreSQL |
| [NGO dashboard](code/apps/dashboard/) | Everything in one place, and **checks each handover in the browser against the chain**: on a mismatch, the chain wins | React, Vite, viem |

<div align="center">

![The NGO dashboard: what needs attention first (a frozen leg, overdue legs, an auction without bids), then packages, transit and the money in escrow, paid, frozen and returned](docs/images/dashboard-overview.png)

<sub>The dashboard reading the real contract on Sepolia: 7 aid packages, a frozen leg waiting for the arbiter, and where every ETH is.</sub>

<br><br>

![One package's route: from the NGO warehouse to a first carrier, a second carrier and the beneficiary, with the handover that was accepted with an exception](docs/images/dashboard-package.png)

<sub>One package, one stop per custodian. Handover #2 was accepted with an exception, so leg 1's money froze while the goods kept moving.</sub>

</div>

---

## Try it

You need Node 24+, pnpm 11 and Docker. The contract is live on Sepolia at [`0x0F39e4a8…E4E1`](https://sepolia.etherscan.io/address/0x0F39e4a8A63ba8DbC2C5252D07d7390287E2E4E1).

**See the live data in the dashboard** (no keys needed):

```bash
cd code
pnpm install
cp .env.example .env    # then set PROOF_OF_AID_ADDRESS=0x0F39e4a8A63ba8DbC2C5252D07d7390287E2E4E1
docker compose up -d --wait postgres
pnpm --filter @poa/indexer start      # first sync of the contract events takes a few minutes
pnpm --filter @poa/dashboard dev      # open http://localhost:5173
```

**Run the whole protocol locally** on a fresh chain, through the real API (after `pnpm install`):

```bash
cd code
docker compose --profile local up -d --wait   # Anvil, PostgreSQL and RustFS
docker compose run --rm deploy                # deploys the contract with Foundry's image
pnpm --filter @poa/api e2e                    # two simulated phones per handover, end to end
```

**Run the tests:** `pnpm test` (protocol, app, API, indexer, dashboard and Forge tests).

Signing in, the Android build, the Sepolia seed and the full live demo are in the [runbook](docs/RUNBOOK.md).

---

## Documentation

| Document | What it covers |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The complete system design: actors, flow, money, threats and trade-offs |
| [docs/SUBMISSION.md](docs/SUBMISSION.md) | What is implemented, simulated or only designed, with evidence and limitations |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Setup, every way to run it, validation and the demo script |
| [code/README.md](code/README.md) | Map of the code and its interface contracts |
| [docs/proceso.md](docs/proceso.md) | How we worked during the hackathon |

## How we built it

Three people with AI coding agents, building the contract, the API, the app and the dashboard in parallel. What keeps the result honest can be checked in this repository:

- **Tests as the judge.** The agents' shared rule: specification first, then a failing test, then the smallest change that passes. Forge tests cover each contract rule and each abuse case, and an end-to-end run on Anvil exercises the whole flow.
- **The check before the build.** Each part started from a short document with its goal and how it would be checked. The interfaces came first, and a test fails if the generated code drifts from the Solidity interface.
- **Independent cross-checks.** The contract and the TypeScript code are tested against the same golden vectors ([`Golden.t.sol`](code/contracts/test/Golden.t.sol), [`protocol.test.ts`](code/packages/protocol/test/protocol.test.ts)), so two separate implementations must agree.
- **No mock passed off as real.** [`SUBMISSION.md`](docs/SUBMISSION.md) labels every capability as implemented, simulated, designed only or out of scope. Its [AI usage](docs/SUBMISSION.md#ai-usage) table lists where AI helped and how each piece was validated.

More in [docs/proceso.md](docs/proceso.md).

## Team

Built as team 10 at Blockchain for Good · Proof of Aid (Cátedra FinTech, Universidad de Málaga):

- **Juan Diego Bermúdez** ([juandiego-bmu](https://github.com/juandiego-bmu))
- **Brian Polo** ([plc50](https://github.com/plc50))
- **Roberto Sánchez** ([r0zh](https://github.com/r0zh))

This repository publishes the final result of the hackathon. The development history (commits, task handoffs and the AI-agent workflow) lives in the team's private repository; how we organised the work is in [docs/proceso.md](docs/proceso.md). The starting repository template came from the organizers.

## License

Released under the [MIT License](LICENSE).
