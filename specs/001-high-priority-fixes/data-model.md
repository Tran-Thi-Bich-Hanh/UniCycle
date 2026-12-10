# Data Model & Field Constraints: High-Priority Architecture Fixes

**Feature**: `001-high-priority-fixes` | **Date**: 2026-12-10  
**Canonical Schema**: `prisma/schema.prisma`

---

## 1. Modified & Constrained Entities

### 1.1. `Listing`

- **Canonical Location**: `prisma/schema.prisma` (`model Listing`)
- **Schema Additions**:
  - `searchText String @default("")` — lowercase Vietnamese accent-stripped search corpus concatenated from `title`, `description`, `category.name`, `school.name`, and `school.shortName` via `buildListingSearchText()`.
  - `@@index([status, expiresAt, createdAt])` — composite index accelerating active marketplace queries and sorting.
  - Optional PostgreSQL extension index (applied via Supabase SQL Editor, non-blocking for Prisma):
    - `CREATE EXTENSION IF NOT EXISTS pg_trgm;`
    - `CREATE INDEX IF NOT EXISTS idx_listing_search_text_trgm ON "Listing" USING gin ("searchText" gin_trgm_ops);`

| Field (`Entity.field`) | Type & Nullability | Constraints & Validation Rules |
|---|---|---|
| `Listing.searchText` | `String` (non-null, default `""`) | Populated by `buildListingSearchText()` on `POST /api/listings`, `PATCH /api/listings/[id]` (`update_info`), `prisma/seed.ts`, and `scripts/backfill-search-text.ts`; lowercase, single-spaced, accent-stripped via `removeVietnameseTones()`. |
| `Listing.status` | `ListingStatus` enum | `DRAFT \| AVAILABLE \| RESERVED \| SOLD \| HIDDEN \| EXPIRED \| REMOVED`; active marketplace queries filter `status = AVAILABLE` and `expiresAt > now()`. |
| `Listing.expiresAt` | `DateTime` (non-null) | Indexed with `(status, expiresAt, createdAt)`; expired `AVAILABLE` listings transitioned to `EXPIRED` exclusively by Cron (`reconcileExpiredOrders()`). |

---

### 1.2. `ListingImage`

- **Canonical Location**: `prisma/schema.prisma` (`model ListingImage`)
- **Schema Changes**: None (`url String`, `sha256 String?`, `position Int @default(0)` retained).

| Field (`Entity.field`) | Type & Nullability | Constraints & Validation Rules |
|---|---|---|
| `ListingImage.url` | `String` (non-null) | Max length `2048` characters; MUST start with `https://` or `/`; MUST NOT start with `data:image/` or `javascript:` on new writes (`POST /api/listings`); points to `unicycle-public/listings/<userId>/<uuid>.<ext>` for uploaded photos. Legacy `data:image/` values migrated via `scripts/migrate-base64-images.ts`. |
| `ListingImage.sha256` | `String?` (nullable) | Optional `0x`-prefixed 64-hex-char SHA-256 digest of uploaded compressed image bytes. |

---

### 1.3. `User`

- **Canonical Location**: `prisma/schema.prisma` (`model User`)
- **Schema Changes**: None (`avatarUrl String?`, `studentCardUrl String?` retained).

| Field (`Entity.field`) | Type & Nullability | Constraints & Validation Rules |
|---|---|---|
| `User.avatarUrl` | `String?` (nullable) | Max length `2048` characters when non-null; MUST start with `https://` or `/` (reject `data:image/` and `javascript:` in `PATCH /api/profile`); uploaded avatars stored in `unicycle-public/avatars/<userId>/<uuid>.<ext>`; previous storage object deleted on replacement, removal, or account deletion. |
| `User.studentCardUrl` | `String?` (nullable) | Max length `2048` characters when non-null; for new uploads MUST match `storage://unicycle-private/student-cards/<dbUserId>/<uuid>.<ext>` (ownership prefix enforced in `POST /api/auth/verify-student`; reject `data:image/` and `javascript:`). Transformed to a 15-minute signed URL in `GET /api/admin` responses only. Set to `null` AND physically deleted from `unicycle-private` upon Admin approval/rejection (`verify_student_card`), `.edu.vn` verification override, card re-upload, or account deletion (`DELETE /api/auth/account`). |

---

### 1.4. `Order`

- **Canonical Location**: `prisma/schema.prisma` (`model Order`)
- **Schema Changes**: None.

| Field (`Entity.field`) | Type & Nullability | Constraints & Validation Rules |
|---|---|---|
| `Order.status` | `OrderStatus` enum | `PENDING \| ACCEPTED \| WAITING_CONFIRMATION \| COMPLETED \| AUTO_COMPLETED \| DISPUTED \| REJECTED \| CANCELLED \| EXPIRED`. Exposed via lightweight `GET /api/orders/[id]/status` projection `{ id, status, updatedAt }` without mutation side-effects. |

---

### 1.5. `ChainTx`

- **Canonical Location**: `prisma/schema.prisma` (`model ChainTx`)
- **Schema Changes**: None (`ChainTxStatus.SUBMITTED` already exists in `enum ChainTxStatus`).

| Field (`Entity.field`) | Type & Nullability | Constraints & Validation Rules |
|---|---|---|
| `ChainTx.status` | `ChainTxStatus` enum | `QUEUED \| SUBMITTED \| CONFIRMED \| FAILED \| NEEDS_ATTENTION`. Timeout during `waitForTransactionReceipt` MUST keep `SUBMITTED` (never `CONFIRMED`). |
| `ChainTx.txHash` | `String?` (nullable) | `0x`-prefixed 66-char hex transaction hash persisted immediately when `status` transitions to `SUBMITTED` upon RPC broadcast. |
| `ChainTx.attempts` | `Int` (default `0`) | Incremented on each broadcast attempt; transitions to `NEEDS_ATTENTION` once `attempts >= 3` on revert or dropped-transaction expiration. |
| `ChainTx.submittedAt` | `DateTime?` (nullable) | Timestamp of latest broadcast; used by `reconcileSubmittedChainTxs` to detect mempool drops older than 15 minutes. |
| `ChainTx.confirmedAt` | `DateTime?` (nullable) | Set ONLY when on-chain receipt confirms `status === "success"` (or deterministic simulation in dev without private key). |
| `ChainTx.lastError` | `String?` (nullable) | Truncated to max `500` characters; records timeout note (`"Receipt timeout..."`) or revert/RPC error. |

---

## 2. State Transitions

### 2.1. `ChainTx` Lifecycle (Honest Relayer & Cron Reconciliation)

```text
  [QUEUED]
     │
     │  (processItemChainQueue: broadcast tx)
     ▼
  [SUBMITTED]  <── txHash persisted immediately
     │
     ├── receipt.status == "success" ──────────────────────▶ [CONFIRMED] (confirmedAt = now)
     │
     ├── receipt timeout (20s) ────────────────────────────▶ stays [SUBMITTED] + halt item queue
     │                                                             │
     │                                              (Cron: reconcileSubmittedChainTxs)
     │                                                             ├── receipt success ──▶ [CONFIRMED]
     │                                                             └── reverted or dropped >15m ─┐
     │                                                                                          ▼
     └── receipt.status == "reverted" or RPC error ────────────────────────────────▶ [FAILED] (attempts < 3)
                                                                                       │ (attempts >= 3)
                                                                                       ▼
                                                                             [NEEDS_ATTENTION]
```

### 2.2. Verification Report Statuses (`OnChainVerificationReport.status`)

- `VERIFIED_MATCH`: All 5 checks (`exists`, `commitMatch`, `ownerMatch`, `transferCountMatch`, `flagStatusMatch`) genuinely verified from smart contract state or complete parsed anchor calldata with succeeded receipt.
- `PARTIAL_ANCHOR_VERIFIED`: Legacy Calldata Anchor transaction has a succeeded receipt and valid `UNICYCLE_PASSPORT_V1|...` payload matching `passportId`, `itemCommit`, and `ownerHash` without contradictions, but lacks full `transferCount` / `flagStatus` fields.
- `PENDING_SYNC`: Latest `ChainTx` is `QUEUED` or `SUBMITTED` awaiting block confirmation, and on-chain state is not yet finalized.
- `MISMATCH_DETECTED`: On-chain receipt reverted, fallback calldata missing/unparseable/wrong `passportId`, or any on-chain field contradicts PostgreSQL state.
- `NOT_ANCHORED_YET`: No confirmed or queued transaction exists and contract returns `exists = false`.
- `SIMULATED_MODE`: Contract address unconfigured with no confirmed txHash, or RPC unreachable.
