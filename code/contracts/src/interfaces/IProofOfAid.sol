// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IProofOfAid — interface contract v0
/// @notice Boundary between the smart contract and its clients: API (notary, relayer),
///         mobile app (bids through MetaMask) and the independent verifier.
///         Design: team-10/docs/ARCHITECTURE.md. Shared encodings: packages/protocol.
/// @dev Roles are OpenZeppelin AccessControl roles:
///      NGO_ROLE = keccak256("NGO_ROLE"), NOTARY_ROLE = keccak256("NOTARY_ROLE"),
///      IDENTITY_ATTESTER_ROLE = keccak256("IDENTITY_ATTESTER_ROLE"),
///      ARBITER_ROLE = keccak256("ARBITER_ROLE").
///      EIP-712 domain: name "ProofOfAid", version "1", chainId, verifyingContract = this.
///      TransferRecord type string (the typehash is its keccak256):
///      "TransferRecord(bytes32 packageId,uint64 seq,bytes32 prevHead,address from,address to,bytes32 jobId,uint8 outcome,bytes32 contentsRoot,bytes32 manifestHash,bytes32 evidenceRoot,bytes32 challenge,uint64 deadline)"
///      Signatures are 65-byte ECDSA (r, s, v) from EOAs. ERC-1271 is not supported in v0.
///      All amounts are native ETH in wei. The contract never slashes automatically.
interface IProofOfAid {
    // ─────────────────────────────────────────────────────────────── Enums

    enum OrgKind {
        NONE,
        NGO,
        COMPANY,
        INDIVIDUAL
    }

    enum PackageState {
        NONE,
        IN_CUSTODY,
        DELIVERED,
        DELIVERED_PENDING_VERIFICATION,
        VERIFIED,
        DISPUTED,
        NOT_DELIVERED
    }

    enum JobKind {
        NONE,
        CUSTODY,
        VERIFICATION
    }

    /// @dev Custody jobs: OPEN → AWARDED → IN_PROGRESS → COMPLETED | DISPUTED | AWAITING_VERIFICATION.
    ///      Verification jobs: OPEN → AWARDED (assigned) → IN_PROGRESS (stake deposited) → COMPLETED.
    enum JobState {
        NONE,
        OPEN,
        CANCELLED,
        EXPIRED,
        AWARDED,
        ABANDONED,
        IN_PROGRESS,
        AWAITING_VERIFICATION,
        COMPLETED,
        DISPUTED,
        OVERDUE,
        RESOLVED
    }

    /// @dev Stored as uint8 in TransferRecord.outcome.
    enum Outcome {
        NONE,
        ACCEPTED,
        REJECTED,
        ACCEPTED_WITH_EXCEPTION,
        INCIDENT_REPORTED
    }

    enum Verdict {
        NONE,
        CONFIRMED,
        NOT_CONFIRMED
    }

    // ───────────────────────────────────────────────────────────── Structs

    /// @notice The record that sender, receiver and notary sign (EIP-712).
    /// @dev Field order and types must match the type string in the contract header.
    struct TransferRecord {
        bytes32 packageId;
        uint64 seq; // position in the chain: current seq + 1
        bytes32 prevHead; // current head of the package
        address from; // current custodian
        address to; // receiver; == from for INCIDENT_REPORTED; 0 for a delivery without a phone
        bytes32 jobId; // custody job the receiver starts; 0 for the beneficiary and for incident reports
        uint8 outcome; // Outcome
        bytes32 contentsRoot; // items and quantities the custodian answers for after this link
        bytes32 manifestHash; // keccak256 of the canonical manifest
        bytes32 evidenceRoot; // Merkle root of the evidence items; 0 when there is no evidence
        bytes32 challenge; // single-use challenge issued by the API
        uint64 deadline; // unix seconds; latest block.timestamp to record the link
    }

    struct PackageView {
        address custodian;
        uint64 seq;
        PackageState state;
        bytes32 head;
        bytes32 contentsRoot;
        address beneficiary; // 0 when the beneficiary has no phone
        bytes32 receiptCommitment; // keccak256(abi.encode(receiptToken, packageId)); 0 with a phone
        bytes32 activeJobId; // custody job in progress; 0 when the NGO holds the package
        bytes32[2] verificationJobIds;
    }

    struct JobView {
        bytes32 packageId;
        JobKind kind;
        JobState state;
        uint16 leg; // custody jobs: position of the leg in the route (1..n); 0 for verification
        address ngo; // creator; receives refunds and unassigned dispute amounts
        bytes32 termsHash; // keccak256 of the canonical terms (route, type, conditions)
        uint256 budget; // custody: maximum reward in escrow; verification: fixed reward
        uint256 requiredStake;
        uint64 biddingEnds; // unix seconds; 0 for verification jobs
        uint64 deadline; // unix seconds; delivery or verification deadline
        address taker; // best bidder while OPEN; winner or assigned verifier afterwards
        bytes32 takerOrg;
        uint256 reward; // best bid while OPEN; winning bid or fixed reward afterwards
        bool incidentDeclared; // an INCIDENT_REPORTED link happened during this leg
        uint256 frozenAmount; // reward and/or stake frozen for the arbiter
        bytes32 commitment; // verification jobs: committed assessment
    }

    struct OrganizationView {
        address admin;
        OrgKind kind;
        uint64 eligibleUntil; // unix seconds; identity and insurance validity
    }

    // ────────────────────────────────────────────────────────────── Events

    event OrganizationRegistered(bytes32 indexed orgId, address indexed admin, OrgKind kind, uint64 eligibleUntil);
    event MemberSet(bytes32 indexed orgId, address indexed member, bool active);
    event PackageRegistered(
        bytes32 indexed packageId,
        address indexed initialCustodian,
        bytes32 contentsRoot,
        address beneficiary,
        bytes32 receiptCommitment,
        bytes32 head
    );
    event BeneficiaryChanged(bytes32 indexed packageId, address indexed previous, address indexed beneficiary);
    event JobCreated(
        bytes32 indexed jobId,
        bytes32 indexed packageId,
        JobKind kind,
        uint16 leg,
        bytes32 termsHash,
        uint256 budget,
        uint256 requiredStake,
        uint64 biddingEnds,
        uint64 deadline
    );
    event BidPlaced(bytes32 indexed jobId, address indexed bidder, bytes32 indexed orgId, uint256 amount);
    /// @dev winner == address(0) means the auction expired without bids.
    event AuctionClosed(bytes32 indexed jobId, address indexed winner, uint256 winningBid, uint256 refundedToNgo);
    event JobCancelled(bytes32 indexed jobId, uint256 refundedToNgo);
    event JobAbandoned(bytes32 indexed jobId, address indexed taker, uint256 frozenStake);
    event VerifierAssigned(bytes32 indexed jobId, address indexed verifier);
    event AssignmentAccepted(bytes32 indexed jobId, address indexed verifier, uint256 stake);
    event TransferRecorded(
        bytes32 indexed packageId,
        address indexed from,
        address indexed to,
        uint64 seq,
        bytes32 head,
        bytes32 jobId,
        uint8 outcome,
        bytes32 contentsRoot,
        bytes32 manifestHash,
        bytes32 evidenceRoot,
        bytes32 challenge
    );
    event PackageStateChanged(bytes32 indexed packageId, PackageState state);
    event JobSettled(bytes32 indexed jobId, address indexed taker, uint256 reward, uint256 stake);
    event JobDisputed(bytes32 indexed jobId, bytes32 indexed packageId, uint64 seq, uint256 frozenAmount);
    event DisputeResolved(bytes32 indexed jobId, uint256 toTaker, uint256 toNgo);
    event AssessmentCommitted(bytes32 indexed jobId, address indexed verifier, bytes32 commitment);
    event AssessmentRevealed(bytes32 indexed jobId, address indexed verifier, Verdict verdict, bytes32 evidenceRoot);
    event PayoutDeferred(address indexed account, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);

    // ────────────────────────────────────────────────────────────── Errors

    error NotAuthorized();
    error InvalidAddress();
    error UnknownOrganization();
    error NotEligible();
    error UnknownPackage();
    error PackageExists();
    error PackageNotInCustody();
    error UnknownJob();
    error InvalidJobState(JobState state);
    error ZeroAmount();
    error WrongStake(uint256 expected);
    error BiddingClosed();
    error BiddingOpen();
    error BidNotLower();
    error BidAboveBudget();
    error AdjacentLegConflict();
    error JobHasBids();
    error ChallengeUsed();
    error RecordExpired();
    error WrongSequence();
    error WrongPrevHead();
    error NotCustodian();
    error InvalidOutcome();
    error UnauthorizedReceiver();
    error ContentsRootChanged();
    error BadSignature(address expected);
    error AlreadyCommitted();
    error NotCommitted();
    error RevealTooEarly();
    error BadReveal();
    error SplitExceedsFrozen();
    error NothingToWithdraw();

    // ───────────────────────────────────────────────── Identity and eligibility

    /// @notice Registers or updates an organization. A verified individual is an organization
    ///         of one member whose orgId derives from its uniqueness nullifier.
    /// @dev Only IDENTITY_ATTESTER_ROLE. `admin` becomes an active member.
    ///      `eligibleUntil` is the earliest expiry of identity and insurance.
    function registerOrganization(bytes32 orgId, address admin, OrgKind kind, uint64 eligibleUntil) external;

    /// @notice Adds or removes a member of the caller's organization.
    /// @dev Only the organization admin. A member belongs to one organization.
    function setMember(address member, bool active) external;

    // ──────────────────────────────────────────────────────────── Packages

    /// @notice Creates a package in the custody of `initialCustodian`.
    /// @dev Only NGO_ROLE. head_0 = keccak256(abi.encode(packageId, contentsRoot, initialCustodian)).
    ///      Exactly one of `beneficiary` and `receiptCommitment` is non-zero.
    function registerPackage(
        bytes32 packageId,
        bytes32 contentsRoot,
        address initialCustodian,
        address beneficiary,
        bytes32 receiptCommitment
    ) external;

    /// @notice The NGO of a package names another beneficiary wallet, before the delivery.
    /// @dev Only the NGO that registered the package, while it is IN_CUSTODY and has a phone beneficiary.
    ///      The new wallet must not be zero, the current beneficiary or the current custodian (no self-delivery).
    ///      A final record signed by the previous beneficiary then reverts with UnauthorizedReceiver.
    function changeBeneficiary(bytes32 packageId, address beneficiary) external;

    // ─────────────────────────────────────────────── Custody jobs (auctions)

    /// @notice Opens a reverse auction for one leg. `msg.value` is the budget (maximum reward).
    /// @dev Only NGO_ROLE. Requires biddingEnds > now and deadline > biddingEnds.
    function createJob(
        bytes32 packageId,
        uint16 leg,
        bytes32 termsHash,
        uint256 requiredStake,
        uint64 biddingEnds,
        uint64 deadline
    ) external payable returns (bytes32 jobId);

    /// @notice Places a bid lower than the current best. `msg.value` must equal the required stake.
    /// @dev Caller: member of an eligible organization (eligibleUntil > now).
    ///      Requires 0 < amount <= budget, amount < best bid, now < biddingEnds.
    ///      Reverts with AdjacentLegConflict if the caller's organization holds the best bid,
    ///      the award or the custody of leg - 1 or leg + 1 of the same package.
    ///      Refunds the stake of the outbid bidder (deferred payout if the transfer fails).
    function placeBid(bytes32 jobId, uint256 amount) external payable;

    /// @notice Closes an auction after biddingEnds. Anyone can call.
    /// @dev With bids: AWARDED, reward = best bid, budget - reward refunded to the NGO.
    ///      Without bids: EXPIRED, budget refunded.
    function closeAuction(bytes32 jobId) external;

    /// @notice Cancels an auction without bids and refunds the budget. Only the job's NGO.
    function cancelJob(bytes32 jobId) external;

    /// @notice The winner renounces before pickup: reward back to the NGO, stake frozen for the arbiter.
    function renounceJob(bytes32 jobId) external;

    // ─────────────────────────────────────────────────── Custody transfers

    /// @notice Records one link of the custody chain. Anyone can relay; the signatures carry the authority.
    /// @dev Common checks: package IN_CUSTODY; now <= deadline; challenge unused; seq == current + 1;
    ///      prevHead == current head; from == custodian; notarySig from NOTARY_ROLE.
    ///      ACCEPTED: fromSig + toSig; contentsRoot unchanged.
    ///      ACCEPTED_WITH_EXCEPTION: fromSig + toSig; new contentsRoot; sender's job → DISPUTED.
    ///      REJECTED: toSig; fromSig may be empty; custody and contentsRoot stay.
    ///      INCIDENT_REPORTED: to == from; jobId == 0; fromSig; toSig empty; new contentsRoot; active job flagged.
    ///      Delivery without a phone: ACCEPTED with to == address(0); fromSig; toSig empty.
    ///      Receiver: member of the eligible winner of `jobId` (job AWARDED, not adjacent to itself),
    ///      or the package beneficiary with jobId == 0 (→ DELIVERED),
    ///      or address(0) with jobId == 0 when the package has no beneficiary (→ DELIVERED_PENDING_VERIFICATION).
    ///      Sender's active job on custody change: COMPLETED and paid (reward + stake) if clean;
    ///      DISPUTED (frozen) on exception or earlier incident; AWAITING_VERIFICATION without a phone.
    ///      Effects: challenge used; head = EIP-712 digest of `record`; seq, custodian, contentsRoot updated.
    function recordTransfer(
        TransferRecord calldata record,
        bytes calldata fromSig,
        bytes calldata toSig,
        bytes calldata notarySig
    ) external;

    // ─────────────────────────────────────────────── Verification jobs (I+)

    /// @notice Opens a verification job with a fixed reward (`msg.value`). No auction.
    /// @dev Only NGO_ROLE. Package must be DELIVERED_PENDING_VERIFICATION. At most two per package.
    function createVerificationJob(bytes32 packageId, bytes32 termsHash, uint256 requiredStake, uint64 deadline)
        external
        payable
        returns (bytes32 jobId);

    /// @notice Assigns a verification job (prototype: the NGO; design: verifiable randomness).
    /// @dev Only NGO_ROLE. The verifier's organization must be eligible, must not hold any custody leg
    ///      of the package, and must differ from the other verifier.
    function assignVerifier(bytes32 jobId, address verifier) external;

    /// @notice The assigned verifier accepts and deposits the stake (`msg.value`).
    function acceptAssignment(bytes32 jobId) external payable;

    /// @notice Stores the hidden assessment:
    ///         keccak256(abi.encode(uint8 verdict, bytes32 salt, bytes32 evidenceRoot, bytes32 jobId)).
    function commitAssessment(bytes32 jobId, bytes32 commitment) external;

    /// @notice Reveals after both verification jobs of the package have committed.
    /// @dev Pays reward + stake whatever the verdict. After both reveals: two CONFIRMED → package VERIFIED
    ///      and the custody job settles; otherwise package DISPUTED and the custody job DISPUTED.
    function revealAssessment(bytes32 jobId, Verdict verdict, bytes32 salt, bytes32 evidenceRoot) external;

    // ──────────────────────────────────────────────────────────── Disputes

    /// @notice Splits the frozen amount of a DISPUTED or ABANDONED job. Only ARBITER_ROLE.
    /// @dev Pays `toTaker` to the taker and the rest to the job's NGO. Job → RESOLVED.
    function resolveDispute(bytes32 jobId, uint256 toTaker) external;

    /// @notice Decides a DISPUTED package after contradictory assessments. Only ARBITER_ROLE.
    /// @dev deliveryConfirmed → VERIFIED; otherwise NOT_DELIVERED.
    function resolvePackageDispute(bytes32 packageId, bool deliveryConfirmed) external;

    // ───────────────────────────────────────────────────────────── Payouts

    /// @notice Sends the caller's deferred payouts.
    function withdraw() external;

    // ─────────────────────────────────────────────────────────────── Views

    function getPackage(bytes32 packageId) external view returns (PackageView memory);

    function getJob(bytes32 jobId) external view returns (JobView memory);

    function getOrganization(bytes32 orgId) external view returns (OrganizationView memory);

    function orgOf(address member) external view returns (bytes32);

    function jobOfLeg(bytes32 packageId, uint16 leg) external view returns (bytes32);

    function isChallengeUsed(bytes32 challenge) external view returns (bool);

    function claimable(address account) external view returns (uint256);

    /// @notice EIP-712 digest of a record for this contract's domain. Clients use it to cross-check.
    function hashTransferRecord(TransferRecord calldata record) external view returns (bytes32);
}
