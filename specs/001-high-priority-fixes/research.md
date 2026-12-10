# Phase 0 Research: High-Priority Architecture Fixes

**Feature**: `001-high-priority-fixes` | **Date**: 2026-12-10

---

## R1: Read-Path Separation, Cron Scheduling & Lightweight Order Status Polling (Item #6)

- **Decision**:
  1. Remove `reconcileExpiredOrders()` from `GET /api/listings`, `GET /api/orders`, `GET /api/orders/[id]`, and `GET /api/admin`, and remove `reconcileBlindReviews48h()` from `GET /api/profile`.
  2. Add `vercel.json` scheduling `GET /api/cron/reconcile` at `"0 2 * * *"` (confirmed Vercel Hobby limit: max 1/day) paired with `.github/workflows/cron-reconcile.yml` (`*/15 * * * *` + `workflow_dispatch`) for free 15-minute reconciliation using `APP_URL` and `CRON_SECRET` secrets.
  3. Enforce `CRON_SECRET` fail-closed behavior in `GET /api/cron/reconcile` when `NODE_ENV === "production"` (HTTP `500` if env var missing, `401` on bearer/query mismatch) and document `CRON_SECRET` in `.env.example`.
  4. Add `GET /api/orders/[id]/status` querying only `{ id, status, buyerId, sellerId, updatedAt }` with `Cache-Control: no-store`, and update `HandoverQrModal` to poll it every 4 seconds (stopping automatically on expiry or terminal state).

- **Rationale**:
  - `HandoverQrModal` previously polled `GET /api/orders/[id]` every 4 seconds, triggering full order/listing/item/review joins and `reconcileExpiredOrders()` on every tick.
  - Separating mutation sweeps out of `GET` satisfies Constitution Principle IV (read-only `GET` handlers) and drops per-poll DB load to a single indexed primary-key lookup.

- **Alternatives Considered**:
  - *WebSockets / Supabase Realtime*: Overkill for a single 15-minute QR handover session and adds subscription lifecycle complexity on serverless deployments.
  - *Keeping lazy reconcile behind an in-memory cooldown*: Unreliable across multiple Vercel serverless instances and still violates `GET` read-only semantics.

---

## R2: Honest Blockchain Relayer/Verifier & Next.js `after()` (Item #8)

- **Decision**:
  1. In `lib/blockchain/relayer.ts`, persist `txHash` with `status: "SUBMITTED"` immediately when `writeContract` or `sendCalldataAnchor` returns a hash. Wait up to `20_000ms` via `publicClient.waitForTransactionReceipt`:
     - On `receipt.status === "success"` → update `status = "CONFIRMED"`, `confirmedAt = new Date()`, `lastError = null`.
     - On `receipt.status === "reverted"` → throw error so the transaction moves to `FAILED` (or `NEEDS_ATTENTION` when `attempts >= 3`).
     - On timeout (`WaitForTransactionReceiptTimeoutError`) → preserve `status = "SUBMITTED"` with `txHash` and stop processing subsequent queued transactions for the same `itemId` to preserve nonce/event ordering (`REGISTER` before `TRANSFER`).
  2. Add `reconcileSubmittedChainTxs(limit = 10)` in `lib/blockchain/relayer.ts` and invoke it at the start of `GET /api/cron/reconcile` to check `getTransactionReceipt` for `SUBMITTED` records; if missing from mempool (`TransactionNotFoundError`) after 15 minutes from `submittedAt`, transition to `FAILED`/`NEEDS_ATTENTION` for retry.
  3. Extend `buildCalldataAnchorHex` to include `transfers` and `flagged` fields when falling back to Calldata Anchor, and add `parseCalldataAnchor(inputHex)` (using `viem`'s `hexToString`) in `lib/blockchain/verifier.ts`.
  4. In `verifyPassportOnChain`, require both `getTransaction` and `getTransactionReceipt` (`receipt.status === "success"`) plus `parseCalldataAnchor` validation on fallback checks. Return `MISMATCH_DETECTED` if invalid/mismatched, `PARTIAL_ANCHOR_VERIFIED` if legacy calldata anchors match present fields (`exists`, `commit`, `owner`) without contradictions but lack `transfers`/`flagged`, `PENDING_SYNC` if latest tx is `SUBMITTED`, and `VERIFIED_MATCH` only when all 5 checks pass on-chain. Update `PassportClient` badge rendering for `PARTIAL_ANCHOR_VERIFIED`.
  5. Use Next.js 16 `after()` from `"next/server"` (verified in `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/after.md`) in `POST /api/listings`, `POST /api/orders/[id]/handover`, and `PATCH /api/orders/[id]` (`confirm_handover`) to run `processItemChainQueue` asynchronously after returning HTTP response (`chainSyncStatus: "QUEUED"`).

- **Rationale**:
  - `after()` is stable in Next.js 16.4.5 and supported in Route Handlers on Node.js and Vercel (`waitUntil`), removing 20–25s RPC stalls from user-facing mutations while keeping the Outbox `ChainTx` table authoritative.
  - Honest receipt & calldata verification prevents false-positive `CONFIRMED` and `VERIFIED_MATCH` 5/5 states.

- **Alternatives Considered**:
  - *Fire-and-forget unawaited Promise without `after()`*: Vercel serverless freezes/terminates execution contexts once the HTTP response closes, causing dropped Relayer broadcasts.
  - *External queue (Upstash/BullMQ)*: Adds external infrastructure dependency when `ChainTx` + `after()` + `/api/cron/reconcile` already implements a transactional outbox.

---

## R3: PostgreSQL Vietnamese Search, `multiOwner` & Pagination (Item #7)

- **Decision**:
  1. Add `searchText String @default("")` and `@@index([status, expiresAt, createdAt])` to `Listing` in `prisma/schema.prisma`, plus optional Supabase SQL for `pg_trgm` GIN index (`idx_listing_search_text_trgm`).
  2. Create `lib/utils/listing-search.ts` with `buildListingSearchText(...)` (concatenating `title`, `description`, `categoryName`, `schoolName`, `schoolShortName` normalized via `removeVietnameseTones`) and `tokenizeSearchQuery(q)` (up to 8 normalized whitespace tokens).
  3. Populate `searchText` in `POST /api/listings`, `PATCH /api/listings/[id]` (`update_info`), `prisma/seed.ts`, and `scripts/backfill-search-text.ts`.
  4. Consolidate querying in `queryMarketplaceListings(filters)` in `lib/data/marketplace.ts`, shared by SSR loaders (`app/products/page.tsx`, `app/search/page.tsx`, `app/categories/[slug]/page.tsx`) and `GET /api/listings`:
     - Multi-token `AND` search on `searchText: { contains: token }`.
     - `multiOwner`: PostgreSQL relation filter `item: { owners: { some: { seq: { gte: 2 } } } }`.
     - `goc-0d-cho-tang`, `conditions` (`A`/`B`/`C`), `campus`, `minPrice`/`maxPrice`, `hasPassport`, `verifiedOnly` all translated to Prisma `where` clauses.
     - Deterministic SQL `orderBy` with tie-breaker `{ id: "desc" }`.
     - Offset pagination (`page`, `limit` default 24 max 50) returning `{ listings, total, page, limit, totalPages, hasMore }`.
  5. Update `ProductsExplorer` to query `/api/listings` (300ms debounce + `AbortController`) and support "Xem thêm" pagination.

- **Rationale**:
  - Storing pre-normalized `searchText` avoids requiring custom PostgreSQL extensions before basic `contains` queries work, while seamlessly accelerating with `pg_trgm` GIN when enabled in Supabase.
  - `owners.some({ seq: { gte: 2 } })` maps directly to `PassportOwner`'s `@@unique([itemId, seq])` index because sequence numbers start at `1`.

- **Alternatives Considered**:
  - *PostgreSQL `unaccent()` via `$queryRaw` everywhere*: Forces duplicating all Prisma relation joins (`school`, `category`, `seller`, `item.owners`, `images`) and type-mapping in raw SQL, losing Prisma type safety.
  - *Cursor-only pagination*: Complicates `verified_priority` multi-column sorting (`isStudentVerified DESC, createdAt DESC, id DESC`) and total-page UI display compared to bounded offset pagination (`page`/`limit`).

---

## R4: Supabase Object Storage & Physical Deletion (Item #5)

- **Decision**:
  1. Create `lib/storage/supabase-storage.ts` using `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (no hardcoded URLs; remove hardcoded fallback URL in `lib/supabase.ts`).
  2. Partition storage into two buckets:
     - `unicycle-public` (public): `listings/<userId>/<uuid>.<ext>` and `avatars/<userId>/<uuid>.<ext>`.
     - `unicycle-private` (private, Decree 13/2023/NĐ-CP): `student-cards/<userId>/<uuid>.<ext>`, persisted in DB as `storage://unicycle-private/<path>`.
  3. Provide `POST /api/uploads/image` (`multipart/form-data` with `file` and `purpose`), validating magic bytes (JPEG/PNG/WEBP) and size caps (`avatar <= 1MB`, `listing`/`student_card <= 3MB`) and lazily running `ensureBucketExists` once per process.
  4. Update `SellForm`, `VerifyStudentClient`, and `ProfileClient` to preview compressed blobs via `URL.createObjectURL(blob)` (revoking on remove/unmount) and upload via `lib/utils/upload-image-client.ts` only during form submission.
  5. Reject `data:image/` and `javascript:` URLs in `POST /api/listings`, `PATCH /api/profile`, and `POST /api/auth/verify-student` (enforcing `storage://unicycle-private/student-cards/<dbUserId>/` ownership prefix on student card submissions).
  6. Update `GET /api/admin` to resolve 15-minute signed URLs via `createPrivateSignedUrl`, and invoke `deleteStorageObject`/`deleteStorageObjects` on admin `verify_student_card` (approve & reject), `edu_email` verification override, card re-upload, avatar replacement/removal, `DELETE /api/auth/account`, and `DELETE /api/listings/[id]`.
  7. Provide idempotent `scripts/migrate-base64-images.ts` (`--dry-run` supported) to migrate existing Base64 blobs in PostgreSQL.

- **Rationale**:
  - Two buckets isolate public marketplace assets from sensitive student ID cards, ensuring student ID links never remain publicly guessable and expire after 15 minutes in Admin review.
  - Upload-on-submit avoids orphan objects in Supabase Storage when users abandon forms midway.

- **Alternatives Considered**:
  - *Cloudflare R2*: Requires introducing new AWS S3 SDK dependencies and R2 credentials not currently present in `.env` or `package.json`, whereas `@supabase/supabase-js` and `SUPABASE_SERVICE_ROLE_KEY` are already configured.
  - *Single public bucket with unguessable UUIDs*: Fails strict privacy hygiene under Decree 13/2023/NĐ-CP because leaked URLs remain permanently accessible without authentication.
