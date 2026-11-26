# Architecture

Complete design of Trustify, including the parts beyond the prototype.
Implementation status: [SUBMISSION.md](SUBMISSION.md).

## Vision and actors

Trustify is an Android app that turns each handover of an aid package into a signed link of a public custody chain.

A donor funds aid and gets a report back. The report is the NGO's word.
Between the warehouse and the family, goods pass through several hands, and they go missing at these handovers.
Waybills record the handovers, but they stay inside the NGO, so no donor can verify them.

With the app, sender and receiver meet at each handover. Both sign the same record, an independent notary co-signs, and a contract chains it to the previous link.
The same transaction pays the sender's leg, or freezes it if goods are missing.

What someone who does not trust the NGO can verify:

- **Anyone, from public chain data:** the custody chain of each package, the verification of each need, and every donation and payment.
- **Auditors and the arbiter:** the manifest and the photos behind each link, against the hashes on-chain.
- **Nobody, from the chain alone:** that a photo shows the truth, or that a beneficiary signed freely. Field verifiers test this on a random sample.

Principles:

1. **The claimant never verifies its own claim.** The NGO and the sender make claims. The receiver, field verifiers, the notary and the arbiter verify them.
2. **Whoever signs for goods answers for them.** So a receiver counts before it signs.
3. **Pay only on proof.** Donations wait in escrow until a signed record releases them.
4. **An incident does not stop aid.** A missing box freezes the money of one leg. The goods move on.
5. **Evidence stays private; its hashes are public.** Photos and personal data stay off-chain.

| Actor | Role | Chosen by |
| --- | --- | --- |
| Carrier | Company or individual. Bids with a stake. Receives, carries and hands over. | Reverse auction |
| NGO | Registers needs, orders goods, registers packages, opens one auction per leg. First custodian. Acts through a Safe multisig. | Identity attester |
| Beneficiary | Final receiver. Signs, or keeps a paper receipt if it has no phone. Sees its packages coming. | NGO or local partner, verified by sample |
| Platform operator | Runs the API, the notary, the relayer and the evidence store for many NGOs. | Governance |
| Arbiter | Panel of three independent members; two must agree. Splits frozen money. | Governance |
| Donor | Gives ETH to a verified need. | — |
| Supplier | Sells goods. Paid when the warehouse signs for them. | NGO |
| Field verifier | Verifies needs, deliveries without a phone and outcome samples. | Random draw (VRF) |
| Identity attester | Registers organizations, field verifiers and auditors. Verifies identity and insurance. | Governance |
| Auditor | Reads the evidence behind each link. | Identity attester |

Governance is an admin multisig. Role changes wait 48 hours and are public before they apply. An organization with a role in a need holds no other role in it.

## End-to-end flow

Someone other than its author verifies each claim. Steps 4–7 and the history of step 9 are the custody chain.
The steps follow the stages of the brief: Need and Verification (1), Funding (2–3), Delivery (4–7), Outcome (8), Transparent history (9).

| # | Step | Claimed by | Evidence (off-chain) | Verified by | On-chain |
| ---: | --- | --- | --- | --- | --- |
| 1 | Need | NGO or local partner | Needs assessment, household list | A field verifier, drawn at random, visits the area and a sample of households. | Need, target, attestation |
| 2 | Funding | Donors | — | The contract takes donations only for a verified need. | Donations in the need's escrow |
| 3 | Purchase | NGO and supplier | Goods received note, count, photos | The warehouse counts and signs. The first carrier counts again at pickup. | Order, payment to the supplier |
| 4 | Auction | NGO | Leg terms: route, dates, stake | The contract: eligible bidders, exact stake, lower bids only. | Package, one job per leg, bids |
| 5 | Handover | Sender and receiver | Photos, count, proximity, manifest | The receiver counts. The notary checks the session. The contract checks three signatures and the chain. | Link; the sender's leg is paid |
| 6 | Incident | Receiver or custodian | Photos, count, the sender's position | The arbiter | Link; the leg's money freezes |
| 7 | Delivery | Last carrier and beneficiary | Signature, or paper receipt code | The beneficiary. Without a phone: two field verifiers, commit-reveal. | `DELIVERED`; the last leg is paid |
| 8 | Outcome | NGO | Visit report | A field verifier, drawn at random, visits 10% of deliveries after 30 days. | Verdict per sampled package |
| 9 | Transparent history | — | Audit bundle | Anyone, from the contract events. Auditors, with the evidence. | All of the above, as events |

### Handover (steps 5–7)

```mermaid
sequenceDiagram
  participant S as Sender phone
  participant R as Receiver phone
  participant API
  participant N as Notary and relayer
  participant C as ProofOfAid contract

  S->>API: Open a session (single-use challenge, 10 min)
  Note over S,R: Scan each other's QR code. Take photos.
  S->>API: Presence and photos, signed with the device key
  R->>API: Presence and photos, signed with the device key
  Note over API: Proximity level. Photos encrypted and stored before any signature.
  R->>API: Count and decision
  API-->>S: Manifest and TransferRecord
  API-->>R: Manifest and TransferRecord
  S->>API: EIP-712 signature (MetaMask)
  R->>API: EIP-712 signature (MetaMask)
  API->>N: Checked session
  N->>C: recordTransfer with three signatures
  Note over C: New head. Pay or freeze the leg.
```

The notary certifies the process: a fresh session, both phones present, evidence stored first. It does not see the goods.
The relayer pays the gas, so custodians need no crypto for a handover.

Proximity levels: `PL1` is a one-way QR scan. `PL2` is a mutual QR scan, or a one-way scan with consistent locations. `PL3` is NFC, or a mutual scan with consistent locations. The receiver can decide only from `PL2`.
Locations are consistent when both readings are real, taken within 60 s of the scan, accurate to 50 m, and at most 100 m apart.

One EIP-712 `TransferRecord` for each link: package, sequence, previous head, sender, receiver, job, outcome, contents root, manifest hash, evidence root, challenge, deadline.

| Outcome | Signers | Custody | Sender's leg |
| --- | --- | --- | --- |
| `ACCEPTED` | Sender, receiver, notary | Moves | Paid: bid + stake |
| `ACCEPTED_WITH_EXCEPTION` | Sender, receiver, notary | Moves, with the received quantities | Frozen |
| `REJECTED` | Receiver, notary | Stays | Unchanged |
| `INCIDENT_REPORTED` | Custodian, notary | Stays | Frozen at the next handover |

- **Chaining:** `head_0 = keccak256(abi.encode(packageId, contentsRoot, firstCustodian))`. Each new head is the digest of a signed record that contains the previous head. A change to an old link breaks every later link.
- **Receiver:** only the winner of the next leg, or the beneficiary on the last leg. An exception travels with the package: everyone downstream sees "1 of 2, exception on leg 1".
- **Beneficiary:** any wallet that the NGO names. Before the delivery, the NGO that registered the package can name another one, never the current custodian. A record signed by the previous wallet no longer passes.
- **Frozen money:** the arbiter splits it between the carrier and the escrow, never the NGO. No automatic slashing.
- **Evidence retention:** one month after a clean delivery, the key of each photo is deleted: the photo is gone, its hash stays on-chain. Packages with an exception, an incident or a dispute keep their evidence until the arbiter decides.

### Money

| State | Meaning | Moved by |
| --- | --- | --- |
| Donated | ETH in the need's escrow, available for orders and jobs. | A donation, after the need is verified. |
| Reserved | Locked for a purchase, a leg or a field verification. | The NGO opens the order or the job. |
| Paid | Sent to a supplier, a carrier or a field verifier. | A clean handover or a revealed verdict. |
| Frozen | Held for the arbiter. | An exception, an incident or a missed deadline. |
| Returned | Back to the escrow; to donors when the need closes. | Auction savings, dispute remainders, closure. |

The NGO receives only its declared overhead share. The platform operator receives a fixed fee set by governance.

## System diagram

```mermaid
flowchart LR
  subgraph FIELD["Phones: keys stay here"]
    APP["Android app"]
    MM["MetaMask"]
  end
  subgraph NGOSIDE["NGO: claims"]
    CON["NGO console<br/>Safe multisig"]
  end
  subgraph OPS["Platform operator: independent of the NGO"]
    API["API<br/>sessions · proximity · evidence"]
    NOT["Notary + relayer"]
    DB[("PostgreSQL")]
    ST[("Evidence store<br/>encrypted · WORM")]
  end
  subgraph CHAIN["Public chain: anyone reads"]
    POA["ProofOfAid contract<br/>escrow · custody · payouts · disputes"]
  end
  DON["Donors"]
  CHK["Field verifiers · arbiter · attester"]
  VER["Indexer · dashboard"]
  AUD["Auditors"]

  APP -->|"sign"| MM
  MM -->|"bids"| POA
  APP -->|"session · photos · signatures"| API
  API --> DB
  API --> ST
  API -->|"checked session"| NOT
  NOT -->|"recordTransfer"| POA
  CON -->|"needs · orders · packages · jobs"| POA
  DON -->|"ETH"| POA
  CHK -->|"attestations · verdicts · rulings"| POA
  VER -->|"events · check each link"| POA
  VER -->|"manifests · photos"| API
  AUD -->|"audit bundle"| API

  classDef built stroke-width:3px
  class APP,MM,API,NOT,DB,ST,POA,VER built
```

- **Thick border:** the implemented contribution: steps 4–7, the audit bundle of step 9, and the indexer and dashboard.
- Keys stay on the phones. Photos and personal data stay with the platform operator. The chain holds hashes, states and money.
- The NGO runs none of the verifications: no notary key, no evidence store, no arbiter vote, no draw.

## Components

| Component | Responsibility | Technology / approach | Why |
| --- | --- | --- | --- |
| Android app | Guides each handover. Also auctions, incidents, timeline and payouts. | Expo (React Native), TypeScript | Proof is created where the goods change hands. Most field phones run Android. |
| Wallet | Holds each person's key. Signs records and bids. | MetaMask Mobile | The platform cannot sign for anyone. That gives each signature its value. |
| Device key | Signs the photos and presence of one app installation. | P-256 in the Android Keystore, with Key Attestation | A wallet account can move to another phone. A device key cannot. |
| Protocol library | Every hash, signed format and schema. | Shared TypeScript package; golden vectors also checked in Solidity | App, API and contract cannot disagree. |
| API | Sessions, proximity, evidence intake, manifests. | Node.js, Fastify, PostgreSQL | The database enforces single use and append-only logs. |
| Notary and relayer | Check each session, co-sign, submit, pay gas. | Keys of the platform operator, in an HSM in production | A third signature from a party that gains nothing from the handover. |
| Evidence store | Keeps photos encrypted and unchangeable. | S3 API with Object Lock; one AES-256-GCM key per file | WORM with any S3 vendor. Deleting a key erases a photo. |
| `ProofOfAid` contract | Custody chain, auctions, escrow, payouts, freezes, field verification jobs, disputes, roles. | Solidity, OpenZeppelin, Foundry | The rules cannot change after deployment, and no single party can take the money. |
| Indexer and dashboard | Read the contract events into a database. Show each package, leg, handover, photo and payment to the NGO, donors and auditors. The browser checks each link against the chain. | Event indexer (Node.js, PostgreSQL); web dashboard (React, viem) | The NGO follows everything in one place. The data is public, so anyone can run their own. |

Interfaces (v0): [`IProofOfAid.sol`](../code/contracts/src/interfaces/IProofOfAid.sol); `routes` in [`api.ts`](../code/packages/protocol/src/api.ts); [`manifest.ts`](../code/packages/protocol/src/manifest.ts).

## The two interfaces

**Android app.** One app for everyone who touches a package. It reads each account's role and packages from the chain.

| Account | Sees and does |
| --- | --- |
| Carrier | Open auctions, and where each stake is: held, returned when outbid, or paid after a clean handover. The legs it won, the handovers, its payouts. |
| NGO warehouse | Each package still in the warehouse and its next step: wait for the auction, then hand over to the winner. |
| Beneficiary | The packages coming to its wallet and where they are. It receives the last handover and signs for it. |

- A package has a readable name made from its id (two words and a number), so people can say it at a handover.
- Errors say what to do next. The technical detail stays one tap away.

**NGO dashboard.** A web page where the NGO follows every package from its warehouse to the beneficiary.

- What needs attention first (a frozen leg, an incident, an auction without bids). Then the money: in escrow, paid, frozen, returned.
- Each package as a route: one stop per custodian, one arrow per handover, and every event linked to the chain.
- Each handover opens with its counts, exception, photos and the sender's answer. The browser checks it against the chain: the record, the manifest hash, the photo hashes, the three signers and the previous head. On a mismatch, the chain wins.
- The NGO acts from the page with its own wallet: register a package and its auctions, close or cancel an auction, publish a leg again, withdraw or correct a package that has not moved, and change the beneficiary before the delivery.

Anyone can run the same index: the events are public. Manifests and photos need a sign-in, and each download enters an access log.

For many NGOs: each NGO names its warehouse accounts, and the app gets its API address from the organization at sign-in. Leg terms are public, so a household appears only as its neighbourhood; the winner of the last leg gets the exact door after the award.

## Decisions and trade-offs

| Decision | Choice and rationale | Trade-off / alternative |
| --- | --- | --- |
| Where proof is created | A guided session at the handover, where the goods change hands. | Each participant needs an Android phone and a wallet. No coverage, no handover; an offline mode would weaken freshness. |
| Trust | Separation of duties: the NGO claims; independent organizations verify. | More parties to recruit and pay. The platform operator becomes a trusted party. |
| On/off-chain | Hashes, states and money on-chain. People and files off-chain, one key per file. | The chain proves integrity, not truth. IPFS cannot erase personal data. |
| Wallet | MetaMask: self-custody, so the platform cannot sign for anyone. | Onboarding friction. Passkey smart accounts remove the seed phrase, but need ERC-1271 and a recovery design. |
| Carrier selection | Open reverse auction per leg: one transaction per bid. | Price only. Alternatives: sealed bids (two transactions per bidder); scoring on the public track record. |
| Funding | Escrow per need. Money leaves only against a signed record, or returns to donors. | The NGO has no flexibility beyond its overhead share. Donations sent to the NGO cannot be followed. |
| Currency | ETH: no issuer can freeze a payment, and one asset covers escrow, stakes and gas. | The price moves between donation and payment. A stablecoin removes that, but its issuer can freeze any address. |
| Dashboard data | An index of the contract events. The browser checks each handover against the chain. The contract cannot list the packages of one NGO or sum its payments, and the photos are off-chain. | The index can lag or be wrong; the browser check covers handovers, not totals. Direct chain reads need no server, but are slow and show no photos. |
| Network | Arbitrum One: the relayer pays every handover, so fees must be cents. | Centralized sequencer; public metadata. Ethereum mainnet costs dollars per handover; a private chain allows no public verification. |

Assumptions: registered organizations are legally accountable; phones run the genuine app, which Key Attestation checks; field verifiers can reach the sampled households.

### Threats

| Attack | Defense |
| --- | --- |
| One party fakes a handover | Both custodians and the notary must sign. |
| Replay, or a photo edited later | Single-use challenge, `seq`, `prevHead`; hash on-chain and WORM storage. |
| A carrier hands the package to itself | No organization holds two adjacent legs. |
| The winner never picks up | `OVERDUE` after the deadline; the stake freezes; the leg is auctioned again. |
| The NGO blocks a handover or a payment | The notary is not the NGO's. Anyone can relay a signed record. |
| The NGO diverts donations | Money leaves the escrow only against signed records. |
| The NGO and a supplier fake a purchase | The order is public. The first carrier counts what leaves the warehouse. |
| The NGO invents a need or ghost beneficiaries | Random field verifiers verify the need and 10% of deliveries. |
| A beneficiary signs under pressure | A field verifier visits later and asks the household alone. |
| Tracking of aid shipments | In high-risk areas: pseudonymous ids, a new account per job, delayed submission. |

Residual risks:

- Two custodians who collude in person pass every handover check. The next count and the field samples limit the damage.
- Photos can be staged, and a video relay of QR codes can fake presence.
- Sampling finds systematic fraud, not every loss: 20 ghost deliveries escape a 10% sample with 12% probability.
- The platform operator is the only notary. A threshold of independent notaries removes that dependency.
