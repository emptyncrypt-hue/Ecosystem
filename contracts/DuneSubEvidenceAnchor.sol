// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title DuneSubEvidenceAnchor
/// @notice Anchors non-sensitive evidence digests in a monotonic sequence.
/// @dev This contract stores commitments only. It does not store prompts, telemetry,
///      device data, credentials, or perform off-chain policy enforcement.
contract DuneSubEvidenceAnchor {
    error Unauthorized();
    error ZeroAddress();
    error InvalidDigest();
    error InvalidPreviousDigest();
    error NoPendingProposal();
    error AlreadyFinalized();
    error SelfApproval();
    error InvalidSequence();

    event RolesUpdated(address indexed leader, address indexed auditor);
    event EvidenceProposed(
        uint256 indexed blockId,
        bytes32 indexed proposalId,
        bytes32 manifestDigest,
        bytes32 previousDigest,
        address proposer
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
        bool finalized;
    }

    address public admin;
    address public leader;
    address public auditor;
    uint256 public latestBlockId;
    bytes32 public latestEvidenceDigest;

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

    /// @notice Role rotation is an administrative action and should be governed by a multisig.
    function setRoles(address newLeader, address newAuditor) external onlyAdmin {
        if (newLeader == address(0) || newAuditor == address(0)) revert ZeroAddress();
        if (newLeader == newAuditor) revert SelfApproval();
        leader = newLeader;
        auditor = newAuditor;
        emit RolesUpdated(newLeader, newAuditor);
    }

    /// @notice Leader proposes the next sequential manifest commitment.
    function proposeEvidence(bytes32 manifestDigest, bytes32 previousDigest)
        external
        onlyLeader
        returns (bytes32 proposalId)
    {
        if (manifestDigest == bytes32(0)) revert InvalidDigest();
        if (previousDigest != latestEvidenceDigest) revert InvalidPreviousDigest();

        uint256 nextId = latestBlockId + 1;
        proposalId = keccak256(
            abi.encode(block.chainid, address(this), nextId, manifestDigest, previousDigest, msg.sender)
        );
        if (proposals[proposalId].proposer != address(0)) revert InvalidSequence();

        proposals[proposalId] = Proposal({
            blockId: nextId,
            manifestDigest: manifestDigest,
            previousDigest: previousDigest,
            proposalId: proposalId,
            proposer: msg.sender,
            finalized: false
        });

        emit EvidenceProposed(nextId, proposalId, manifestDigest, previousDigest, msg.sender);
    }

    /// @notice Independent auditor finalizes a leader proposal and advances the sequence.
    function approveEvidence(bytes32 proposalId) external {
        if (msg.sender != auditor) revert Unauthorized();
        Proposal storage p = proposals[proposalId];
        if (p.proposer == address(0)) revert NoPendingProposal();
        if (p.finalized) revert AlreadyFinalized();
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
}
