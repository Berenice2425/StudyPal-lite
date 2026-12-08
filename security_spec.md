# StudyPal Firestore Security Specification

## 1. Data Invariants
1. User profiles (`/users/{uid}`) contain private account attributes (`displayName`, `university`, `department`, `preferredCurrency`) plus `stars` (starting at `100`), readable only by `uid == request.auth.uid`, with no self-elevation of `proTier` or free self-minting of `stars`. Star deductions must match an atomic question pledge (`star_reward`), and star credits can only be applied atomically by a question author accepting a non-self-authored answer.
2. Public helper rankings (`/star_leaderboard/{uid}`) store only non-PII display attributes (`uid`, `displayName`, `university`, `stars`, `updatedAt`) and strictly mirror `/users/{uid}.stars` on owner updates or valid atomic answer acceptance.
3. Private/synced decks (`/decks/{deckId}`) belong strictly to `ownerId == request.auth.uid`, enforce `isPublic == false`, and can NEVER be read, listed, or modified by any other user.
4. Public Course Hub decks (`/shared_decks/{deckId}`) are ONLY readable/listable when `permissionGranted == true` (or by `ownerId == request.auth.uid`), writable/deletable only by `ownerId == request.auth.uid`, and upvoted strictly once per authenticated user via atomic `/shared_decks/{deckId}/upvotes/{uid}` markers.
5. Questions (`/questions/{questionId}`) belong to `authorId == request.auth.uid`. Terminal solved states (`paid`, `refunded`) lock the question against further reward transfers. Questions with `star_reward > 0` require atomic deduction from `/users/{authorId}.stars`.
6. Answers (`/questions/{questionId}/answers/{answerId}`) cannot exist without a valid parent question and cannot be self-accepted by the question author (`answer.authorId != question.authorId`).
7. Payouts (`/payouts/{payoutId}`) enforce `payoutId == questionId`, `payerId == request.auth.uid`, `winnerId != request.auth.uid`, and atomic settlement.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Identity Spoofing on Deck Create**: Create `/decks/d1` with `ownerId: "victim-uid"` while authenticated as `"attacker-uid"`.
2. **Shadow Ghost Field on Deck Create**: Create `/decks/d2` with valid fields plus `"isOfficialVerified": true`.
3. **Private Deck Scraping (List/Get)**: Read `/decks/private1` (`isPublic: false`) while signed in as a different user.
4. **Unverified Email Write**: Attempt to create `/questions/q1` with `request.auth.token.email_verified == false`.
5. **Client Timestamp Forgery**: Create `/questions/q2` with `createdAt` set to a past client timestamp instead of `request.time`.
6. **Self-Collusion Star Reward**: Update `/questions/q3` to `bountyStatus: "paid"` pointing `acceptedAnswerId` to an answer authored by the question author.
7. **Orphaned Answer Creation**: Create `/questions/nonexistent/answers/a1` when parent `/questions/nonexistent` does not exist.
8. **Terminal State Bypass**: Update `/questions/paid_q` (`bountyStatus: "paid"`) back to `"escrowed"`.
9. **Non-Atomic Upvote Inflation**: Increment `upvotes` on `/decks/d1` without creating `/decks/d1/upvotes/{uid}` in the same write batch.
10. **Free Star Self-Minting**: Update `/users/{uid}` setting `stars: 9999` without an atomic verified question award.
11. **Oversized ID Poisoning**: Attempt `create` on `/decks/${"a".repeat(200)}` exceeding 128-char ID guard.
12. **Pro Tier Self-Escalation**: Update `/users/{uid}` setting `proTier: true` when `existing().proTier == false`.
