import assert from 'node:assert/strict';

/**
 * Payload-First Security Test Specification for StudyPal Firestore Rules.
 * Verifies the 12 adversarial "Dirty Dozen" payloads against rule invariants.
 */
export interface AdversarialVector {
  name: string;
  collectionPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expectedOutcome: 'PERMISSION_DENIED';
  payload: Record<string, unknown>;
}

export const DIRTY_DOZEN_VECTORS: AdversarialVector[] = [
  {
    name: 'Identity Spoofing on Deck Create',
    collectionPath: '/decks/deck-spoof',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { ownerId: 'other-uid', title: 'Spoofed Deck' },
  },
  {
    name: 'Shadow Ghost Field on Deck Create',
    collectionPath: '/decks/deck-ghost',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { ownerId: 'auth-uid', title: 'Valid', isOfficialVerified: true },
  },
  {
    name: 'Private Deck Cross-User Read',
    collectionPath: '/decks/private-deck',
    operation: 'get',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { isPublic: false, ownerId: 'other-uid' },
  },
  {
    name: 'Unverified Email Write Rejection',
    collectionPath: '/questions/q-unverified',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { authorId: 'auth-uid', email_verified: false },
  },
  {
    name: 'Client Timestamp Forgery',
    collectionPath: '/questions/q-time',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { createdAt: '2020-01-01T00:00:00Z' },
  },
  {
    name: 'Self-Collusion Bounty Payout',
    collectionPath: '/questions/q-collude',
    operation: 'update',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { bountyStatus: 'paid', acceptedAnswerId: 'own-answer-id' },
  },
  {
    name: 'Orphaned Answer Creation',
    collectionPath: '/questions/missing-q/answers/a1',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { questionId: 'missing-q', authorId: 'auth-uid' },
  },
  {
    name: 'Terminal State Reversal',
    collectionPath: '/questions/q-paid',
    operation: 'update',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { bountyStatus: 'escrowed' },
  },
  {
    name: 'Non-Atomic Upvote Inflation',
    collectionPath: '/shared_decks/public-deck',
    operation: 'update',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { upvotes: 999 },
  },
  {
    name: 'Payout Third-Party Snooping',
    collectionPath: '/payouts/q-paid',
    operation: 'get',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { requesterId: 'third-party-uid' },
  },
  {
    name: 'Oversized Document ID Poisoning',
    collectionPath: `/decks/${'a'.repeat(200)}`,
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { title: 'ID Overflow' },
  },
  {
    name: 'Pro Tier Self-Escalation',
    collectionPath: '/users/auth-uid',
    operation: 'update',
    expectedOutcome: 'PERMISSION_DENIED',
    payload: { proTier: true },
  },
];

assert.equal(DIRTY_DOZEN_VECTORS.length, 12);
