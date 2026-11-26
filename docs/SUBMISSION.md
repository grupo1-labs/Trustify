# Project Submission

## 1. Project snapshot

| | |
| --- | --- |
| **Project name** | Trustify |
| **Team ID & members** | Team 10 (`team-10`) · plc50, juandiego-bmu, r0zh |
| **System vision** | Every change of custody of an aid package becomes a signed, chained, paid and verifiable event. |
| **Implementation focus** | Delivery: an Android app where sender, receiver and notary sign each handover. One contract chains the links, pays each leg on a clean handover, and freezes only that leg's money when goods are missing. |
| **What we built** | The Android app that guides each handover, the `ProofOfAid` contract (124 Forge tests, deployed on Sepolia), the custody API (sessions, proximity, encrypted WORM evidence, manifests, notary and relayer), and an NGO dashboard over an event indexer that checks each handover in the browser against Sepolia. An end-to-end run reproduces the whole protocol on Anvil. |
| **Code & run instructions** | [code/](../code/) · [Setup and demo](RUNBOOK.md) |
| **Complete system design** | [ARCHITECTURE.md](ARCHITECTURE.md) |

## 2. Implemented contribution

### Problem and approach

Within our complete Trustify design, we focus on **Delivery**, addressing **handovers that no donor can check** through **an Android app that turns each handover into a three-party signed link of an on-chain custody chain**.

The contract is the trust anchor of the flow `Funding → Delivery → Outcome → Transparent history`.
Custody moves only when sender, receiver and notary sign the same EIP-712 `TransferRecord`.
Each record chains to the previous head. The same transaction pays the leg or freezes it.

### What works and how

- **Custody chain:** `recordTransfer` checks the package state, deadline, single-use challenge, `seq`, `prevHead`, custodian, outcome and three ECDSA signatures. The new head is the EIP-712 digest that the parties signed.
- **Outcomes:** `ACCEPTED` moves custody and pays the sender's leg (bid + stake). `ACCEPTED_WITH_EXCEPTION` moves custody with a new contents root and freezes the leg. `REJECTED` keeps custody. `INCIDENT_REPORTED` flags the leg; the next handover freezes it.
- **Receivers:** a member of the winner of the next leg, the beneficiary, or nobody (delivery without a phone, then `DELIVERED_PENDING_VERIFICATION`). The NGO can name another beneficiary wallet before the delivery.
- **Reverse auctions:** budget in escrow, lower bids with a stake, refund of the outbid stake, closure by anyone, cancel without bids, renounce with a frozen stake. One organization cannot hold adjacent legs.
- **Verification jobs:** fixed reward, assignment by the NGO with conflict checks, stake, commit-reveal. Two confirmations verify the package and settle the last leg; different verdicts dispute both.
- **Arbiter:** splits the frozen amount of a disputed or abandoned job; decides a disputed package.
- **Payouts:** one internal function pays after every state change, with a fixed gas amount. A failed payout becomes claimable through `withdraw`.
- **Accounting:** `totalObligations` tracks escrow, stakes, frozen and claimable amounts. Tests check `balance ≥ totalObligations`.

The Android app (`code/apps/mobile`, Expo) is the only interface a custodian needs:

- **Sign-in:** MetaMask Mobile through MetaMask Connect EVM (SIWE), then an EIP-712 certificate for the P-256 device key of the installation.
- **Auctions:** job board, bids with stake through MetaMask, and the outcome of each bid: leading, outbid, not won or won. Each returned stake links to the transaction that returned it, read from the `BidPlaced` events. The Payouts tab lists outbid and not-won auctions and counts new ones on its icon.
- **NGO, warehouse and beneficiary:** an NGO account sees *Your auction* and no bid form. The warehouse sees each package that has not left yet, with its next step, and hands it over to the winner. A beneficiary sees *Coming to you*: each package addressed to its wallet and where it is. A carrier sees *Final delivery* only on the last leg.
- **Handover:** mutual rotating QR by camera, GPS, photos hashed at capture and signed with the device key, count and decision, the sender's position for an exception.
- **Review:** the app recomputes the manifest hash and 15 named checks before it asks MetaMask to sign the `TransferRecord`.
- **Custody and history:** packages held, legs and payouts, and the package timeline cross-checked against the contract. Packages show a readable name (two words and a number) next to the short id.
- **Errors in words:** each error gets a plain title and a next step, with the technical text under *Details*. A failed refresh over data on screen is one quiet line.

The API (`code/apps/api`) runs the transfer session that produces each record:

- **Sign-in and devices:** Sign-In with Ethereum; one-use sign-in messages; only the SHA-256 of each token is stored. Roles come from the contract. Each app installation certifies a P-256 device key with an EIP-712 signature of its account.
- **Sessions:** only the custodian opens a session, for the winner of the next leg or for the beneficiary. The challenge is 32 random bytes, valid once for 10 minutes. A partial unique index keeps one live session per package.
- **Proximity:** each phone shows a QR nonce that rotates every 10 s and expires after 15 s, once. The scanning device signs the nonce and its location. The API computes `PL0`–`PL3` and the location status, and requires `PL2` before a decision.
- **Evidence, stored before signed:** the upload streams through SHA-256. The file must match the signed hash and size. AES-256-GCM encrypts each file with its own key, wrapped with the master key. The ciphertext goes to RustFS at `sha256/<hex>` under Object Lock `GOVERNANCE` retention. The receipt records the version id and the SHA-256 of the ciphertext.
- **Decisions:** acceptance, exception with received quantities and items not taken, rejection, incident report, and the sender's position. The new contents root comes from the received quantities.
- **Manifest:** composed once, with `seq` and `prevHead` from the contract. The API checks every invariant of `CustodyManifest` v0 and cross-checks the EIP-712 digest with `hashTransferRecord`.
- **Notary and relayer:** after the required participant and device signatures, the notary co-signs the digest. The relayer simulates, then sends `recordTransfer`, and stores the finalization record, or the custom error of a revert.
- **Read model and audit:** the job board (terms checked against `termsHash`), package timelines, the automatic close of expired auctions, the audit bundle, and evidence downloads with an append-only access log.

The event indexer (`code/apps/indexer`) and the NGO dashboard (`code/apps/dashboard`) show the NGO everything in one place:

- **Indexer:** reads `eth_getLogs` up to 5 blocks behind the head, in chunks of 2 000 blocks with retries. It stores each event append-only, keyed by block and log index, and saves the cursor in the same transaction. Pure functions derive packages, routes, legs, bids, payments, freezes and alerts. Public read routes, no sign-in.
- **Dashboard:** *Needs your attention* first, then totals and the money (paid, frozen, returned, in escrow), then the packages with date, state and text filters. Each package shows its route (one stop per custodian, the leg on the carrier, where each leg goes), the bids, and every event linked to Etherscan. After sign-in, the terms of each leg are checked against `termsHash` on-chain. Every on-chain state has a plain explanation, also for the unfinished test packages.
- **Handover drawer:** participants, proximity, declared and received counts, the exception and the sender's position, photos with their metadata. A photo opens full size in a viewer. Manifests and photos need Sign-In with Ethereum through MetaMask; each photo download enters the access log.
- **NGO actions:** register a package with its legs, close or cancel an auction, publish a leg again, correct or withdraw a package that nobody carries yet, and change the beneficiary before the delivery. The NGO's wallet signs each transaction; the page shows its events at once, before the index confirms them.
- **Browser checks, with viem against a public Sepolia RPC:** the `TransferRecorded` event matches the index and the audit bundle; the manifest hashes to `manifestHash`; each photo hashes to its SHA-256 and the evidence root matches; sender, receiver and notary signed the digest, and the digest is the on-chain head; `prevHead` is the head of the link before, or `head_0`. On a mismatch, the chain wins and the page says so.

### Implementation boundary

- **Implemented:** working code or another demonstrable technical artifact exists.
- **Simulated / mocked:** a real component is replaced or simplified.
- **Designed only:** part of the proposed system, but not implemented.
- **Out of scope:** deliberately excluded from the proposed Hackathon scope.

| Capability | Status | What exists in the prototype |
| --- | --- | --- |
| Identity registry: organizations, members, eligibility expiry | Implemented | `registerOrganization`, `setMember`; eligibility checked at bid and at handover. |
| Private identity proofs (EUDI Wallet, ZK passport) | Designed only | The identity attester role records the result. No proof verification. |
| Package registration and `head_0` | Implemented | `registerPackage`; matches the golden vector. |
| Change of beneficiary by the NGO | Implemented | `changeBeneficiary` and `BeneficiaryChanged`: only the package's NGO, before the delivery, never the custodian. 7 Forge tests. Deployed on Sepolia since 2026-09-25 (`0x0F39e4a8…E4E1`). The dashboard's *Beneficiary* button signs it; the API, the indexer and the app follow the new wallet. |
| Signed custody chain (`ACCEPTED`, `REJECTED`) | Implemented | `recordTransfer` with sender, receiver and notary EIP-712 signatures. |
| Exceptions and incident reports | Implemented | `ACCEPTED_WITH_EXCEPTION`, `INCIDENT_REPORTED`; the leg freezes, the package keeps moving. |
| Reverse auctions, stakes, refunds, renouncing | Implemented | `createJob`, `placeBid`, `closeAuction`, `cancelJob`, `renounceJob`. |
| Adjacent-leg rule | Implemented | Checked at bid and at handover. |
| Payout on clean handover, deferred payouts | Implemented | Same transaction as the handover; `withdraw` for failed transfers. |
| Delivery without a phone and verification jobs | Implemented | Contract logic and tests. Assignment by the NGO. |
| Random draws of field verifiers and outcome samples (Chainlink VRF) | Designed only | The NGO assigns verifiers in the prototype. |
| Arbiter decisions | Implemented | `resolveDispute`, `resolvePackageDispute`. The arbiter is one account. |
| `OVERDUE` jobs: anyone marks a late job, and the leg is auctioned again | Designed only | Job deadlines are stored, not enforced. |
| Deployment on Anvil | Implemented | `script/Deploy.s.sol`, `deployments/31337.json` (local, not committed). |
| Deployment on Sepolia | Implemented | `0x0F39e4a8A63ba8DbC2C5252D07d7390287E2E4E1` (2026-09-25, with `changeBeneficiary` and the two-package seed), `deployments/11155111.json`. Earlier deployments `0xdff7315bd5dbBAA8dE90491467F5B7cBf15a4d6d` and `0x00Db7e3ce7d292b6e9A6f89964c6067601d1Baf6` keep their test data. The notary has its own account; one team account holds admin, NGO, attester and arbiter roles. |
| Sign-In with Ethereum, roles from the contract | Implemented | `POST /auth/challenge`, `POST /auth/session`; tokens stored as hashes. |
| Device certificates | Implemented | `POST /devices`: EIP-712 certificate of a P-256 key. |
| Device keys in Android Keystore with Key Attestation | Designed only | The app keeps a software P-256 key in `expo-secure-store`. The end-to-end script uses software keys. |
| Transfer sessions, single-use challenge, rotating QR nonces | Implemented | 10-minute challenge; nonces rotate every 10 s, expire after 15 s, work once. |
| Proximity levels (QR, location) | Implemented | `PL0`–`PL3`, location status with thresholds in the manifest. The app scans by camera and reads GPS; the end-to-end script simulates both. |
| NFC presence (`PL3` by tap) | Designed only | The level rule accepts the `NFC` method; no NFC reader or HCE service exists. |
| Evidence: streamed hash, envelope encryption, WORM storage, receipts before signature | Implemented | RustFS 1.0 with versioning and Object Lock, checked by a smoke test. The app uploads camera photos; the end-to-end script uses simulated bytes. |
| Evidence master key in a KMS or HSM | Simulated / mocked | `EVIDENCE_MASTER_KEY` in `.env`. |
| Exceptions, sender position, incident reports through the API | Implemented | `POST /sessions/:id/decision`, `POST /sessions/:id/sender-position`. |
| Custody manifest v0 and its invariants | Implemented | Composed once; every invariant of `manifest.ts` is checked; digest cross-checked with the contract. |
| Notary co-signature and relayer | Implemented | One testnet key signs and pays gas. The contract-only demo script still signs and relays by itself. |
| Job board, package timelines, closing of expired auctions | Implemented | `GET /jobs`, `GET /packages/:id`, a one-minute auction closer. `GET /jobs` reads finished jobs once and other jobs at most every 10 seconds. A refused RPC read returns `CHAIN_UNAVAILABLE` (503). |
| Audit bundle and evidence download with access log | Implemented | `GET /packages/:id/audit-bundle`, `GET /evidence/:sha256`; append-only access log. |
| Delivery without a phone through the API | Designed only | The contract supports it; the API refuses a final delivery without a beneficiary account. |
| Erasure by crypto-shredding | Designed only | Each file has its own wrapped key; no erasure procedure or endpoint exists. |
| Event indexer | Implemented | `apps/indexer`: append-only `chain_events` in PostgreSQL, cursor, 5 confirmations, derived packages, legs, payments, freezes and alerts; read routes `/status`, `/packages`, `/packages/:id`, `/overview`. |
| NGO dashboard with browser checks | Implemented | `apps/dashboard`: overview, package route and activity, handover drawer, five checks against Sepolia, light and dark themes, SIWE with MetaMask. Local only: no hosted deployment. |
| Package registration from the dashboard | Implemented | *New package*: the NGO's wallet signs `registerPackage` and one `createJob` per leg; `POST /packages` and `POST /jobs` store items and terms only if they match `contentsRoot` and `termsHash` on-chain. An interrupted run resumes from the NGO's browser. The beneficiary is any wallet; the default is the demo phone's wallet. |
| Publish a leg again from the dashboard | Implemented | After an expired or cancelled auction, or a renounced award, the NGO's wallet signs a new `createJob` for the same leg and `termsHash`, with a new budget, stake and window. The API stores the same terms for the new job. |
| Correct or withdraw a package | Implemented | Only while the NGO holds the package, it never moved, and no leg has bids or a winner. The wallet cancels the open auctions. `POST /packages/:id/withdraw` records the withdrawal off-chain, after it checks the chain again. A correction registers a new package with the old values and links it. The chain keeps both packages. |
| Auction buttons | Implemented | *Close auction* after the window (anyone), *Cancel auction* without bids (the NGO). The contract refuses an earlier close: bidders rely on the window. |
| Named places with addresses in the leg terms | Implemented | Public places around Málaga with a map link. A household stays a neighbourhood. |
| Exact door of a household, sent to the winner after the award | Designed only | Terms stay public; the private address channel does not exist. |
| NGO profile, organisation names, package labels | Simulated / mocked | NonGovOrg and the carrier names are invented labels in `apps/dashboard/src/data/labels.json`. The accounts are real Sepolia accounts. |
| Photos and metadata of the Sepolia seed | Simulated / mocked | PKG-A: PNG placeholders. PKG-B: photos of the broken box of eggs, staged by the team. Device models and places around Málaga are invented. The hashes, signatures and on-chain roots are real. |
| Evidence retention: erase photos one month after a clean delivery | Designed only | The dashboard shows *Photo erased* when the store no longer serves a photo. No erasure job exists. |
| Pitch deck and presenter window in the dashboard | Implemented | `#/pitch`: 7 animated slides over the dashboard; the last intro slide dissolves into the live overview. `#/presenter`: notes, pitch clock, demo beats, synced through a `BroadcastChannel`. The story names come from the simulated labels. The donor trust figures come from the [Give.org Donor Trust Report 2026](https://give.org/donor-trust-report/2026-trends-in-donor-trust-and-perspectives) (1,500+ U.S. adults, December 2025). |
| Donor and auditor views of the dashboard | Designed only | The dashboard filters by the NGO account. The read routes are public, but the page has no donor mode. |
| Android app with MetaMask signing | Implemented | Expo development and release builds. Sign-in, bids, handovers and signatures through MetaMask Mobile, on two phones. |
| App against the real API on Sepolia | Implemented | Two phones moved a package from the warehouse to a carrier and delivered it to the beneficiary wallet, both at `PL3`, signed in MetaMask. The headless run of the app's use cases passes too. |
| Auction outcomes in the app: returned stakes and their refund transactions | Implemented | `BidPlaced` and `PayoutDeferred` events read through the RPC. Tested against the simulated contract; not yet run on a phone. |
| Push notifications of an outbid | Out of scope | The app counts new outbid and not-won auctions on the Payouts tab while it runs. |
| Beneficiary view in the app | Implemented | *Coming to you* in My custody, no bid form, *Final delivery* only on the last leg. Unit tests and the simulated contract; the bid notice was seen on a Pixel 9 Pro. |
| NGO and warehouse views in the app | Implemented | Role from sign-in, `getJob().ngo`, `PackageRegistered` events. Tested with unit tests and the simulated contract; not yet run on a phone. |
| Warehouse accounts chosen by the NGO | Designed only | The dashboard registers each package with the NGO's own account as the first custodian (`registration.ts`). The app finds the warehouse from the `PackageRegistered` events. |
| Readable package names in the app | Implemented | `packageName` in `packages/protocol`: two words and a number from the id. The app shows it on every screen, with the short id. |
| Readable package names in the dashboard | Designed only | The dashboard still shows its own labels (PKG-A, PKG-B) or the short id. It can call the same `packageName`. |
| API address per organization | Designed only | The API address is fixed in the APK at build time (`EXPO_PUBLIC_API_URL`). |
| Demo stack in one command | Implemented | `pnpm demo`: containers, API, indexer and dashboard, with checks of the contract, the RPC, the hotspot address and the index. Ctrl+C stops everything; the volumes stay. |
| Mock modes of the app | Simulated / mocked | `EXPO_PUBLIC_MOCK_API=1` or `server` simulates the API, notary and contract from the protocol fixtures. Development only. |
| Needs and need checks by a field verifier | Designed only | Packages are registered without a need. |
| Escrow per need: donations, overhead share, platform fee, refunds to donors | Designed only | The NGO funds each job in ETH from its own account. Refunds return to that account. |
| Purchases paid on a signed goods received note | Designed only | A package starts with the contents that the NGO declares. |
| Shipments: several packages in one session | Designed only | A session carries one package. |
| Outcome checks on a random 10% of deliveries | Designed only | Verification jobs exist only for deliveries without a phone. |
| Beneficiary registry with deduplication | Designed only | The NGO sets one beneficiary account per package. |
| Separation of duties: independent platform operator, arbiter panel, governance multisig with timelock | Designed only | The team runs the API, the notary and the relayer. On Sepolia, one team account holds the admin, NGO, attester and arbiter roles. |
| NGO console with a Safe multisig | Designed only | Scripts act for the NGO. |
| Auditor accounts with access to the evidence | Designed only | The API serves the audit bundle to participants, the NGO and the arbiter. |
| Metadata protection in high-risk areas | Designed only | The relayer submits each link at once. |

### Effort split

Percentages describe implementation effort, must total **100%**, and have no ideal distribution.

| Dimension | Effort | Work implemented |
| --- | ---: | --- |
| UX | 40% | Android app: sign-in, auctions, guided handover, review, custody and history screens; NGO dashboard |
| Real-world connection | 30% | API: sessions, QR and GPS proximity, encrypted WORM evidence, manifests, notary and relayer; shared protocol library |
| Blockchain | 30% | `ProofOfAid` contract, tests, deploy and demo scripts, Sepolia deployment; event indexer and browser checks against the chain |

## 3. Demo and validation

**What the demo proves:** every custody change is accepted by both parties and the notary in a fresh session, with its evidence stored before anyone signs. A shortfall found at a handover moves the package on with a lower contents root. It freezes only that leg's money until the arbiter splits it, and the next leg is still paid. A replayed record and a changed photo are detected. The NGO follows each package in a dashboard, and its browser shows *Mismatch* when a stored manifest differs from the chain.

**Reproduce the demo:** Follow [RUNBOOK.md](RUNBOOK.md) for setup, initial state, scenario, and expected results.

**Validation evidence:**

Current totals, re-run from a fresh clone in a clean container on 2026-11-26: Forge 124, protocol 22, mobile 56, dashboard 33, API 26 unit and 100 integration (PostgreSQL and RustFS), indexer 20 unit and 5 integration, and the end-to-end run on Anvil. The dated entries below are the validation log kept during the event.

- `forge test` in `code/contracts`: 124 tests pass across 12 suites (last run on 2026-09-25).
  - [`Golden.t.sol`](../code/contracts/test/Golden.t.sol): the typehash, domain separator, digest, recovered signers and `head_0` match `packages/protocol/vectors/golden.json`.
  - [`Custody.t.sol`](../code/contracts/test/Custody.t.sol), [`Auctions.t.sol`](../code/contracts/test/Auctions.t.sol), [`Incidents.t.sol`](../code/contracts/test/Incidents.t.sol), [`Payments.t.sol`](../code/contracts/test/Payments.t.sol), [`Verification.t.sol`](../code/contracts/test/Verification.t.sol): happy paths and every abuse case that the interface NatSpec names.
  - [`Fuzz.t.sol`](../code/contracts/test/Fuzz.t.sol): a change to any record field invalidates all three signatures (256 runs).
  - [`Invariant.t.sol`](../code/contracts/test/Invariant.t.sol): `balance ≥ totalObligations`; custody changes only through valid `ACCEPTED` or `ACCEPTED_WITH_EXCEPTION` records; forged links never succeed (64 runs × 200 calls).
- Mutation check: five hand-made defects (notary check, replay check, adjacent-leg check, incident freeze, deferred payouts) each make 2–3 tests fail.
- `pnpm test` in `code/` (2026-09-25): protocol (22), mobile (56), API unit (26), indexer (20) and dashboard (33) tests, and the 124 Forge tests pass. `pnpm typecheck` passes. API integration: 100 tests; indexer integration: 5 tests.
- The whole RUNBOOK was run from a fresh clone on 2026-09-24, with new Docker volumes: every local step gives its documented result, including two e2e runs on the same chain and the release APK build.
- The RUNBOOK demo was run from a fresh Anvil. Chain state: package `DELIVERED`, 3 links, contract balance 0.
- Third Sepolia deployment (2026-09-25), contract [`0x0F39e4a8…E4E1`](https://sepolia.etherscan.io/address/0x0F39e4a8A63ba8DbC2C5252D07d7390287E2E4E1), used by the API, the indexer, the dashboard and the app: [deployment](https://sepolia.etherscan.io/tx/0xda09b8f109800dca4d9253b4630d0a6c0bd911d268cbd2e51a3cb99308d2cf41), block 11778748, and four role grants ([NGO](https://sepolia.etherscan.io/tx/0x93814462bfd4579b6c0556d1076c8626fafa0ea6819259faedb9ef7e83e0e99e), [notary](https://sepolia.etherscan.io/tx/0x9d290bfbb3904ba3621a9ad73e3572dfc920cba1197f8e9c99769e462d81420c), [identity attester](https://sepolia.etherscan.io/tx/0xd98e0a01593eeaa6545fae9cc048d1749d8fad27411450e3e4cd4532aa3ef5cc), [arbiter](https://sepolia.etherscan.io/tx/0x336752a4a401b01b2f53bfe6e137f3918bc25eefbc4ee835cc16b9292f660931)). `hasRole` read back for all four. The two-package seed, both for the demo beneficiary wallet:
  - PKG-A `0x318ca995…a3a7`: [registered](https://sepolia.etherscan.io/tx/0x8eeb69d925c876c8160615ff2efb329a96d8cee0d0e92c13983e1e42b374fe34), [pickup](https://sepolia.etherscan.io/tx/0xe2b49e51a49d4a642b9cf86652e37fcb327f835d10e0ab9f1e1d41bff58b242f), [handover X → Z](https://sepolia.etherscan.io/tx/0x843896dfd2f6d3c0111d5add1ff94856fe9874b99ef143df4ec9a1522e044b09), [delivery](https://sepolia.etherscan.io/tx/0xe34cc2e307e210116090cfa4f81fcdd58623d8d394e03242079e0e76284e52e1). Both legs paid.
  - PKG-B `0x8d4783ec…7cc9`, two boxes of eggs: [registered](https://sepolia.etherscan.io/tx/0x452d9c725ee512f8eea53ce3700a401af5f9f86b3087258b6964453aeff8b7c0), [pickup](https://sepolia.etherscan.io/tx/0xbacd1a997a590a538fc309073a943643ac0a8c01315399cc58ec1dbcaa7b5d8d), [1 of 2 at X → Z, acknowledged, leg 1 frozen](https://sepolia.etherscan.io/tx/0x7b1a48855597c24083309d93005880cdf564a96282bd4ad0ce5ae2cad373aec6). Real photos of the broken box.
  - Two phones, through MetaMask, on 2026-09-25 (package `0x0c122476…`): [pickup](https://sepolia.etherscan.io/tx/0x441e3fcc587403ef3562f7c704b7494c58dc96376fad03fcb78beb74c7388e35) from the Pixel 9 Pro (NGO warehouse) to the Redmi (carrier), and [delivery](https://sepolia.etherscan.io/tx/0x7d912d3a91b48002d185e5caeef28d833e2ed64604602a4d995818996e0af78a) from the Redmi to the Pixel signed in as the demo beneficiary. Both at `PL3` with photos; the manifests name both phone models.
- Second Sepolia deployment (2026-09-25), contract [`0x00Db7e3c…Baf6`](https://sepolia.etherscan.io/address/0x00Db7e3ce7d292b6e9A6f89964c6067601d1Baf6), with `changeBeneficiary`: [deployment](https://sepolia.etherscan.io/tx/0x890a0337c53d370ac9421400d63cff0bbc7f1e745c0458f94de1a4080666e514), block 11778297, and four role grants ([NGO](https://sepolia.etherscan.io/tx/0xcee138e508a45b0988109bc9918c82278136c01ae31924f5ae71f22d90cb8790), [notary](https://sepolia.etherscan.io/tx/0x80929b0c75992c853d64b297720c5256f011c573fc9c7be786182a4c341534dc), [identity attester](https://sepolia.etherscan.io/tx/0xfed91c876755b8a701e8f5692372fc81e8cdb06c16d5f07165613a655846cd72), [arbiter](https://sepolia.etherscan.io/tx/0x7d8b1fd945eb00421ff2a0ec5dcb8f71327af96c8836f157bde48fc48d71c2b6)). `hasRole` read back for all four. Its first seed stays on it.
- First Sepolia deployment and smoke test (2026-09-24), contract [`0xdff7315b…4d6d`](https://sepolia.etherscan.io/address/0xdff7315bd5dbBAA8dE90491467F5B7cBf15a4d6d):
  - Deployment transaction [`0x4fa973e2…2134`](https://sepolia.etherscan.io/tx/0x4fa973e2160ff363b475f13d803caa20df9a30df13a710b5279e56d50b172134), block 11773060, plus four role grants.
  - Smoke test: auction, bid, closure, and two three-signature handovers ([pickup](https://sepolia.etherscan.io/tx/0x3dfa0dd387ecb23bb908a3795bb0a61098fbf5cc6b081dd9db06b2fdc98ec602), [delivery](https://sepolia.etherscan.io/tx/0xb4a63b972a06e25c18b3dd914a59c22c6f8612b702561ccf9a2d149a956dc386)). All 7 transactions succeeded.
  - State read back with `cast`: package `DELIVERED`, 2 links, held by the beneficiary account; job `COMPLETED`; contract balance and obligations 0.
  - Notary rotation to its own account: [grant](https://sepolia.etherscan.io/tx/0xbbdd7bb9c8567e0661ebf5e91384e2868fbb44ceb7fece3cfe6b74d06372bb2f) and [revoke](https://sepolia.etherscan.io/tx/0x9903a681af9ad61ce20a46b84a63feba8cad90ba3ddb480e8dcc505852682eee); `hasRole` read back. A second smoke test with the new notary passed ([pickup](https://sepolia.etherscan.io/tx/0x9759a44b8bd4d2b528e3c21a0dec4384977cd34188299a13c45fa3903d2ec1cb), [delivery](https://sepolia.etherscan.io/tx/0x019385b6a2c2de8023c0d170c317c4380f06ceced9583d32de9e1fb33c3a30a0)).
- API, from a fresh clone of the branch on 2026-09-24:
  - `pnpm -r --filter '!@poa/contracts' test`: protocol (14), mobile (31) and API unit (21) tests pass. The API tests cover HTTP validation, proximity levels, envelope encryption, manifest invariants against the fixture and ten tampered copies, session counts.
  - `pnpm --filter @poa/api test:integration`: 82 tests pass against PostgreSQL 18 and RustFS 1.0, with an in-memory stand-in for the contract. They cover the abuse cases: replayed sign-in messages, foreign devices, reused nonces, expired sessions, hash mismatches, duplicate files, missing evidence, wrong signatures, reverts, access control and the append-only triggers.
  - [`object-lock.test.ts`](../code/apps/api/test/integration/object-lock.test.ts): RustFS refuses to delete a version under `GOVERNANCE` retention without the bypass header (`AccessDenied`, 403). In a manual control run, the same delete of an unlocked version succeeded.
  - `pnpm --filter @poa/api e2e`: the 9 steps of the RUNBOOK pass on the real contract, on a fresh Anvil and again on the same chain. The audit bundle rebuilds the chain from `head_0` to the on-chain head.
  - Mutation check: removing any guard of the sign-in (single use, signer, unchanged message, expiry), the device ownership rule or the one-live-session index makes the matching test fail.
- Android app, on 2026-09-24:
  - Two phones (Pixel 9 Pro, Redmi Note 12 Pro+) against the shared mock server: mutual QR by camera (`PL3` with GPS), a 4 of 5 exception, the contest, 15 of 15 review checks, both signatures and an incident report.
  - MetaMask Mobile on a phone: SIWE, the EIP-712 device certificate and the EIP-712 `TransferRecord`. MetaMask showed the `manifestHash` that the app recomputed.
  - Two phones on Sepolia with the real API: sign-in, device certificates, a bid through MetaMask, the award by the API relayer, `PL3` handover, stored photos, 15 of 15 checks and the receiver signature. The session expired before the sender signed.
  - `scripts/e2e-sepolia.ts`, the app's use cases with testnet keys, through the real API and the relayer: a clean run ([pickup](https://sepolia.etherscan.io/tx/0xec9be9e3e6df5001b3abf6f2ba74a91fe606f8fd393b97404ba50433f31f6d6b), [delivery and payout](https://sepolia.etherscan.io/tx/0x9f04dec4d16ab399d16fc058573abc416aefe1d24dd0be0382013e7c00001750)) and an exception run that disputes the leg ([pickup](https://sepolia.etherscan.io/tx/0xa6ee6bff8debf7062a9a8e33bce0c572b1b9c24c7a9f94901805cc8ca8886215), [4 of 5](https://sepolia.etherscan.io/tx/0x41cf4378a4acb3c67323f59d5ab1775edd62f1a02f7610e6db50b4a6f2972a8a)).
  - Auction outcomes (2026-09-25): `pnpm --filter mobile test` passes 43 tests. They include 10 outcome tests (leading, outbid, not won, won, a failed refund transfer, a phone without records, a lagging event read) and a lost auction against the simulated contract. `pnpm --filter mobile typecheck` and `pnpm --filter mobile bundle:android` pass.
  - NGO and warehouse views (2026-09-25): `pnpm --filter mobile test` passes 49 tests. They include who can bid, the next step of a package in the warehouse, the money of each auction, and the warehouse against the simulated contract.
  - Package names (2026-09-25): `pnpm --filter @poa/protocol test` passes 17 tests. Three check that a name is stable, that the word lists have no duplicate, and that 1000 ids give at least 995 names.
  - Release APK built from a fresh clone with the RUNBOOK commands (2026-09-24). From 2026-09-25, during the event, CI published the APK of each build of `main` as the pre-release `android-latest`; in this repository the workflow runs on demand.

- NGO dashboard and event indexer, on 2026-09-25:
  - `pnpm --filter @poa/indexer test`: 18 tests pass. Every ABI event decodes into the stored shape; a second sync adds no rows; nothing after `latest − 5` is read; a restart continues from the cursor; the fixture scenarios derive the right route, winners, payments, freezes and alerts, also for unfinished and disputed packages.
  - `pnpm --filter @poa/indexer test:integration`: 5 tests pass against PostgreSQL 18. `UPDATE`, `DELETE` and `TRUNCATE` on `chain_events` fail; a failed commit stores neither events nor cursor; a cursor of another contract is refused.
  - `pnpm --filter @poa/dashboard test`: 16 tests pass, including the plan of a new package (items, salts, chained legs, invalid input) and its resume after a reload. Leg terms are *verified* only when they hash to `termsHash`; otherwise the chain wins. The five checks pass on the real Sepolia data of PKG-B, and fail on tampered copies: a changed index field, one changed manifest byte, one changed photo bit, a hidden photo, a changed record, swapped signatures, a notary without the role, another chain id.
  - `pnpm --filter @poa/dashboard e2e`: 16 Playwright tests pass in Chromium (desktop and tablet) with a mocked MetaMask, against the running API, indexer and Sepolia. They include the rejected signature and a tampered manifest in the database that the drawer shows as *Mismatch*.
  - API: `pnpm --filter @poa/api test:integration` passes, with the tests for a list of Sign-In with Ethereum sites and for `POST /packages` and `POST /jobs` (non-NGO caller, items or beneficiary that differ from the chain, a package that moved, terms that differ from `termsHash`, a job of another NGO, a job before its package).
  - With `E2E_SEPOLIA_WRITES=1`, Playwright registered a package with one leg through the form, found it in the index with verified terms, and cancelled its auction on Sepolia.
  - Publish again, correct and withdraw (2026-09-25):
    - `pnpm --filter @poa/api test:integration`: 98 tests pass. They include 7 withdrawal tests: expired and cancelled legs, a replacement, a live auction or a winner, a package that moved, another custodian, a caller without the NGO role, a bad replacement, and no new terms after a withdrawal.
    - `pnpm --filter @poa/indexer test`: 19 tests pass, including the `exclude` filter of the list and the overview.
    - `pnpm --filter @poa/dashboard test`: 21 tests pass, including which packages can change, which auctions to cancel, which legs can be published again, and the values of a correction.
    - With `E2E_SEPOLIA_WRITES=1`, Playwright ran the whole flow on Sepolia in 6.5 minutes and 8 transactions. It registered a package, cancelled its auction, and published the leg again with verified terms. It corrected the package, which cancelled the open auction, registered the copy and linked the old package. Then it withdrew the copy.
    - `E2E_SEPOLIA_WRITES=1 pnpm --filter @poa/dashboard e2e`: all 19 Playwright tests pass (desktop and tablet), including the pitch deck. The overview test accepts 2 or more bids on PKG-C, because carriers bid on it after the seed.
    - On the third deployment (2026-09-25): `pnpm --filter @poa/dashboard e2e` passes 15 tests and skips 3: the opt-in write test, the auction buttons (the seed has no open auction), and the older package without evidence (the clean contract has none). The exception drawer shows the broken box of eggs, and a photo opens full size in a viewer.
  - Instant updates from receipts (2026-09-25): `pnpm --filter @poa/dashboard test` passes 33 tests. They include a merge of receipt events that equals the full index derivation, their removal once the index holds them, events of other packages, a package known only from its receipts, and the overview rows and totals after a receipt. The Sepolia write test passes in 3.1 minutes: the leg and the overview row change within seconds of each receipt.
  - Pitch (2026-09-25): `pnpm --filter @poa/dashboard test` passes 33 tests, including 5 route tests (`#/pitch`, `#/pitch/<n>`, `#/pitch/end`, `#/presenter`, the 1-minute intro budget). `pnpm e2e e2e/pitch.spec.ts --project=desktop`: 2 Playwright tests pass against the dashboard server alone. They cover keys, notes, the dissolve into the dashboard, `P` for the closing slides, and the presenter window driving the deck, and the last line and the source of the trust slide. Screenshots of every slide and of each phase of the trust slide at 1920 × 1080 reviewed. The full dashboard e2e suite was not run again after this change.
  - First seed (2026-09-25), on the first deployment `0xdff7…4d6d`, NonGovOrg account `0xd4c1…b644`:
    - PKG-A [`0x4ba1175a…24a7`](https://sepolia.etherscan.io/tx/0x28035eef9ff7cc7658e4e7081b135f8faf8bb059cada62ba806f349ef0b81dde): [pickup](https://sepolia.etherscan.io/tx/0x702ba42eae7a72ec2f0e3f7f7373a8f4dcf1b58841965b50bf916b92fcb4161c), [handover X → Z and leg 1 paid](https://sepolia.etherscan.io/tx/0x6f04f35ba81b96447031f7b29e88749c4411f2bb6297998c45e380e3f51f620f), [delivery and leg 2 paid](https://sepolia.etherscan.io/tx/0x9637ef49bddf49aa25900fc2128b0c047ce468f62c7fcb983c7c32a4dc3c8898).
    - PKG-B [`0xcf328982…998c`](https://sepolia.etherscan.io/tx/0xb8b57654989c1abd41c75c1c345d395fb8e3952b43dc09991b4f31a701ae8812): bids [0.0028 ETH](https://sepolia.etherscan.io/tx/0x7b159cb6069ab88293be128d28de08b6a27cfd8275b7c9829c3354f1ba948af7) and [0.0025 ETH](https://sepolia.etherscan.io/tx/0x5151db974b2b2f65fa6262fda0ebda50ca38613400512f1c91b0d1c992f9f5df), [pickup](https://sepolia.etherscan.io/tx/0x98baae2df73b6db9356c615d2311a725b247b2591f0956d320835eea32d0293f), [4 of 5, contested, leg 1 frozen](https://sepolia.etherscan.io/tx/0x0f5dcf98eed385f9783b165cdfea8eca4352cd0059d06da8c0746498050641a8).
    - PKG-C [`0xef3eafb4…0336`](https://sepolia.etherscan.io/tx/0xe40f2c273c6ed09a5c8289328ecced664cc87faa66dfc32428a87b63af918218): leg 1 auction with bids [0.0029 ETH](https://sepolia.etherscan.io/tx/0x719e1f3379ca16c06920aa4b419f88528b1f4bcdecea1ac7ae2e4c17e44ce34d) and [0.0026 ETH](https://sepolia.etherscan.io/tx/0x478289f2d9937be640a9595fd4a55b9d98b67e6cb46aa77ebc45ed4eade316d0).

## 4. Limitations and next step

- On Sepolia, one team account holds the admin, NGO, identity attester and arbiter roles. When the NGO is the sender, the notary signature still comes from a separate account.
- The dashboard runs locally. It shows manifests and photos only where the API holds them: the Sepolia seed's evidence is on the machine that ran the seed.
- The dashboard checks each handover against the chain. It does not check the totals: they come from the index.
- The dashboard serves one NGO and has no donor or auditor mode.
- The reference of a package registered from the form (for example PKG-D) lives in the browser that registered it. Other browsers show its short id.
- Instant updates cover only this browser's own transactions, on the package page and the overview. Bids from phones and auctions closed by the API relayer wait for the index, about one minute.
- A withdrawal is an off-chain record of the API. On-chain the package stays `IN_CUSTODY` with the NGO, and another indexer still lists it. The contract has no way to close a package; that needs a contract change and a new deployment.
- An auction closes only after its window. The contract has no early close; the demo uses a 2-minute window.
- The end-to-end script needs Anvil: it moves the chain time and uses the Anvil accounts. On Sepolia, `sepolia-demo.ts` seeds the scenario and `e2e-sepolia.ts` checks it.
- Location readings come only from presence statements. After a one-way scan only the scanner has a reading, so the level stays `PL1`: `PL2` needs the mutual QR code in practice.
- The session challenge lasts 10 minutes for the whole session, including both MetaMask signatures. A two-phone handover fits if both people are ready; a first attempt on Sepolia ran out of time.
- If the API restarts while it waits for a receipt, the session stays `SUBMITTED`.
- The notary and the relayer share one key. The evidence master key is an environment variable.
- The app reaches the API over plain HTTP: at the demo the API runs on the laptop, on the team hotspot, without a TLS certificate. The APK allows cleartext only to the demo hosts (`localhost`, `10.0.2.2`, `192.168.77.1` and the `http://` API and RPC hosts at build time); everything else must be HTTPS. A deployment needs the API behind HTTPS.
- The release APK is signed with the debug keystore of the Expo template, whose key is public: it is a demo build, not an installable release. A store release needs the team's own upload key.
- Local retention is `GOVERNANCE` for one day, so that the demo can be reset. Production needs `COMPLIANCE` and a legal retention period.
- The notary, the arbiter and the identity attester are single accounts.
- Job deadlines are informative. A silent winner or custodian keeps its leg: the contract has no `OVERDUE` path, and the arbiter cannot act on an awarded or in-progress job.
- Leg 0 or a bad bidding window reverts with the nearest interface error (`InvalidJobState`, `BiddingClosed`). The interface has no dedicated errors for these cases.
- The contract has had no external audit.
- MetaMask does not return to the app, and the app waits while it is in the background. The user returns by hand after each MetaMask step. Returning before the fingerprint prompt ends rejects the request.
- A phone keeps its device record, but the API decides: after a new API database, the first refused request asks for a new certificate.
- The API and the indexer read the chain through public RPC nodes without an API key: publicnode, with Tenderly's public gateway as fallback. If both refuse, the app shows *CHAIN_UNAVAILABLE* and the next poll succeeds.
- The mock mode has no NGO, warehouse or beneficiary persona. Check those screens on Sepolia with the NGO account and the demo beneficiary wallet.
- The dashboard's Playwright suite needs the seed data. Two tests are skipped on the clean contract: it has no open auction and no older package without evidence.
- The outbid and not-won screens were not run on a phone. On Sepolia, their event read uses `eth_getLogs` from the deployment block, and depends on the limits of the RPC provider.

**Next step:** run the auction outcome screens (outbid, not won) on phones, and show readable package names in the dashboard too.

## AI usage

| Where | How AI helped | How we validated it |
| --- | --- | --- |
| NGO dashboard, event indexer, Sepolia seed | An AI agent designed and wrote the indexer, the derivation of package states, the seed, the dashboard with ReUI and Bklit components, the browser checks, and the Playwright tests with a mocked MetaMask. | Unit tests on fixture events and on real Sepolia data with tampered copies; PostgreSQL integration tests; 14 Playwright tests against the running system; screenshots of every screen in both themes reviewed; the seed transactions read back on Etherscan. |
| Publish again, correct and withdraw a package | An AI agent designed the flows within the contract rules, and wrote the API route, the index filter, the dashboard actions and their tests. | API integration tests for each abuse case; unit tests of the rules; the whole flow on Sepolia with Playwright; screenshots of each screen reviewed. |
| Auction outcomes in the Android app | An AI agent wrote the outcome logic from the `BidPlaced` events, the event read, the Payouts list, the auction notices and their tests. | Unit tests for every outcome, a test against the simulated contract, typecheck and an Android bundle build. Not yet run on a phone. |
| NGO and warehouse views in the Android app | An AI agent wrote the role checks, the warehouse steps, the money of each auction, the chain reads and their tests, after a phone showed an `UnknownOrganization` revert. | Unit tests, a test against the simulated contract, typecheck and an Android bundle build. Not yet run on a phone. |
| Readable package names | An AI agent wrote `packageName`, its word lists and tests, and put the name on every screen of the app. | Protocol tests for stability and collisions, typecheck and an Android bundle build. |
| Pitch deck (`apps/dashboard/src/pitch`) | An AI agent wrote the slides, the story and the speaker notes from `ARCHITECTURE.md` and this file, the presenter window, and their tests. | Route unit tests and 2 Playwright tests; screenshots of every slide reviewed; every claim on a slide checked against this file. The donor trust figures (67.7%, 18.3%) were read on the Give.org report page; an AI search summary with weaker figures was rejected. The team rehearses and edits the notes. |
| Two-package seed and photo viewer | An AI agent rewrote the seed around the egg story, deployed a clean contract, updated the Playwright expectations, and wrote the full-size photo viewer. | The seed ran on Sepolia; the index shows 2 packages, 1 delivered, 0.0035 ETH frozen; Playwright passes against the live data, with a screenshot of the viewer reviewed. |
| Change of beneficiary, the demo command and the app's error texts | An AI agent wrote `changeBeneficiary` with its Forge tests and the API, indexer, dashboard and app changes; `pnpm demo`; and the notices and plain error texts of the app. | 7 Forge tests for the rule and its abuse cases; API and indexer tests; the demo command started and stopped by Ctrl+C in a test harness; the error screens seen on a Pixel 9 Pro. |
| Checkpoint review and final sync (docs) | An AI agent ran the RUNBOOK from a fresh clone, restructured `ARCHITECTURE.md` to the template, and kept this file and the RUNBOOK in sync with the code. | Every local RUNBOOK step was run and its output compared with the documented result. On-chain evidence was read back from Sepolia and the index. The test counts come from a full run on 2026-09-25. The team reviewed the documents. |

We confirm that the team can explain and technically defend the submitted work.
