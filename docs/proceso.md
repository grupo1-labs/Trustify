# How we worked

Three people working with AI coding agents, building the parts of the system in parallel over the two days of the hackathon.

- **Prepare before the event.** Before the hackathon we studied existing aid-traceability projects and compared several ideas side by side, and chose the signed custody chain.
- **Interfaces first.** The first commits were the design ([`ARCHITECTURE.md`](ARCHITECTURE.md)), the Solidity interface ([`IProofOfAid.sol`](../code/contracts/src/interfaces/IProofOfAid.sol)) and the shared protocol package with its golden vectors ([`code/packages/protocol`](../code/packages/protocol/)). The contract, the API, the app and the dashboard were then built at the same time against them, and a test checks that the generated code still matches the interface.
- **One handoff per part.** Each part started from a short document: what already exists, what does not, the goal and how to check it. It was removed when the part was done.
- **Shared rules for the agents.** Specification first, then a failing test, then the smallest change that passes. One writer per file. Every capability labelled as implemented, simulated, designed only or out of scope, so a mock is never presented as real.
- **Checked at every level.** Forge tests for each rule and each abuse case, golden vectors shared by the contract and the TypeScript code, API integration tests against PostgreSQL and RustFS, a full end-to-end run on Anvil, Playwright on the dashboard, and handovers between two real phones on Sepolia.
- **AI use on the record.** Where AI helped and how each piece was validated is listed in [`SUBMISSION.md`](SUBMISSION.md#ai-usage).

The agent instructions, the handoffs and the organizers' brief were tools for the hackathon and are not part of this repository.
