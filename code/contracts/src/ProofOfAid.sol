// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IProofOfAid} from "./interfaces/IProofOfAid.sol";

/// @title ProofOfAid — custody chain, reverse auctions, incidents and verification
/// @notice Implements IProofOfAid v0. Design: team-10/docs/ARCHITECTURE.md.
/// @dev Error choices where the interface leaves them open:
///      - A notary signature whose signer lacks NOTARY_ROLE reverts with NotAuthorized.
///      - createJob with leg 0 or with a leg that already has a live job reverts with InvalidJobState.
///      - createJob with biddingEnds <= now or deadline <= biddingEnds reverts with BiddingClosed.
///      - A package in the wrong state for a verification action reverts with PackageNotInCustody.
///      Legs are sequential: the receiver of a handover must win leg (sender's leg + 1).
///      Cancelled, expired and abandoned jobs free their leg, so the NGO can auction it again.
///      Deadlines of jobs are informative: automatic OVERDUE transitions are out of scope.
contract ProofOfAid is IProofOfAid, EIP712, AccessControl, ReentrancyGuard {
    bytes32 public constant NGO_ROLE = keccak256("NGO_ROLE");
    bytes32 public constant NOTARY_ROLE = keccak256("NOTARY_ROLE");
    bytes32 public constant IDENTITY_ATTESTER_ROLE = keccak256("IDENTITY_ATTESTER_ROLE");
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");

    bytes32 public constant TRANSFER_RECORD_TYPEHASH = keccak256(
        "TransferRecord(bytes32 packageId,uint64 seq,bytes32 prevHead,address from,address to,bytes32 jobId,uint8 outcome,bytes32 contentsRoot,bytes32 manifestHash,bytes32 evidenceRoot,bytes32 challenge,uint64 deadline)"
    );

    /// @notice Gas forwarded with each push payout. A receiver that needs more gets a claimable amount.
    /// @dev Bounds the gas that a hostile receiver can burn inside bids, handovers and closures.
    uint256 public constant PAYOUT_GAS = 100_000;

    /// @notice Budgets in escrow + stakes held + frozen amounts + claimable amounts, in wei.
    /// @dev Invariant: address(this).balance >= totalObligations.
    uint256 public totalObligations;

    uint256 private _jobNonce;

    mapping(bytes32 orgId => OrganizationView) private _organizations;
    mapping(address member => bytes32 orgId) private _orgOf;
    mapping(bytes32 packageId => PackageView) private _packages;
    mapping(bytes32 packageId => address ngo) private _packageNgo;
    mapping(bytes32 packageId => uint16 legs) private _legCount;
    mapping(bytes32 jobId => JobView) private _jobs;
    mapping(bytes32 jobId => Verdict) private _verdicts;
    mapping(bytes32 packageId => mapping(uint16 leg => bytes32 jobId)) private _jobOfLeg;
    mapping(bytes32 challenge => bool used) private _challengeUsed;
    mapping(address account => uint256 amount) private _claimable;

    enum Receiver {
        JOB_WINNER,
        BENEFICIARY,
        NO_PHONE
    }

    constructor(address admin) EIP712("ProofOfAid", "1") {
        if (admin == address(0)) revert InvalidAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ───────────────────────────────────────────────── Identity and eligibility

    /// @inheritdoc IProofOfAid
    function registerOrganization(bytes32 orgId, address admin, OrgKind kind, uint64 eligibleUntil)
        external
        onlyRole(IDENTITY_ATTESTER_ROLE)
    {
        if (orgId == bytes32(0) || kind == OrgKind.NONE) revert UnknownOrganization();
        if (admin == address(0)) revert InvalidAddress();
        bytes32 current = _orgOf[admin];
        if (current != bytes32(0) && current != orgId) revert InvalidAddress();

        _organizations[orgId] = OrganizationView({admin: admin, kind: kind, eligibleUntil: eligibleUntil});
        emit OrganizationRegistered(orgId, admin, kind, eligibleUntil);
        if (current == bytes32(0)) {
            _orgOf[admin] = orgId;
            emit MemberSet(orgId, admin, true);
        }
    }

    /// @inheritdoc IProofOfAid
    function setMember(address member, bool active) external {
        bytes32 orgId = _orgOf[msg.sender];
        if (orgId == bytes32(0) || _organizations[orgId].admin != msg.sender) revert NotAuthorized();
        if (member == address(0)) revert InvalidAddress();
        bytes32 current = _orgOf[member];
        if (active) {
            if (current != bytes32(0) && current != orgId) revert InvalidAddress();
            _orgOf[member] = orgId;
        } else {
            if (current != orgId || member == msg.sender) revert NotAuthorized();
            delete _orgOf[member];
        }
        emit MemberSet(orgId, member, active);
    }

    // ──────────────────────────────────────────────────────────── Packages

    /// @inheritdoc IProofOfAid
    function registerPackage(
        bytes32 packageId,
        bytes32 contentsRoot,
        address initialCustodian,
        address beneficiary,
        bytes32 receiptCommitment
    ) external onlyRole(NGO_ROLE) {
        if (packageId == bytes32(0)) revert UnknownPackage();
        if (_packages[packageId].state != PackageState.NONE) revert PackageExists();
        if (initialCustodian == address(0)) revert InvalidAddress();
        if ((beneficiary == address(0)) == (receiptCommitment == bytes32(0))) revert InvalidAddress();

        bytes32 head = keccak256(abi.encode(packageId, contentsRoot, initialCustodian));
        PackageView storage p = _packages[packageId];
        p.custodian = initialCustodian;
        p.state = PackageState.IN_CUSTODY;
        p.head = head;
        p.contentsRoot = contentsRoot;
        p.beneficiary = beneficiary;
        p.receiptCommitment = receiptCommitment;
        _packageNgo[packageId] = msg.sender;

        emit PackageRegistered(packageId, initialCustodian, contentsRoot, beneficiary, receiptCommitment, head);
    }

    /// @inheritdoc IProofOfAid
    function changeBeneficiary(bytes32 packageId, address beneficiary) external {
        if (_packageNgo[packageId] != msg.sender) revert NotAuthorized();
        PackageView storage p = _packages[packageId];
        if (p.state != PackageState.IN_CUSTODY) revert PackageNotInCustody();
        address previous = p.beneficiary;
        if (previous == address(0) || beneficiary == address(0) || beneficiary == previous || beneficiary == p.custodian) {
            revert InvalidAddress();
        }
        p.beneficiary = beneficiary;
        emit BeneficiaryChanged(packageId, previous, beneficiary);
    }

    // ─────────────────────────────────────────────── Custody jobs (auctions)

    /// @inheritdoc IProofOfAid
    function createJob(
        bytes32 packageId,
        uint16 leg,
        bytes32 termsHash,
        uint256 requiredStake,
        uint64 biddingEnds,
        uint64 deadline
    ) external payable onlyRole(NGO_ROLE) nonReentrant returns (bytes32 jobId) {
        PackageView storage p = _packages[packageId];
        if (p.state == PackageState.NONE) revert UnknownPackage();
        if (_packageNgo[packageId] != msg.sender) revert NotAuthorized();
        if (p.state != PackageState.IN_CUSTODY) revert PackageNotInCustody();
        if (msg.value == 0) revert ZeroAmount();
        if (leg == 0) revert InvalidJobState(JobState.NONE);
        bytes32 existing = _jobOfLeg[packageId][leg];
        if (existing != bytes32(0)) revert InvalidJobState(_jobs[existing].state);
        if (biddingEnds <= block.timestamp || deadline <= biddingEnds) revert BiddingClosed();

        jobId = _newJobId();
        JobView storage j = _jobs[jobId];
        j.packageId = packageId;
        j.kind = JobKind.CUSTODY;
        j.state = JobState.OPEN;
        j.leg = leg;
        j.ngo = msg.sender;
        j.termsHash = termsHash;
        j.budget = msg.value;
        j.requiredStake = requiredStake;
        j.biddingEnds = biddingEnds;
        j.deadline = deadline;

        _jobOfLeg[packageId][leg] = jobId;
        if (leg > _legCount[packageId]) _legCount[packageId] = leg;
        totalObligations += msg.value;

        emit JobCreated(
            jobId, packageId, JobKind.CUSTODY, leg, termsHash, msg.value, requiredStake, biddingEnds, deadline
        );
    }

    /// @inheritdoc IProofOfAid
    function placeBid(bytes32 jobId, uint256 amount) external payable nonReentrant {
        JobView storage j = _jobs[jobId];
        if (j.kind != JobKind.CUSTODY) revert UnknownJob();
        if (j.state != JobState.OPEN) revert InvalidJobState(j.state);
        if (block.timestamp >= j.biddingEnds) revert BiddingClosed();
        if (msg.value != j.requiredStake) revert WrongStake(j.requiredStake);
        if (amount == 0) revert ZeroAmount();
        if (amount > j.budget) revert BidAboveBudget();
        if (j.taker != address(0) && amount >= j.reward) revert BidNotLower();
        bytes32 orgId = _requireEligible(msg.sender);
        if (_holdsAdjacentLeg(j.packageId, j.leg, orgId)) revert AdjacentLegConflict();

        address outbid = j.taker;
        j.taker = msg.sender;
        j.takerOrg = orgId;
        j.reward = amount;
        totalObligations += msg.value;

        emit BidPlaced(jobId, msg.sender, orgId, amount);
        if (outbid != address(0)) _pay(outbid, j.requiredStake);
    }

    /// @inheritdoc IProofOfAid
    function closeAuction(bytes32 jobId) external nonReentrant {
        JobView storage j = _jobs[jobId];
        if (j.kind != JobKind.CUSTODY) revert UnknownJob();
        if (j.state != JobState.OPEN) revert InvalidJobState(j.state);
        if (block.timestamp < j.biddingEnds) revert BiddingOpen();

        uint256 refund;
        if (j.taker == address(0)) {
            j.state = JobState.EXPIRED;
            refund = j.budget;
            delete _jobOfLeg[j.packageId][j.leg];
        } else {
            j.state = JobState.AWARDED;
            refund = j.budget - j.reward;
        }
        emit AuctionClosed(jobId, j.taker, j.reward, refund);
        _pay(j.ngo, refund);
    }

    /// @inheritdoc IProofOfAid
    /// @dev Also cancels an unassigned verification job and frees its slot.
    function cancelJob(bytes32 jobId) external nonReentrant {
        JobView storage j = _jobs[jobId];
        if (j.kind == JobKind.NONE) revert UnknownJob();
        if (msg.sender != j.ngo) revert NotAuthorized();
        if (j.state != JobState.OPEN) revert InvalidJobState(j.state);
        if (j.taker != address(0)) revert JobHasBids();

        j.state = JobState.CANCELLED;
        if (j.kind == JobKind.CUSTODY) {
            delete _jobOfLeg[j.packageId][j.leg];
        } else {
            bytes32[2] storage slots = _packages[j.packageId].verificationJobIds;
            if (slots[0] == jobId) slots[0] = bytes32(0);
            else slots[1] = bytes32(0);
        }
        emit JobCancelled(jobId, j.budget);
        _pay(j.ngo, j.budget);
    }

    /// @inheritdoc IProofOfAid
    /// @dev Caller: any member of the winning organization.
    function renounceJob(bytes32 jobId) external nonReentrant {
        JobView storage j = _jobs[jobId];
        if (j.kind != JobKind.CUSTODY) revert UnknownJob();
        if (j.state != JobState.AWARDED) revert InvalidJobState(j.state);
        if (_orgOf[msg.sender] != j.takerOrg) revert NotAuthorized();

        j.state = JobState.ABANDONED;
        j.frozenAmount = j.requiredStake;
        delete _jobOfLeg[j.packageId][j.leg];

        emit JobAbandoned(jobId, j.taker, j.requiredStake);
        _pay(j.ngo, j.reward);
    }

    // ─────────────────────────────────────────────────── Custody transfers

    /// @inheritdoc IProofOfAid
    /// @dev A notary signer without NOTARY_ROLE reverts with NotAuthorized.
    function recordTransfer(
        TransferRecord calldata record,
        bytes calldata fromSig,
        bytes calldata toSig,
        bytes calldata notarySig
    ) external nonReentrant {
        PackageView storage p = _packages[record.packageId];
        if (p.state == PackageState.NONE) revert UnknownPackage();
        if (p.state != PackageState.IN_CUSTODY) revert PackageNotInCustody();
        if (block.timestamp > record.deadline) revert RecordExpired();
        if (_challengeUsed[record.challenge]) revert ChallengeUsed();
        if (record.seq != p.seq + 1) revert WrongSequence();
        if (record.prevHead != p.head) revert WrongPrevHead();
        if (record.from != p.custodian) revert NotCustodian();
        if (record.outcome == 0 || record.outcome > uint8(Outcome.INCIDENT_REPORTED)) revert InvalidOutcome();
        Outcome outcome = Outcome(record.outcome);

        bytes32 digest = hashTransferRecord(record);
        if (!hasRole(NOTARY_ROLE, _recover(digest, notarySig))) revert NotAuthorized();

        // Checks that depend on the outcome.
        Receiver receiver;
        if (outcome == Outcome.INCIDENT_REPORTED) {
            if (record.to != record.from || record.jobId != bytes32(0)) revert UnauthorizedReceiver();
            _requireSigner(digest, fromSig, record.from);
        } else {
            if (outcome != Outcome.ACCEPTED_WITH_EXCEPTION && record.contentsRoot != p.contentsRoot) {
                revert ContentsRootChanged();
            }
            receiver = _checkReceiver(record, p, outcome == Outcome.ACCEPTED);
            if (outcome != Outcome.REJECTED) _requireSigner(digest, fromSig, record.from);
            if (receiver != Receiver.NO_PHONE) _requireSigner(digest, toSig, record.to);
        }

        // Effects common to every link.
        _challengeUsed[record.challenge] = true;
        p.seq = record.seq;
        p.head = digest;
        p.contentsRoot = record.contentsRoot;
        _emitTransferRecorded(record, digest);

        if (outcome == Outcome.INCIDENT_REPORTED) {
            if (p.activeJobId != bytes32(0)) _jobs[p.activeJobId].incidentDeclared = true;
            return;
        }
        if (outcome == Outcome.REJECTED) return;

        // Custody moves: close the sender's job, then start the receiver's.
        (address payee, uint256 payout) = _closeSenderJob(
            p, record.packageId, record.seq, outcome == Outcome.ACCEPTED_WITH_EXCEPTION, receiver == Receiver.NO_PHONE
        );
        p.custodian = record.to;
        if (receiver == Receiver.JOB_WINNER) {
            _jobs[record.jobId].state = JobState.IN_PROGRESS;
            p.activeJobId = record.jobId;
        } else if (receiver == Receiver.BENEFICIARY) {
            p.activeJobId = bytes32(0);
            _setPackageState(record.packageId, PackageState.DELIVERED);
        } else {
            // The sender's job stays active: the verification result settles it.
            _setPackageState(record.packageId, PackageState.DELIVERED_PENDING_VERIFICATION);
        }
        _pay(payee, payout);
    }

    // ─────────────────────────────────────────────── Verification jobs (I+)

    /// @inheritdoc IProofOfAid
    function createVerificationJob(bytes32 packageId, bytes32 termsHash, uint256 requiredStake, uint64 deadline)
        external
        payable
        onlyRole(NGO_ROLE)
        nonReentrant
        returns (bytes32 jobId)
    {
        PackageView storage p = _packages[packageId];
        if (p.state == PackageState.NONE) revert UnknownPackage();
        if (_packageNgo[packageId] != msg.sender) revert NotAuthorized();
        if (p.state != PackageState.DELIVERED_PENDING_VERIFICATION) revert PackageNotInCustody();
        if (msg.value == 0) revert ZeroAmount();
        if (deadline <= block.timestamp) revert RecordExpired();
        uint256 slot;
        if (p.verificationJobIds[0] == bytes32(0)) slot = 0;
        else if (p.verificationJobIds[1] == bytes32(0)) slot = 1;
        else revert InvalidJobState(_jobs[p.verificationJobIds[1]].state);

        jobId = _newJobId();
        JobView storage j = _jobs[jobId];
        j.packageId = packageId;
        j.kind = JobKind.VERIFICATION;
        j.state = JobState.OPEN;
        j.ngo = msg.sender;
        j.termsHash = termsHash;
        j.budget = msg.value;
        j.reward = msg.value;
        j.requiredStake = requiredStake;
        j.deadline = deadline;

        p.verificationJobIds[slot] = jobId;
        totalObligations += msg.value;

        emit JobCreated(jobId, packageId, JobKind.VERIFICATION, 0, termsHash, msg.value, requiredStake, 0, deadline);
    }

    /// @inheritdoc IProofOfAid
    /// @dev Only the NGO that created the job.
    function assignVerifier(bytes32 jobId, address verifier) external onlyRole(NGO_ROLE) {
        JobView storage j = _jobs[jobId];
        if (j.kind != JobKind.VERIFICATION) revert UnknownJob();
        if (msg.sender != j.ngo) revert NotAuthorized();
        if (j.state != JobState.OPEN) revert InvalidJobState(j.state);
        bytes32 orgId = _requireEligible(verifier);

        bytes32 packageId = j.packageId;
        uint16 legs = _legCount[packageId];
        for (uint16 leg = 1; leg <= legs; ++leg) {
            bytes32 legJob = _jobOfLeg[packageId][leg];
            if (legJob != bytes32(0) && _jobs[legJob].takerOrg == orgId) revert NotEligible();
        }
        bytes32 other = _otherVerificationJob(packageId, jobId);
        if (other != bytes32(0) && _jobs[other].takerOrg == orgId) revert NotEligible();

        j.state = JobState.AWARDED;
        j.taker = verifier;
        j.takerOrg = orgId;
        emit VerifierAssigned(jobId, verifier);
    }

    /// @inheritdoc IProofOfAid
    function acceptAssignment(bytes32 jobId) external payable nonReentrant {
        JobView storage j = _jobs[jobId];
        if (j.kind != JobKind.VERIFICATION) revert UnknownJob();
        if (msg.sender != j.taker) revert NotAuthorized();
        if (j.state != JobState.AWARDED) revert InvalidJobState(j.state);
        if (msg.value != j.requiredStake) revert WrongStake(j.requiredStake);

        j.state = JobState.IN_PROGRESS;
        totalObligations += msg.value;
        emit AssignmentAccepted(jobId, msg.sender, msg.value);
    }

    /// @inheritdoc IProofOfAid
    function commitAssessment(bytes32 jobId, bytes32 commitment) external {
        JobView storage j = _jobs[jobId];
        if (j.kind != JobKind.VERIFICATION) revert UnknownJob();
        if (msg.sender != j.taker) revert NotAuthorized();
        if (j.state != JobState.IN_PROGRESS) revert InvalidJobState(j.state);
        if (j.commitment != bytes32(0)) revert AlreadyCommitted();
        if (commitment == bytes32(0)) revert NotCommitted();

        j.commitment = commitment;
        emit AssessmentCommitted(jobId, msg.sender, commitment);
    }

    /// @inheritdoc IProofOfAid
    function revealAssessment(bytes32 jobId, Verdict verdict, bytes32 salt, bytes32 evidenceRoot)
        external
        nonReentrant
    {
        JobView storage j = _jobs[jobId];
        if (j.kind != JobKind.VERIFICATION) revert UnknownJob();
        if (msg.sender != j.taker) revert NotAuthorized();
        if (j.state != JobState.IN_PROGRESS) revert InvalidJobState(j.state);
        if (j.commitment == bytes32(0)) revert NotCommitted();
        bytes32 packageId = j.packageId;
        bytes32 other = _otherVerificationJob(packageId, jobId);
        if (other == bytes32(0) || _jobs[other].commitment == bytes32(0)) revert RevealTooEarly();
        if (verdict == Verdict.NONE) revert BadReveal();
        if (keccak256(abi.encode(uint8(verdict), salt, evidenceRoot, jobId)) != j.commitment) revert BadReveal();

        j.state = JobState.COMPLETED;
        _verdicts[jobId] = verdict;
        emit AssessmentRevealed(jobId, msg.sender, verdict, evidenceRoot);
        emit JobSettled(jobId, j.taker, j.reward, j.requiredStake);

        address custodyPayee;
        uint256 custodyPayout;
        Verdict otherVerdict = _verdicts[other];
        if (otherVerdict != Verdict.NONE) {
            PackageView storage p = _packages[packageId];
            bytes32 custodyJob = p.activeJobId;
            JobView storage c = _jobs[custodyJob];
            bool awaiting = custodyJob != bytes32(0) && c.state == JobState.AWAITING_VERIFICATION;
            if (verdict == Verdict.CONFIRMED && otherVerdict == Verdict.CONFIRMED) {
                _setPackageState(packageId, PackageState.VERIFIED);
                if (awaiting) (custodyPayee, custodyPayout) = _settle(custodyJob);
            } else {
                _setPackageState(packageId, PackageState.DISPUTED);
                if (awaiting) _freeze(custodyJob, packageId, p.seq);
            }
        }

        _pay(j.taker, j.reward + j.requiredStake);
        _pay(custodyPayee, custodyPayout);
    }

    // ──────────────────────────────────────────────────────────── Disputes

    /// @inheritdoc IProofOfAid
    function resolveDispute(bytes32 jobId, uint256 toTaker) external onlyRole(ARBITER_ROLE) nonReentrant {
        JobView storage j = _jobs[jobId];
        if (j.kind == JobKind.NONE) revert UnknownJob();
        if (j.state != JobState.DISPUTED && j.state != JobState.ABANDONED) revert InvalidJobState(j.state);
        uint256 frozen = j.frozenAmount;
        if (toTaker > frozen) revert SplitExceedsFrozen();

        j.state = JobState.RESOLVED;
        j.frozenAmount = 0;
        emit DisputeResolved(jobId, toTaker, frozen - toTaker);
        _pay(j.taker, toTaker);
        _pay(j.ngo, frozen - toTaker);
    }

    /// @inheritdoc IProofOfAid
    function resolvePackageDispute(bytes32 packageId, bool deliveryConfirmed) external onlyRole(ARBITER_ROLE) {
        PackageState state = _packages[packageId].state;
        if (state == PackageState.NONE) revert UnknownPackage();
        if (state != PackageState.DISPUTED) revert PackageNotInCustody();
        _setPackageState(packageId, deliveryConfirmed ? PackageState.VERIFIED : PackageState.NOT_DELIVERED);
    }

    // ───────────────────────────────────────────────────────────── Payouts

    /// @inheritdoc IProofOfAid
    function withdraw() external nonReentrant {
        uint256 amount = _claimable[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        _claimable[msg.sender] = 0;
        totalObligations -= amount;
        emit Withdrawn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert NothingToWithdraw();
    }

    // ─────────────────────────────────────────────────────────────── Views

    function getPackage(bytes32 packageId) external view returns (PackageView memory) {
        return _packages[packageId];
    }

    function getJob(bytes32 jobId) external view returns (JobView memory) {
        return _jobs[jobId];
    }

    function getOrganization(bytes32 orgId) external view returns (OrganizationView memory) {
        return _organizations[orgId];
    }

    function orgOf(address member) external view returns (bytes32) {
        return _orgOf[member];
    }

    function jobOfLeg(bytes32 packageId, uint16 leg) external view returns (bytes32) {
        return _jobOfLeg[packageId][leg];
    }

    function isChallengeUsed(bytes32 challenge) external view returns (bool) {
        return _challengeUsed[challenge];
    }

    function claimable(address account) external view returns (uint256) {
        return _claimable[account];
    }

    /// @inheritdoc IProofOfAid
    /// @dev TransferRecord has only static fields, so abi.encode lays them out as EIP-712 encodeData.
    function hashTransferRecord(TransferRecord calldata record) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(TRANSFER_RECORD_TYPEHASH, record)));
    }

    // ──────────────────────────────────────────────────────────── Internal

    function _newJobId() private returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), ++_jobNonce));
    }

    function _requireEligible(address account) private view returns (bytes32 orgId) {
        orgId = _orgOf[account];
        if (orgId == bytes32(0)) revert UnknownOrganization();
        if (_organizations[orgId].eligibleUntil <= block.timestamp) revert NotEligible();
    }

    /// @dev True if `orgId` holds the best bid, the award or the custody of leg - 1 or leg + 1.
    function _holdsAdjacentLeg(bytes32 packageId, uint16 leg, bytes32 orgId) private view returns (bool) {
        if (leg > 1 && _jobs[_jobOfLeg[packageId][leg - 1]].takerOrg == orgId) return true;
        if (leg < type(uint16).max && _jobs[_jobOfLeg[packageId][leg + 1]].takerOrg == orgId) return true;
        return false;
    }

    function _checkReceiver(TransferRecord calldata record, PackageView storage p, bool allowNoPhone)
        private
        view
        returns (Receiver)
    {
        if (record.jobId != bytes32(0)) {
            JobView storage j = _jobs[record.jobId];
            if (j.kind != JobKind.CUSTODY || j.packageId != record.packageId || j.state != JobState.AWARDED) {
                revert UnauthorizedReceiver();
            }
            if (record.to == address(0) || _orgOf[record.to] != j.takerOrg) revert UnauthorizedReceiver();
            uint16 senderLeg = p.activeJobId == bytes32(0) ? 0 : _jobs[p.activeJobId].leg;
            if (j.leg != senderLeg + 1) revert UnauthorizedReceiver();
            if (_organizations[j.takerOrg].eligibleUntil <= block.timestamp) revert NotEligible();
            if (_holdsAdjacentLeg(record.packageId, j.leg, j.takerOrg)) revert AdjacentLegConflict();
            return Receiver.JOB_WINNER;
        }
        if (record.to != address(0)) {
            if (record.to != p.beneficiary) revert UnauthorizedReceiver();
            return Receiver.BENEFICIARY;
        }
        if (!allowNoPhone || p.beneficiary != address(0)) revert UnauthorizedReceiver();
        return Receiver.NO_PHONE;
    }

    /// @dev Closes the active job of the sender when custody leaves it. Returns the payout to send last.
    function _closeSenderJob(PackageView storage p, bytes32 packageId, uint64 seq, bool exception, bool noPhone)
        private
        returns (address payee, uint256 amount)
    {
        bytes32 jobId = p.activeJobId;
        if (jobId == bytes32(0)) return (address(0), 0);
        if (exception || _jobs[jobId].incidentDeclared) {
            _freeze(jobId, packageId, seq);
            return (address(0), 0);
        }
        if (noPhone) {
            _jobs[jobId].state = JobState.AWAITING_VERIFICATION;
            return (address(0), 0);
        }
        return _settle(jobId);
    }

    function _settle(bytes32 jobId) private returns (address payee, uint256 amount) {
        JobView storage j = _jobs[jobId];
        j.state = JobState.COMPLETED;
        emit JobSettled(jobId, j.taker, j.reward, j.requiredStake);
        return (j.taker, j.reward + j.requiredStake);
    }

    function _freeze(bytes32 jobId, bytes32 packageId, uint64 seq) private {
        JobView storage j = _jobs[jobId];
        j.state = JobState.DISPUTED;
        j.frozenAmount = j.reward + j.requiredStake;
        emit JobDisputed(jobId, packageId, seq, j.frozenAmount);
    }

    function _emitTransferRecorded(TransferRecord calldata record, bytes32 head) private {
        emit TransferRecorded(
            record.packageId,
            record.from,
            record.to,
            record.seq,
            head,
            record.jobId,
            record.outcome,
            record.contentsRoot,
            record.manifestHash,
            record.evidenceRoot,
            record.challenge
        );
    }

    function _setPackageState(bytes32 packageId, PackageState state) private {
        _packages[packageId].state = state;
        emit PackageStateChanged(packageId, state);
    }

    function _otherVerificationJob(bytes32 packageId, bytes32 jobId) private view returns (bytes32) {
        bytes32[2] storage slots = _packages[packageId].verificationJobIds;
        return slots[0] == jobId ? slots[1] : slots[0];
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address signer) {
        (signer,,) = ECDSA.tryRecoverCalldata(digest, signature);
    }

    function _requireSigner(bytes32 digest, bytes calldata signature, address expected) private pure {
        address signer = _recover(digest, signature);
        if (signer == address(0) || signer != expected) revert BadSignature(expected);
    }

    /// @dev The only function that sends ETH. Callers change the state first.
    ///      A failed transfer keeps the amount in totalObligations as a claimable amount.
    function _pay(address to, uint256 amount) private {
        if (amount == 0) return;
        bool ok;
        assembly ("memory-safe") {
            ok := call(PAYOUT_GAS, to, amount, 0, 0, 0, 0)
        }
        if (ok) {
            totalObligations -= amount;
        } else {
            _claimable[to] += amount;
            emit PayoutDeferred(to, amount);
        }
    }
}
