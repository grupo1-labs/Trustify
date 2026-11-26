# Runbook

Provide the shortest reproducible path from a fresh clone to a working demo.
Start setup from the repository root. After `cd code`, run subsequent commands from `code/` unless stated otherwise.

Current scope: the `ProofOfAid` smart contract with its tests and demos, the API with its local infrastructure, the Android app, the event indexer and the NGO dashboard. For the demo, `pnpm demo` starts everything (see [Demo](#demo)).

## Requirements

| Tool | Version | Notes |
| --- | --- | --- |
| Node.js | ≥ 24 | Runs TypeScript natively: no build step. |
| pnpm | 11 | Installs OpenZeppelin and forge-std too. The contracts need no git submodules. |
| Docker with Compose v2 | any | PostgreSQL, RustFS and Anvil for the API. With Podman: `podman compose` needs `podman-compose` (`uv tool install podman-compose`) and full image names (`podman pull docker.io/library/postgres:18 docker.io/rustfs/rustfs:1.0.0`). |
| Foundry (`forge`, `anvil`, `cast`) | 1.8.3 | For the contract tests and scripts. `curl -L https://foundry.paradigm.xyz \| bash`, then `foundryup`. `foundryup` installs to `~/.foundry/bin`. Add that directory to `PATH`. |
| `jq` | any | Only for the `cast` checks of the contract demo. |

## Setup and configuration

```bash
cd code
pnpm install
cp .env.example .env
docker compose up -d --wait                  # PostgreSQL 18 and RustFS, for the API
```

| Service | Port (127.0.0.1) | Data |
| --- | --- | --- |
| `postgres` | 5432 | Volume `postgres-data` |
| `rustfs` | 9000 (S3 API), 9001 (console) | Volume `rustfs-data` |
| `anvil` (profile `local`) | 8545 | None: a new chain at each start |

- The local database and object store credentials are in `docker-compose.yml` and `.env.example`. They are for local use only.
- To reset the local state, run `docker compose down -v`. This deletes both volumes.
- **Local chain:** run `anvil` from Foundry, or `docker compose --profile local up -d --wait anvil`. Both listen on port 8545: run only one.
- **Local (Anvil):** the deploy and demo scripts need no configuration. They use the public Anvil test mnemonic (`test test … junk`). Its keys are public: never fund them on a real network.
- **Sepolia:** set `RPC_URL` and the five role keys (`DEPLOYER`, `NOTARY`, `NGO`, `ARBITER`, `IDENTITY_ATTESTER`) in `code/.env`. The smoke test also needs `DELIVERER_PRIVATE_KEY` and `BENEFICIARY_PRIVATE_KEY`. Use testnet keys only. Get the team keys from the team, never from git.

| Anvil account index | Role in the scripts |
| ---: | --- |
| 0 | Deployer, `DEFAULT_ADMIN_ROLE`, relayer in the demo |
| 1 | Notary (`NOTARY_ROLE`) |
| 2 | NGO (`NGO_ROLE`) |
| 3 | Arbiter (`ARBITER_ROLE`) |
| 4 | Identity attester (`IDENTITY_ATTESTER_ROLE`) |
| 5–8 | Demo only: warehouse, carrier X, carrier Y, beneficiary |

## Run

### Contract on a local chain

With Docker only, from `code/`:

```bash
docker compose --profile local up -d --wait   # Anvil on 127.0.0.1:8545
docker compose run --rm deploy                # runs contracts/script/Deploy.s.sol in the Foundry image
```

Or with a local Foundry: run `anvil` in terminal 1, then from `code/contracts` in terminal 2:

```bash
forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
```

**Expected result:** `ONCHAIN EXECUTION COMPLETE & SUCCESSFUL.` The script writes `deployments/31337.json` with the contract address `0x5FbDB2315678afecb367f032d93F642f64180aa3` (fresh Anvil) and the role holders.

### Sepolia

The contract is already deployed. Use this deployment; do not deploy again unless the contract changes.

| | |
| --- | --- |
| Address | `0x0F39e4a8A63ba8DbC2C5252D07d7390287E2E4E1` ([Etherscan](https://sepolia.etherscan.io/address/0x0F39e4a8A63ba8DbC2C5252D07d7390287E2E4E1)), deployed on 2026-09-25 with `changeBeneficiary` and the two-package seed. Earlier deployments keep their test data: `0xdff7315bd5dbBAA8dE90491467F5B7cBf15a4d6d` (first seed) and `0x00Db7e3ce7d292b6e9A6f89964c6067601d1Baf6`. |
| Deployment file | `code/contracts/deployments/11155111.json` (first block to scan: `11778744`) |
| Admin, NGO, identity attester, arbiter; relayer of the scripts | `0xd4c1B5f4D84CFB9c2bB9C53B33cB4C1450D8b644` (team NGO account) |
| Notary | `0x8C0A0b8f6A7bdB17e3ed214Ea9Fe9CA0396F9542` (team notary account). The API also relays with this key, so it needs Sepolia ETH for gas; `apps/mobile/scripts/sepolia-demo.ts` tops it up from the NGO account. |

Set `PROOF_OF_AID_ADDRESS` and `EXPO_PUBLIC_PROOF_OF_AID_ADDRESS` to the address.

To move the notary role to another account, run from `code/contracts` (the admin sends both transactions):

```bash
set -a && source ../.env && set +a
A=0x0F39e4a8A63ba8DbC2C5252D07d7390287E2E4E1
cast send $A "grantRole(bytes32,address)" $(cast keccak NOTARY_ROLE) <NEW_NOTARY> --private-key $DEPLOYER_PRIVATE_KEY --rpc-url "$RPC_URL"
cast send $A "revokeRole(bytes32,address)" $(cast keccak NOTARY_ROLE) <OLD_NOTARY> --private-key $DEPLOYER_PRIVATE_KEY --rpc-url "$RPC_URL"
cast call $A "hasRole(bytes32,address)(bool)" $(cast keccak NOTARY_ROLE) <NEW_NOTARY> --rpc-url "$RPC_URL"   # true
```

Then set `NOTARY_PRIVATE_KEY` in `code/.env` and update `roles.notary` in `deployments/11155111.json`. If the RPC node answers `precondition failure`, check the account nonce before you send again: the first transaction may be already mined.

To deploy a new version, from `code/contracts`:

```bash
set -a && source ../.env && set +a
forge script script/Deploy.s.sol --rpc-url "$RPC_URL"                  # dry run, writes nothing
forge script script/Deploy.s.sol --rpc-url "$RPC_URL" --broadcast --slow
```

**Expected result:** `ONCHAIN EXECUTION COMPLETE & SUCCESSFUL.` and a new `deployments/11155111.json`. Commit it. Cost on 2026-09-24: 0.0048 ETH at about 1 gwei.

### Sepolia smoke test

One leg on the deployed contract: NGO → deliverer → beneficiary. It uses a few microether: budget 0.00002 ETH, bid 0.000015 ETH, stake 0.00001 ETH. From `code/contracts`:

```bash
set -a && source ../.env && set +a
export SMOKE_ID=2          # a new value for each run: it selects a new package
forge script script/Smoke.s.sol --sig "open()" --rpc-url "$RPC_URL" --broadcast --slow
# Wait until the printed "Bidding ends at" time has passed on-chain (about 3 minutes).
forge script script/Smoke.s.sol --sig "finish()" --rpc-url "$RPC_URL" --broadcast --slow
```

**Expected result:** `Package state (2 = DELIVERED): 2 links: 2` and `Job state (8 = COMPLETED): 8`. The deliverer receives bid plus stake (0.000025 ETH) in the second handover.

### API

The API reads `code/.env`. Set these values for the local chain:

| Variable | Local value |
| --- | --- |
| `RPC_URL` | `http://127.0.0.1:8545` |
| `CHAIN_ID` | `31337` |
| `PROOF_OF_AID_ADDRESS` | `proofOfAid` from `contracts/deployments/31337.json` |
| `NOTARY_PRIVATE_KEY` | Anvil account 1: `0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d` (public test key) |
| `EVIDENCE_MASTER_KEY` | Output of `openssl rand -base64 32` |

`DATABASE_URL` and the `S3_*` values of `.env.example` match `docker-compose.yml`.
On Sepolia, use the public `RPC_URL` of `.env.example`, `CHAIN_ID=11155111`, the address of `deployments/11155111.json` and the testnet notary key.

One RPC node can refuse requests with HTTP 429 (rate limit). Set `RPC_FALLBACK_URL` to a second node: the API and the indexer send it each request that `RPC_URL` refuses or drops. A revert is not sent again. The defaults need no API key: `RPC_URL=https://ethereum-sepolia-rpc.publicnode.com` and `RPC_FALLBACK_URL=https://gateway.tenderly.co/public/sepolia`. Tenderly's public gateway answers few parallel requests, so keep it as the fallback.

```bash
pnpm --filter @poa/api start
curl http://localhost:3000/health
```

**Expected result:** `{"ok":true,"chainId":31337,"contract":"0x…","serverTime":…}`. The API applies its database migrations and creates the `evidence` bucket with Object Lock at startup. Phones reach it on port 3000 (`adb reverse tcp:3000 tcp:3000`, or the LAN address of the laptop).

### Event indexer

The indexer copies the contract events into the `indexer` schema of the API database. It needs `RPC_URL`, `CHAIN_ID`, `PROOF_OF_AID_ADDRESS` and `DATABASE_URL` in `code/.env`. From `code/`:

```bash
docker compose up -d --wait            # PostgreSQL
pnpm --filter @poa/indexer start       # port 3100; first sync from block 11778744 takes about 30 s
curl http://127.0.0.1:3100/status
```

**Expected result:** `{"chainId":11155111,…,"syncedBlock":…,"syncedAt":…,"confirmations":5,"events":…}`. `syncedAt` is less than 1 minute old. The indexer polls every 15 s and stays 5 blocks behind the chain head.

Read routes (public, no sign-in): `GET /status`, `GET /packages?ngo=&state=&from=&to=`, `GET /packages/:id`, `GET /overview?ngo=&from=&to=`. `INDEXER_CONFIRMATIONS` (default 5) sets the blocks behind the head; a lower value shows new events sooner in a demo.

### NGO dashboard

Start the API (Sepolia values of `code/.env`) and the indexer first. From `code/`:

```bash
pnpm --filter @poa/api start
pnpm --filter @poa/indexer start
pnpm --filter @poa/dashboard dev       # http://localhost:5173
```

- The Vite server proxies `/api` to the API (port 3000) and `/indexer` to the indexer (port 3100). The page, the API and the indexer share one origin: no CORS setup is needed.
- Sign-In with Ethereum: list the page host after the app's site (`SIWE_DOMAIN=trustify.app,localhost:5173`, as in `.env.example`). Otherwise MetaMask shows a domain warning.
- The browser checks read Sepolia through a public RPC (`https://ethereum-sepolia-rpc.publicnode.com`). Set `VITE_RPC_URL` to use another one.
- To sign in, MetaMask needs the NGO account `0xd4c1…b644`. Signing in is only needed for manifests and photos.

### Sepolia seed of the dashboard

`apps/indexer/scripts/seed-sepolia.ts` creates two packages of NonGovOrg through the real API and relayer, both for the demo beneficiary wallet (`0xD566…a659`). The API must run on Sepolia. The key of that wallet signs the delivery of PKG-A: pass it in the environment only. From `code/apps/indexer`:

```bash
DEMO_BENEFICIARY_PRIVATE_KEY=0x… node --env-file=../../.env scripts/seed-sepolia.ts
```

| Package | Scenario | Dashboard state |
| --- | --- | --- |
| PKG-A | Two legs, carriers X then Z. Pickup, X → Z, delivery to the beneficiary. All clean. Placeholder photos. | Delivered. Both legs paid. |
| PKG-B | Two boxes of eggs. Pickup clean. At X → Z one box is broken: Z accepts 1 of 2 (damage) and X acknowledges. Z carries the rest to the beneficiary. Real photos from `scripts/seed-photos/`. | In transit, last leg. Leg 1 frozen. |

- **Expected result:** `Seed complete.` and the two package ids. The run takes about 8 minutes: the auctions last 4 minutes.
- The script creates carriers X and Z and a rival, and writes their keys to `code/.env.seed`. Git ignores that file. It also registers the carriers of the team phones (`DELIVERER_PRIVATE_KEY` and `BENEFICIARY_PRIVATE_KEY` of `code/.env`), so that they can bid live; it gives them no package.
- It funds the new accounts and the relayer from the NGO account. It checks each balance first.
- It writes the public labels to `apps/dashboard/src/data/labels.json`, and its progress to `.scratch/seed-sepolia.json` at the repository root.
- A new run skips every finished step. It reads the chain for that.
- The seed of 2026-09-25 is on Sepolia. Its manifests and photos are in the local API database and RustFS of the machine that ran it.

## Validate

From `code/`:

```bash
pnpm test                                   # protocol, mobile, API, indexer and dashboard unit tests, and forge tests
pnpm typecheck
pnpm --filter @poa/api test:integration     # API with PostgreSQL and RustFS: needs the Docker services
pnpm --filter @poa/indexer test:integration # index store in PostgreSQL: append-only, cursor, idempotent commits
```

The dashboard end-to-end tests drive the whole NGO flow in Chromium, with a mocked MetaMask. They need the API, the indexer and the Sepolia seed (see *NGO dashboard*). From `code/apps/dashboard`:

```bash
pnpm e2e        # Playwright: desktop and tablet. Chromium at /usr/bin/chromium, or set PLAYWRIGHT_CHROMIUM.
```

**Expected result:** 15 tests pass and 3 are skipped: the Sepolia write test below, and two tests that need data the clean seed does not have (an open auction, an older package without evidence). One test changes one byte of a stored manifest, checks that the drawer shows *Mismatch*, and restores the byte.

The 2 pitch tests in `e2e/pitch.spec.ts` are not in that count. They need only the dashboard server: `pnpm e2e e2e/pitch.spec.ts --project=desktop`.

The skipped test writes to Sepolia. It registers a package with one leg and a 2-minute auction, and cancels the auction. Then it publishes the leg again, corrects the package, and withdraws the correction. It sends 8 transactions; the budgets come back. Run it on purpose:

```bash
E2E_SEPOLIA_WRITES=1 pnpm e2e -g "registers a package" --project desktop   # about 8 minutes
```

Or, from `code/contracts`:

```bash
forge test                        # 124 tests
forge test --match-path test/Golden.t.sol -vv
```

Without a local Foundry, from `code/`:

```bash
pnpm -r --filter '!@poa/contracts' test                  # the unit tests of every package
docker compose run --rm --entrypoint forge deploy test   # the 124 Forge tests in the Foundry image
```

**Expected result:** every suite passes.

- `Golden.t.sol` shows that the contract reproduces `packages/protocol/vectors/golden.json`: typehash, domain separator, digest, recovered signers and `head_0`.
- The API integration tests include a smoke test of the evidence store (`apps/api/test/integration/object-lock.test.ts`): a bucket created with Object Lock has versioning; a version under `GOVERNANCE` retention cannot be deleted without the bypass header; a new version or a delete marker leaves the original version readable by its version id.

## Demo

### The demo stack in one command

Initial state: `code/.env` filled for Sepolia, Docker running, the contract of `deployments/11155111.json` seeded. The phones are on the `PhoneHotspot` network with the app installed. From `code/`:

```bash
pnpm demo              # starts PostgreSQL and RustFS, then the API, the indexer and the dashboard; checks them
pnpm demo --detach     # the same, and returns: everything keeps running
pnpm demo status       # checks the running stack
pnpm demo stop         # stops the API, the indexer, the dashboard and the containers
pnpm demo logs api     # follows one log: api, indexer or dashboard (files in .scratch/demo/)
```

**Expected result:** each check shows ✓: the contract of `.env` equals the deployed one, the RPC answers, the containers are healthy, the API answers on the deployed contract at `localhost:3000` and at `http://192.168.77.1:3000`, the indexer is synced, the dashboard answers at `http://localhost:5173`. Then the block, the packages, the money and the attention items. Without `--detach`, the command stays open: **Ctrl+C stops the API, the indexer, the dashboard and the containers**. The containers stop with `docker compose stop`: the database, the evidence and the photos stay in their volumes. Never run `docker compose down -v`: it deletes them. A service that stops by itself shows the last lines of its log.

`pnpm demo` stops the API, the indexer and the dashboard that already run from this repository before it starts them again. It does not control the phones: `phones on` starts the hotspot, `phones api` checks each phone.

### End-to-end run through the API

The whole custody protocol on the real contract, through the HTTP API, with PostgreSQL and RustFS.
Two simulated phones per handover: software device keys, and EIP-712 signatures from Anvil test keys, as MetaMask signs them.

**Entry point:** `pnpm --filter @poa/api e2e` (`code/apps/api/scripts/e2e.ts`).

**Initial state:** from `code/`, `pnpm install`, `docker compose --profile local up -d --wait` and `docker compose run --rm deploy`. No `.env` is necessary. The script creates a new database `poa_e2e`, a new package and new auctions on each run.

| Step | Action | Expected observable result |
| ---: | --- | --- |
| 1 | Seed: the attester registers carriers X and Z, distributor D and the NGO. The warehouse operator joins the NGO; a driver joins carrier X. The NGO registers a package (5 food boxes, 2 hygiene kits) and one auction per leg (budget 0.003 ETH, stake 0.001 ETH). | `✓ 1. Seed: package 0x… with 5 food boxes and 2 hygiene kits…` |
| 2 | Carrier Z bids 0.0028 ETH on leg 1; carrier X bids 0.0025 ETH. Distributor D bids 0.002 ETH on leg 2. Anvil time passes the bidding window, and the API closes the auctions. | `✓ 2. Auctions: carrier X wins leg 1 at 0.0025 ETH; carrier Z … got its stake back.` |
| 3 | Warehouse → driver of X: session, mutual QR with location, photo, acceptance, review of the manifest, three signatures, relay. | `✓ 3. Link 1 … ACCEPTED at PL3 (location CONSISTENT)` |
| 4 | The same record and signatures are sent again. | `✓ 4. Replay: the contract refuses the same record again with ChallengeUsed.` |
| 5 | Driver of X → D: D counts 4 of 5 food boxes and records an exception with a photo. The driver contests with the label photo. | `✓ 5. … The package moves on; 0.0035 ETH of leg 1 freezes.` |
| 6 | The arbiter gives the bid to carrier X and the stake to the NGO. | `✓ 6. Arbiter: leg 1 RESOLVED…` |
| 7 | D → beneficiary: clean final delivery. | `✓ 7. … The package is DELIVERED; distributor D receives 0.003 ETH (bid + stake).` |
| 8 | The NGO exports the audit bundle. The script rebuilds the chain from `head_0`, checks each manifest and downloads each photo. | `✓ 8. Audit bundle: 3 links chain from head_0 to the on-chain head…` Files in `.scratch/e2e/` at the repository root. |
| 9 | An insider stores a new version of a photo of link 2, encrypted with its own data key. | `✗ link 2, photo …: … Tampering detected.` then `✓ 9. Tamper: … the original stays readable by version id…` |

**Expected result:** the last line is `All checks passed. Package 0x….` The script exits with code 1 at the first failed check.

**Repeat:** run the command again on the same Anvil. To start from zero, run `docker compose --profile local down`, then the initial state again.

### Mobile app on Sepolia with the local API

The Android app against the real API (PostgreSQL, RustFS, notary and relayer) and the `ProofOfAid` contract on Sepolia. No mocks.

**Requirements:** the [Requirements](#requirements), plus `adb` and two Android phones (arm64) with USB debugging and MetaMask Mobile on Sepolia. To build the APK: JDK 17 and the Android SDK (platform 36, build-tools 36.0.0, NDK 27.1.12297006, CMake 3.22.1) in `~/Android/Sdk`. The first build installs the NDK and CMake when the SDK licenses are accepted.

**Initial state:** `code/.env` filled for Sepolia, with `PROOF_OF_AID_ADDRESS`, `EVIDENCE_MASTER_KEY`, `S3_*` and the `EXPO_PUBLIC_*` values (leave `EXPO_PUBLIC_RPC_URL` empty: the app then uses the public Sepolia RPC); `docker compose up -d --wait`; and the API running on Sepolia:

```bash
pnpm --filter @poa/api start          # from code/, terminal 1
curl http://localhost:3000/health     # {"ok":true,"chainId":11155111,"contract":"0x0f39…e4e1",…}
```

**Phones on the laptop's hotspot.** At the demo, a script on the team laptop (not in this repository) ran the Wi-Fi hotspot `PhoneHotspot`. On it, the laptop is always `192.168.77.1`, so an APK built with `EXPO_PUBLIC_API_URL=http://192.168.77.1:3000` reaches the API as soon as the phone joins the hotspot. No USB cable and no `adb reverse` are needed. The API listens on `0.0.0.0:3000`.

```bash
phones on        # hotspot PhoneHotspot; prints the App API address and whether the API answers
phones api       # each phone on the hotspot (seen over adb) calls GET /health on the laptop
```

Set `SIWE_DOMAIN=trustify.app,localhost:5173` in `code/.env`: the phone app signs in for its own site, and the dashboard for its page.

**Option A: APK from CI** (no local build). The workflow [`Android APK`](../.github/workflows/android.yml) builds the release APK when it is run by hand. Each build of `main` replaces the pre-release `android-latest` with the APK and its SHA-256. It uses the Sepolia contract, the API at `http://192.168.77.1:3000` (the laptop on the hotspot), and the public Sepolia RPC unless the repository secret `EXPO_PUBLIC_RPC_URL` is set.

```bash
gh workflow run android.yml                                  # on demand
gh release download android-latest -p '*.apk*'               # the APK of the last build of main
sha256sum -c trustify-sepolia-v0.1.0-*.apk.sha256
adb -s <serial> install -r trustify-sepolia-v0.1.0-<commit>.apk
```

**Option B: build the release APK** (the JavaScript bundle and the `EXPO_PUBLIC_*` values are inside the APK; no Metro). Build again when the app code or an `EXPO_PUBLIC_*` value changes. From `code/apps/mobile`:

```bash
export JAVA_HOME=<JDK 17> ANDROID_HOME=~/Android/Sdk
set -a && . ../../.env && set +a                          # the EXPO_PUBLIC_* values go into the bundle
npx expo prebuild --platform android --no-install        # once: android/ is not versioned
(cd android && ./gradlew app:assembleRelease -PreactNativeArchitectures=arm64-v8a)
adb -s <serial> install -r android/app/build/outputs/apk/release/app-release.apk
adb -s <serial> reverse tcp:3000 tcp:3000                # each phone: the API on the laptop
```

With 16 GB of RAM or less, the native build can run out of memory: ninja starts one compiler per core. On a 14 GB laptop this build works in about 4 minutes, and a memory cap stops only the build if it goes wrong:

```bash
(cd android && systemd-run --user --scope -q -p MemoryMax=9G taskset -c 0-2 \
  ./gradlew app:assembleRelease app:createBundleReleaseJsAndAssets --rerun \
  -PreactNativeArchitectures=arm64-v8a --max-workers=2 --no-daemon \
  "-Dorg.gradle.jvmargs=-Xmx3g -XX:MaxMetaspaceSize=768m" -Pkotlin.compiler.execution.strategy=in-process)
unzip -p android/app/build/outputs/apk/release/app-release.apk assets/index.android.bundle | grep -ao 'http://192.168.77.1:3000'
```

`app:createBundleReleaseJsAndAssets --rerun` is needed after a change of an `EXPO_PUBLIC_*` value: Gradle does not see it and keeps the old bundle (`UP-TO-DATE`). The `unzip` line checks that the new API address is inside the APK.

The release build is signed with the debug keystore of the Expo template: fine for a demo, not for a store.

The APK allows cleartext HTTP only to `localhost`, `10.0.2.2`, `192.168.77.1` and the `http://` hosts of `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_RPC_URL` seen by the prebuild ([`plugins/cleartext-hosts.js`](../code/apps/mobile/plugins/cleartext-hosts.js)). For an API on another address, run the prebuild again with `--clean` after changing it.

**Option C: debug APK with Metro** (live reload). After the prebuild of option B, from `code/apps/mobile`:

```bash
(cd android && ./gradlew app:assembleDebug -PreactNativeArchitectures=arm64-v8a)
adb -s <serial> install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s <serial> reverse tcp:8081 tcp:8081 && adb -s <serial> reverse tcp:3000 tcp:3000   # each phone
pnpm start                                               # Metro; loads code/.env
```

**Seed the scenario** (every option), from `code/apps/mobile`:

```bash
node --env-file=../../.env scripts/sepolia-demo.ts --carrier <MetaMask account of phone B> --minutes 5
```

Launch the app: tap *Trustify* on the phone, or `adb -s <serial> shell monkey -p org.proofofaid.team10 -c android.intent.category.LAUNCHER 1`.

The seed tops up the relayer and the carrier from the NGO account, registers the carrier, creates a package (5 food boxes, 2 hygiene kits) in the custody of the NGO account, and one auction with a rival bid of 0.0028 ETH.
Phone A uses the NGO account (`DEPLOYER_PRIVATE_KEY`): the warehouse. Phone B uses the carrier account. The beneficiary phone uses the demo beneficiary wallet `0xD5667D8dfD5C84297E8C61B649CDcf3124dea659`: its key stays in that phone's MetaMask. The seed names it as the beneficiary (`--beneficiary` names another). Before the demo, sign phone A in again as the beneficiary for the last handover, or use a third phone.

| Step | Action | Expected observable result |
| ---: | --- | --- |
| 1 | Both phones: *Connect MetaMask and sign in*, then *Sign the certificate in MetaMask*. MetaMask opens three times: *Connect*, *Confirm* the sign-in, *Confirm* the certificate. After each one, and after the fingerprint if MetaMask asks, return to the app with the app switcher. | Auctions tab. |
| 2 | Phone B: open the auction, bid 0.0025 ETH, confirm the transaction in MetaMask. | *Your bid is pending*, then *You lead*. The rival gets its stake back. |
| 3 | Wait for the end of the bidding window. The API closes the auction within a minute. | Phone B, *My custody*: *Packages to receive*. |
| 4 | Phone A: *My custody* → *Hand over* → the winner. Phone B: *Receive a package* and scan the QR code of phone A. Phone A: scan the QR code of phone B. | Both phones: *PL2* or *PL3*. |
| 5 | Photos on both phones. Phone B counts and accepts (or records 4 of 5 as an exception; phone A contests it). | *Review and sign*: 15 of 15 checks. |
| 6 | Both phones: *Sign in MetaMask*, confirm within 60 seconds, return to the app. Finish steps 4–6 within 10 minutes: the session challenge then expires. | *Recorded on-chain*, with the Sepolia Etherscan link. |
| 7 | Phone B: *Hand over* → *Hand over to the beneficiary*. Phone A: *Receive a package*. Repeat steps 4–6. | Phone B, *Your leg*: *COMPLETED* and paid 0.0035 ETH, or *DISPUTED* with the amount frozen. *Package history*: 2 links. |

**Headless check of the same flows:** `node --env-file=../../.env scripts/e2e-sepolia.ts [--exception]` from `apps/mobile`. It runs the use cases of the screens with the testnet keys of `code/.env` instead of MetaMask, through the real API and Sepolia.
**Expected result:** `All checks passed. Package 0x….` after about 5 minutes.

**Offline mode for development:** `pnpm start:mock` simulates the API, the notary and the contract inside the app from the protocol fixtures. `pnpm start:mock-server` with `pnpm mock-server` does the same on the laptop for two phones. Both show a *MOCK* badge.

**Outbid and not won, in mock mode.** Initial state: `pnpm start:mock`, persona *carrier*, signed in. The simulated Carrier X answers a bid once with a bid 0.0001 ETH lower.

| Step | Action | Expected observable result |
| ---: | --- | --- |
| 1 | *Auctions* → *NGO warehouse A → Shelter C*. Bid 0.002 ETH. | *Your bid is pending*, then *You lead*: the stake of 0.001 ETH is held. |
| 2 | Wait about 40 seconds. | *Outbid · stake returned*, with the line *Stake 0.001 ETH returned in 0x…*. *Bids on this auction* lists 3 bids. The *Payouts* tab icon shows *1*. |
| 3 | Do not bid again. Wait until the bidding window ends (5 minutes after sign-in). | *You did not win this leg*: winning bid 0.0019 ETH, your best bid 0.002 ETH, stake returned. |
| 4 | Open *Payouts*. | *Returned stakes: outbid or not won* lists the leg with *Not won · stake returned*. The tab icon count goes away. |

On Sepolia, the same screens read the `BidPlaced` and `PayoutDeferred` events through `EXPO_PUBLIC_RPC_URL`.

**NGO and warehouse view, on Sepolia.** Initial state: phone A is signed in with the NGO account, and the seed ran.

| Step | Action | Expected observable result |
| ---: | --- | --- |
| 1 | Phone A: *Auctions*. | *NGO accounts do not bid*. The auctions of this NGO show *Your auction*. The auction screen has no bid form. |
| 2 | Phone A: *My custody*. | *In your warehouse* lists the seeded package by its name (two words and a number): *Auction open*, with the best bid and the end time. |
| 3 | After the API closes the auction. | *Hand over now*: the winner and the winning bid, and the button *Hand over to the winner*. |
| 4 | Phone A: *Payouts*. | *Your auctions: where the budget is*: in escrow, paid, frozen and returned, then one line per auction. |
| 5 | Beneficiary phone (demo beneficiary wallet): *Auctions*, then *My custody*. | *Beneficiaries do not bid*. *Coming to you* lists the package: *At the warehouse*, then *On the way*, then *Last leg: coming to you*. |
| 6 | Carrier phone, on the last leg: *My custody* → *Hand over*. | *Final delivery* with the beneficiary's short wallet. On an earlier leg the screen shows only the winner of the next leg. |

### NGO dashboard

Initial state: the API, the indexer and the dashboard run (*Run*). The Sepolia seed ran. MetaMask holds the NGO account.

| Step | Action | Expected observable result |
| ---: | --- | --- |
| 1 | Open `http://localhost:5173`. | Header: *Sepolia · synced N s ago*. *Needs your attention*: PKG-B, handover #2 accepted with exception, 0.0035 ETH frozen. Then totals, the money ring and the packages. |
| 2 | *Registered* → type the seed date (for example `25/09/2026`) → *Apply*. | Only PKG-A and PKG-B remain. Totals: 2 packages. |
| 3 | Open PKG-B. | Route: NonGovOrg → Rápidos Costa del Sol (leg 1, frozen) → Transportes Sur (has the package) → beneficiary. Activity: registration, two auctions, both bids of leg 1, the award, the pickup, handover #2, leg 1 frozen. Each item links to Etherscan. |
| 4 | Select the leg 1 stop of the route. | NonGovOrg warehouse, Málaga → Puerto Seco de Antequera. Bids 0.0028 ETH (Logística Axarquía) and 0.0025 ETH (winner). 0.0035 ETH frozen. After sign-in: *The terms match the hash on-chain*. |
| 5 | *Sign in*, confirm in MetaMask. | The header shows NonGovOrg. *Contents now*: 1 of 2 boxes of eggs. |
| 6 | Activity → handover #2 → *Open*. | Drawer: 2 declared, 1 received; *Damaged: One box of eggs arrived broken*; the sender acknowledges. Two photos of the broken box, each *hash matches*. Click a photo: it opens full size over the drawer; the arrows move between photos, Escape closes it. The five checks turn *Verified*. |
| 7 | Tamper: change one byte of the stored manifest (command below). Reload and open handover #2. | *Manifest matches the on-chain hash*: *Mismatch*. Banner: *The chain wins*. |
| 8 | Restore the byte (command below). Reload. | All five checks *Verified* again. |
| 9 | Theme button in the header. | Dark and light themes. The choice stays after a reload. |
| 10 | Overview → *New package*. Keep the defaults: 6 food boxes and 2 hygiene kits, NonGovOrg warehouse → Puerto Seco de Antequera → Hospital de Antequera, beneficiary wallet `0xd566…a659` (the demo phone; type any other wallet or pick a labelled one), 2-minute window. *Register and publish the auctions*. Confirm 3 transactions in MetaMask. | Each step turns green, with its Etherscan link. Escrow: 0.006 ETH. *Open PKG-D*. |
| 11 | *Open PKG-D*. | The package page appears at once: *Auction*, with *Confirming N events* until the index confirms them (about one minute). Each leg shows its places, their addresses and a map link, and *The terms match the hash on-chain*. |
| 12 | When the 2-minute window ends. | The API closes the auction within a minute. Or: leg → *Close auction and award*: the leg shows the winner within seconds of the receipt, on the package page and the overview. Without bids: *Cancel auction* returns the budget. |
| 13 | After an auction expires without bids, or after *Cancel auction*. | The alert *Leg N auction expired without bids* and the leg show *Publish leg N again*. |
| 14 | *Publish leg N again* → keep or change the budget, stake and window → *Publish*. Confirm 1 transaction. | Within seconds of the receipt, the leg shows the new auction with the same verified terms. |
| 15 | Package page of a package without bids → *Correct*. Change an item → *Register the correction*. Confirm the transactions. | The form opens with the old values. Steps: cancel the open auctions, register the corrected package, *Withdraw the old package*. The old page shows *Replaced by …* and a link. |
| 16 | Package page → *Withdraw* → *Withdraw PKG-…*. | Its open auctions are cancelled. The page shows *Withdrawn by the NGO*. The overview hides it; *Show withdrawn (N)* lists it again. |
| 17 | Package page of a package in custody → *Beneficiary* → type another wallet → *Change the beneficiary*. Confirm 1 transaction. | *Beneficiary changed to 0x…*, with its Etherscan link. After about one minute the activity shows *Beneficiary changed* and the route ends at the new wallet. The beneficiary phone of the new wallet shows the package in *Coming to you*. |

Tamper and restore, from `code/`:

```bash
PKG_B=$(node -p "Object.entries(require('./apps/dashboard/src/data/labels.json').packages).find(([,l])=>l.name==='PKG-B')[0]")
docker exec proof-of-aid-postgres-1 psql -U poa -d poa -c "update sessions set manifest = jsonb_set(manifest, '{manifest,exception,description}', to_jsonb((manifest #>> '{manifest,exception,description}') || '!')) where package_id = '$PKG_B' and (manifest->'record'->>'seq')::int = 2"
# restore:
docker exec proof-of-aid-postgres-1 psql -U poa -d poa -c "update sessions set manifest = jsonb_set(manifest, '{manifest,exception,description}', to_jsonb(left(manifest #>> '{manifest,exception,description}', -1))) where package_id = '$PKG_B' and (manifest->'record'->>'seq')::int = 2"
```

### Pitch: slides, live demo, closing slides

The 5-minute pitch runs inside the dashboard: 1 minute of slides, 4 minutes of live demo, then the closing slides.
The slides read no data. The live part needs the *NGO dashboard* and *Mobile app on Sepolia* initial states.

| Step | Action | Expected observable result |
| ---: | --- | --- |
| 1 | Open `http://localhost:5173/#/pitch`. Press `S`. | The slides open over the dashboard. A presenter window opens: *Connected to the deck window*. |
| 2 | Move the presenter window to the laptop screen. Share only the deck window. Press `F` in the deck. | The deck fills the screen. The presenter window shows the notes of slide 1 and the checklist *Before the pitch*. |
| 3 | Press `→` (or a clicker, or *Next* in the presenter window) through slides 1–5. | The pitch clock starts at the first `→`. Each slide animates in. Slide 5: *Let’s move a package.* |
| 4 | Press `→` on slide 5. | The deck dissolves into the live dashboard. The presenter window shows the proposed demo beats, with the current beat marked. |
| 5 | Run the live demo on the dashboard and the phones. | See *NGO dashboard* and *Mobile app on Sepolia*. |
| 6 | Press `P` on the dashboard. | The closing slides open: *Verify without trusting the NGO.*, then *Built in depth.* |

- Other keys in the deck: `←` back, `N` notes over the slide, `R` reset the clock, `Esc` dashboard.
- Addresses: `#/pitch/<n>` opens slide *n*; `#/pitch/end` opens the closing slides; `#/presenter` opens the presenter window.
- The deck window and the presenter window must run in the same browser profile: they talk through a `BroadcastChannel`.
- The demo beats and their times are a proposal in `apps/dashboard/src/pitch/script.ts`. Adjust them after the rehearsal.

### Contract-only demo

A two-leg route. At the second handover, the receiver counts 4 of 5 boxes and records an exception. The package keeps moving, and the leg 1 payout freezes until the arbiter decides.

**Entry point:** `script/Demo.s.sol`, in two stages.

**Initial state:** Anvil is running, and `Deploy.s.sol` has run on it (see [Run](#run)). Run the commands from `code/contracts`.

```bash
RPC=http://127.0.0.1:8545
forge script script/Demo.s.sol --sig "open()" --rpc-url $RPC --broadcast
cast rpc evm_increaseTime 120 --rpc-url $RPC && cast rpc evm_mine --rpc-url $RPC
forge script script/Demo.s.sol --sig "finish()" --rpc-url $RPC --broadcast
```

| Step | Action | Expected observable result |
| ---: | --- | --- |
| 1 | `open()`: the attester registers carriers X and Y. The NGO registers the package (5 boxes) and publishes two auctions (budget 0.003 ETH, stake 0.001 ETH). X bids 0.0025 ETH on leg 1. Y bids 0.002 ETH on leg 2. | The script prints the package id and both best bids. |
| 2 | Advance Anvil time by 120 s. | The bidding window (60 s) closes. |
| 3 | `finish()`: the relayer closes both auctions. | `Leg 1 state: AWARDED Leg 2 state: AWARDED` |
| 4 | Warehouse → X, `ACCEPTED`. Signed by warehouse, X and notary. | `1. Carrier X holds the package. Leg 1: IN_PROGRESS` |
| 5 | X → Y, `ACCEPTED_WITH_EXCEPTION`, contents root of 4 boxes. | `Leg 1: DISPUTED`, frozen `3500000000000000` wei, paid to X `0` |
| 6 | Y → beneficiary, `ACCEPTED`. | `Leg 2: COMPLETED`, paid to Y `3000000000000000` wei (bid + stake) |
| 7 | The arbiter returns the bid to X and gives the stake to the NGO. | `Leg 1: RESOLVED`; package state `2` (`DELIVERED`), `links: 3`; contract balance `0`, obligations `0` |

The script prints from its local simulation. To read the result from the chain:

```bash
A=$(jq -r .proofOfAid deployments/31337.json)
P=$(cast keccak $(cast abi-encode "f(string,uint256)" "demo package" 1))
cast call $A "getPackage(bytes32)((address,uint64,uint8,bytes32,bytes32,address,bytes32,bytes32,bytes32[2]))" $P --rpc-url $RPC
cast balance $A --rpc-url $RPC
```

**Expected result:** state `2` and seq `3`. The custodian is the beneficiary `0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f`. The contract balance is `0`.

**Repeat:** restart Anvil and run the steps again. Or keep Anvil running and set a new package id with `DEMO_ID=2` on both demo commands.

## Dependencies and limitations

| Dependency | Real / Mock / Simulated / Manual | Setup or availability notes |
| --- | --- | --- |
| PostgreSQL 18 | Real | Docker image `postgres:18`. |
| Evidence store: RustFS 1.0.0 (S3 API) | Real | Docker image `rustfs/rustfs:1.0.0`. The smoke test checks versioning and Object Lock. Local retention mode is `GOVERNANCE`, so that the demo can be reset. |
| Anvil local chain | Real (local) | `anvil` from Foundry, or the Docker image `ghcr.io/foundry-rs/foundry:v1.8.3` with the profile `local`. Chain id 31337. |
| Ethereum Sepolia | Real (testnet) | Deployed at `0x0F39e4a8A63ba8DbC2C5252D07d7390287E2E4E1`. Needs funded team testnet keys in `code/.env`. The RPC nodes are public and need no API key. |
| Notary and relayer (contract demo) | Simulated | `Demo.s.sol` signs with the Anvil notary key and relays the transactions itself. The API is not involved. |
| Manifest, evidence and contents (contract demo) | Simulated | In `Demo.s.sol`, `manifestHash`, `evidenceRoot` and contents roots are fixed hashes. No photos, manifests or proximity checks. |
| Participant signatures (contract demo) | Real | EIP-712 signatures from Anvil test keys (`vm.sign`), checked by the contract. MetaMask is not involved. |
| Time | Manual | `evm_increaseTime` closes the bidding window on Anvil. On Sepolia, wait 60 s. |
| Phones (API e2e) | Simulated | `e2e.ts` plays both phones. Device keys are software P-256 keys; Android Keystore is not involved. |
| MetaMask (API e2e) | Simulated | Anvil test keys sign the same EIP-712 data that MetaMask signs. |
| Photos (API e2e) | Simulated | Short byte strings stand in for JPEG files. Hashing, encryption, storage and retention are real. |
| QR scans and locations (API e2e) | Simulated | The script signs presence statements with fixed coordinates near the University of Málaga. Nonces, TTLs and device signatures are real. |
| Phones (mobile app demo) | Real | Two Android phones with the release APK. Device keys are software P-256 keys in `expo-secure-store`; Android Keystore attestation is not used. |
| MetaMask (mobile app demo) | Real | MetaMask Mobile through MetaMask Connect EVM. Each wallet request times out after 60 s. |
| Phones and MetaMask (`e2e-sepolia.ts`) | Simulated | The script plays both phones with the keys of `code/.env`. API, storage, relayer and contract are real. |
| Mock modes of the app | Mock | `EXPO_PUBLIC_MOCK_API=1` or `server`: API, notary, contract and counterpart simulated from the protocol fixtures. Development only. |
| Identity and insurance attestation | Simulated | The attester account registers organizations and their eligibility. No identity or insurance check happens. |
| NonGovOrg profile (dashboard) | Simulated | Name, logo and tagline are invented. The account is the real team NGO account on Sepolia. |
| Organisation and package labels (dashboard) | Simulated | `apps/dashboard/src/data/labels.json`: invented names (Rápidos Costa del Sol, Transportes Sur, Logística Axarquía) and destinations. No name exists on-chain. |
| Photos and their metadata (Sepolia seed) | Simulated | PKG-A: PNG placeholders marked *SIMULATED PHOTO*. PKG-B: photos of a broken box of eggs, staged by the team (`apps/indexer/scripts/seed-photos/`). Device models and locations around Málaga are invented. Hashing, encryption, storage, signatures and the on-chain roots are real. |
| Phones and MetaMask (Sepolia seed) | Simulated | `seed-sepolia.ts` plays every phone with the keys of `code/.env` and `code/.env.seed`, and the demo beneficiary key from the environment, through the app's use cases. API, relayer and contract are real. |
| MetaMask (dashboard tests) | Mock | `apps/dashboard/e2e/wallet.ts`: an EIP-1193 provider in the page. The NGO key signs in the test process and never enters the page. |
| Sepolia RPC of the browser checks | Real | Public endpoint `ethereum-sepolia-rpc.publicnode.com` (CORS open). No key. |

- `Demo.s.sol` runs on Anvil only. It refuses other chains.
- The dashboard shows the manifests and photos of the seed only on the machine that ran the seed. On another machine, the drawer shows *Evidence not available*; the chain checks still run.
- `forge` must be on `PATH` for `pnpm test`.
- `adb reverse` rules drop when a phone reconnects by USB. Run them again; the app then shows `Failed to connect to localhost`.
- MetaMask Mobile does not return to the app by itself: switch back after each confirmation.
- If both phones show *Session expired* (`CHALLENGE_TTL_MS`, 10 minutes), open a new handover. The award stays valid.
