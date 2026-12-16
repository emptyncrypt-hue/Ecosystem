// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title DuneSubEvidenceAnchor
/// @notice Anchors non-sensitive evidence digests in a monotonic sequence.
/// @dev Stores commitments only. It does not store prompts, telemetry, device data,
///      credentials, or perform off-chain policy enforcement.
contract DuneSubEvidenceAnchor {
    error Unauthorized();
    error ZeroAddress();
    error InvalidDigest();
    error InvalidPreviousDigest();
    error NoPendingProposal();
    error AlreadyFinalized();
    error SelfApproval();
    error InvalidSequence();
    error PendingProposalExists();
    error ProposalExpired();

    uint64 public constant PROPOSAL_TTL = 7 days;

    event RolesUpdated(address indexed leader, address indexed auditor);
    event ProposalCancelled(bytes32 indexed proposalId, address indexed actor);
    event ProposalExpiredEvent(bytes32 indexed proposalId);
    event EvidenceProposed(
        uint256 indexed blockId,
        bytes32 indexed proposalId,
        bytes32 manifestDigest,
        bytes32 previousDigest,
        address proposer,
        uint64 expiresAt
    );
    event EvidenceFinalized(
        uint256 indexed blockId,
        bytes32 indexed proposalId,
        bytes32 manifestDigest,
        bytes32 previousDigest,
        bytes32 evidenceDigest,
        address approver,
        uint256 timestamp
    );

    struct Proposal {
        uint256 blockId;
        bytes32 manifestDigest;
        bytes32 previousDigest;
        bytes32 proposalId;
        address proposer;
        uint64 expiresAt;
        bool finalized;
        bool cancelled;
    }

    address public admin;
    address public leader;
    address public auditor;
    uint256 public latestBlockId;
    uint256 public proposalNonce;
    bytes32 public latestEvidenceDigest;
    bytes32 public pendingProposalId;

    mapping(bytes32 => Proposal) public proposals;
    mapping(uint256 => bytes32) public evidenceByBlock;

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }

    modifier onlyLeader() {
        if (msg.sender != leader) revert Unauthorized();
        _;
    }

    constructor(address initialLeader, address initialAuditor) {
        if (initialLeader == address(0) || initialAuditor == address(0)) revert ZeroAddress();
        if (initialLeader == initialAuditor) revert SelfApproval();
        admin = msg.sender;
        leader = initialLeader;
        auditor = initialAuditor;
        emit RolesUpdated(initialLeader, initialAuditor);
    }

    /// @notice Role rotation is an administrative action.
    /// @dev Set admin to a reviewed multisig contract at deployment; this contract
    ///      does not claim to prove that an arbitrary admin contract is a multisig.
    function setRoles(address newLeader, address newAuditor) external onlyAdmin {
        if (newLeader == address(0) || newAuditor == address(0)) revert ZeroAddress();
        if (newLeader == newAuditor) revert SelfApproval();

        _cancelPending(msg.sender);
        leader = newLeader;
        auditor = newAuditor;
        emit RolesUpdated(newLeader, newAuditor);
    }

    /// @notice Leader proposes the next sequential manifest commitment.
    /// @dev Only one live proposal is permitted. An expired proposal is retired
    ///      automatically before a replacement can be created.
    function proposeEvidence(bytes32 manifestDigest, bytes32 previousDigest)
        external
        onlyLeader
        returns (bytes32 proposalId)
    {
        if (manifestDigest == bytes32(0)) revert InvalidDigest();
        if (previousDigest != latestEvidenceDigest) revert InvalidPreviousDigest();

        bytes32 activeId = pendingProposalId;
        if (activeId != bytes32(0)) {
            Proposal storage active = proposals[activeId];
            if (block.timestamp <= active.expiresAt) revert PendingProposalExists();
            active.cancelled = true;
            pendingProposalId = bytes32(0);
            emit ProposalExpiredEvent(activeId);
        }

        uint256 nextId = latestBlockId + 1;
        uint256 nonce = ++proposalNonce;
        proposalId = keccak256(
            abi.encode(block.chainid, address(this), nextId, manifestDigest, previousDigest, msg.sender, nonce)
        );
        if (proposals[proposalId].proposer != address(0)) revert InvalidSequence();

        uint64 expiresAt = uint64(block.timestamp + PROPOSAL_TTL);
        proposals[proposalId] = Proposal({
            blockId: nextId,
            manifestDigest: manifestDigest,
            previousDigest: previousDigest,
            proposalId: proposalId,
            proposer: msg.sender,
            expiresAt: expiresAt,
            finalized: false,
            cancelled: false
        });
        pendingProposalId = proposalId;

        emit EvidenceProposed(nextId, proposalId, manifestDigest, previousDigest, msg.sender, expiresAt);
    }

    /// @notice Leader may withdraw the currently active proposal.
    function cancelProposal() external onlyLeader {
        _cancelPending(msg.sender);
    }

    /// @notice Independent auditor finalizes the active leader proposal.
    function approveEvidence(bytes32 proposalId) external {
        if (msg.sender != auditor) revert Unauthorized();
        if (pendingProposalId != proposalId) revert NoPendingProposal();

        Proposal storage p = proposals[proposalId];
        if (p.proposer == address(0) || p.cancelled) revert NoPendingProposal();
        if (p.finalized) revert AlreadyFinalized();
        if (block.timestamp > p.expiresAt) revert ProposalExpired();
        if (msg.sender == p.proposer) revert SelfApproval();
        if (p.blockId != latestBlockId + 1) revert InvalidSequence();
        if (p.previousDigest != latestEvidenceDigest) revert InvalidPreviousDigest();

        bytes32 evidenceDigest = keccak256(
            abi.encode(
                block.chainid,
                address(this),
                p.blockId,
                p.manifestDigest,
                p.previousDigest,
                p.proposer,
                msg.sender
            )
        );

        p.finalized = true;
        pendingProposalId = bytes32(0);
        latestBlockId = p.blockId;
        latestEvidenceDigest = evidenceDigest;
        evidenceByBlock[p.blockId] = evidenceDigest;

        emit EvidenceFinalized(
            p.blockId,
            proposalId,
            p.manifestDigest,
            p.previousDigest,
            evidenceDigest,
            msg.sender,
            block.timestamp
        );
    }

    function getProposal(bytes32 proposalId) external view returns (Proposal memory) {
        return proposals[proposalId];
    }

    function _cancelPending(address actor) private {
        bytes32 activeId = pendingProposalId;
        if (activeId == bytes32(0)) return;

        Proposal storage active = proposals[activeId];
        active.cancelled = true;
        pendingProposalId = bytes32(0);
        emit ProposalCancelled(activeId, actor);
    }
}
