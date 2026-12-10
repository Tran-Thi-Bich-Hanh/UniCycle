# Feature Specification: High-Priority Architecture Fixes (Storage, Cron, Search, Honest Web3)

**Feature Branch**: `001-high-priority-fixes`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "Fix architecture High-priority items 5, 6, 7, 8: Supabase Storage with physical deletion, Cron reconcile separation and lightweight order status polling, PostgreSQL Vietnamese search with multiOwner and pagination, and honest Avalanche Fuji Relayer/Verifier with Next.js after()"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Read-Only Endpoints, Scheduled Cron Reconciliation & Lightweight Handover Polling (Priority: P1)

When buyers or sellers browse listings, inspect orders, open the admin dashboard, or poll handover completion while displaying the 15-minute QR modal, `GET` endpoints perform no background mutation sweeps. Expired order/listing/review reconciliation runs exclusively on a scheduled Cron route secured by `CRON_SECRET`, while the QR modal polls a minimal status-only endpoint.

**Why this priority**: Eliminates repeated full-table mutation scans (`reconcileExpiredOrders()`) triggered every 4 seconds per open QR modal and on every read request, preventing connection pool and CPU exhaustion under concurrent usage.

**Independent Test**: Open `HandoverQrModal` and inspect network requests: polling calls only `GET /api/orders/[id]/status` returning `{ id, status, updatedAt }`; invoke `GET /api/listings`, `GET /api/orders`, `GET /api/orders/[id]`, `GET /api/admin`, `GET /api/profile` and verify zero reconciliation DB writes occur; invoke `GET /api/cron/reconcile` with `Authorization: Bearer <CRON_SECRET>` and verify timeout/review reconciliation executes.

**Acceptance Scenarios**:

1. **Given** a seller opens `HandoverQrModal` for an `ACCEPTED` order, **When** the client polls every 4 seconds, **Then** it requests `GET /api/orders/[id]/status`, receives only `{ id, status, updatedAt }` with `Cache-Control: no-store`, and stops polling automatically once the QR expires or the order reaches a terminal state (`COMPLETED`, `AUTO_COMPLETED`, `CANCELLED`, `EXPIRED`).
2. **Given** an unauthenticated user or a third party who is neither buyer, seller, nor `ADMIN` requests `GET /api/orders/[id]/status`, **When** the handler evaluates authorization, **Then** it returns HTTP `401` (unauthenticated) or `403` (unauthorized).
3. **Given** a client requests `GET /api/listings`, `GET /api/orders`, `GET /api/orders/[id]`, `GET /api/admin`, or `GET /api/profile`, **When** the response is served, **Then** neither `reconcileExpiredOrders()` nor `reconcileBlindReviews48h()` is executed on the read path.
4. **Given** `vercel.json` schedules daily `/api/cron/reconcile` (`0 2 * * *` for Vercel Hobby) alongside `.github/workflows/cron-reconcile.yml` (`*/15 * * * *`) and `NODE_ENV === "production"`, **When** `/api/cron/reconcile` is called without a valid `CRON_SECRET` (or `CRON_SECRET` is unset in production), **Then** the request is rejected (`401` or `500`), whereas a valid `Bearer <CRON_SECRET>` triggers order/listing/review reconciliation and pending chain transaction processing.

---

### User Story 2 - Truthful Blockchain Relayer/Verifier & Non-Blocking Background Sync (Priority: P1)

When a student creates a listing with a Digital Product Passport or completes a handover (`POST /api/listings`, `POST /api/orders/[id]/handover`, `PATCH /api/orders/[id]` `confirm_handover`), the HTTP response returns immediately after committing the PostgreSQL transaction while the blockchain Relayer executes in the background via Next.js `after()`. On-chain verification and Cron reconciliation report exact blockchain truth without fabricating `CONFIRMED` or 5/5 `VERIFIED_MATCH` statuses.

**Why this priority**: Eliminates up to 25-second synchronous HTTP stalls on listing creation and handover confirmation, and closes integrity bugs where timed-out transactions were marked `CONFIRMED` and unparsed fallback transactions claimed 5/5 `VERIFIED_MATCH`.

**Independent Test**: Create a listing via `POST /api/listings` and verify HTTP `201` returns immediately with `chainSyncStatus: "QUEUED"` while `ChainTx` subsequently advances asynchronously; verify a receipt timeout keeps `ChainTx.status = "SUBMITTED"` with persisted `txHash` until Cron confirms or marks `FAILED`/`NEEDS_ATTENTION`; verify `GET /api/passport/[id]/verify` returns `MISMATCH_DETECTED` for invalid/mismatched calldata and `PARTIAL_ANCHOR_VERIFIED` for legacy partial calldata anchors.

**Acceptance Scenarios**:

1. **Given** a student submits a valid listing or confirms QR/two-sided handover, **When** PostgreSQL commits the business records and `ChainTx (QUEUED)`, **Then** the route schedules `processItemChainQueue` inside Next.js `after()` and immediately returns HTTP `201`/`200` with `txHash: null`, `snowtraceUrl: null`, and `chainSyncStatus: "QUEUED"`.
2. **Given** the Relayer broadcasts a transaction and receives a `txHash`, **When** waiting up to 20 seconds for the receipt times out, **Then** `ChainTx` persists `txHash` and remains in `status = "SUBMITTED"` (never `CONFIRMED`), halting dependent queued transactions for that `itemId` until the receipt settles.
3. **Given** the Relayer receives a transaction receipt with `status === "reverted"`, **When** updating `ChainTx`, **Then** it transitions the record to `FAILED` (or `NEEDS_ATTENTION` once `attempts >= 3`) with the error recorded.
4. **Given** `GET /api/cron/reconcile` runs while `ChainTx` records are in `SUBMITTED` status, **When** `reconcileSubmittedChainTxs` checks receipts on Avalanche Fuji RPC, **Then** succeeded receipts transition to `CONFIRMED`, reverted receipts transition to `FAILED`/`NEEDS_ATTENTION`, and transactions missing from mempool (`TransactionNotFoundError`) after 15 minutes transition to `FAILED`/`NEEDS_ATTENTION` for retry.
5. **Given** `verifyPassportOnChain` falls back to checking `getTransaction` because the contract registry did not verify the passport, **When** it inspects the transaction receipt and parses `input` calldata (`UNICYCLE_PASSPORT_V1|...`), **Then** it returns `MISMATCH_DETECTED` if the receipt failed or calldata is missing/mismatched, `PARTIAL_ANCHOR_VERIFIED` if present anchored fields (`exists`, `commit`, `owner`) match without contradictions but `transferCount`/`flagStatus` are absent from legacy calldata, and `VERIFIED_MATCH` only when all 5 criteria are genuinely verified on-chain.

---

### User Story 3 - Full-Database Vietnamese Search, Multi-Owner Filter & Server Pagination (Priority: P2)

Students searching by Vietnamese keywords (with or without diacritics, single or multiple terms), filtering by multi-owner heritage (`multiOwner=true`), category, campus, price, condition, or sorting/paginating browse the entire active marketplace in PostgreSQL without missing items beyond the newest 50 records.

**Why this priority**: Currently `GET /api/listings` fetches only `take: 50` newest rows and filters `q` and `multiOwner` in Node.js memory, causing silent search omissions once active listings exceed 50.

**Independent Test**: Seed or create >50 active listings where older listings match an accent-stripped query (e.g., `"casio ktx b"`) or have >=2 `PassportOwner` records; query `GET /api/listings?q=casio+ktx+b&multiOwner=true&page=1&limit=24` and verify matching older listings are returned accurately with `{ listings, total, page, limit, totalPages, hasMore }`.

**Acceptance Scenarios**:

1. **Given** a listing is created, updated via `PATCH /api/listings/[id]` (`update_info`), or seeded, **When** persisted to PostgreSQL, **Then** `Listing.searchText` stores the lowercase accent-stripped concatenation of `title`, `description`, `category.name`, `school.name`, and `school.shortName`.
2. **Given** a user searches `q` (e.g., `"giáo trình ktx b"` or `"giao trinh ktx b"`) and/or `multiOwner=true`, **When** `GET /api/listings` or SSR loaders query `queryMarketplaceListings`, **Then** every tokenized keyword is matched via PostgreSQL `searchText` `contains`, `multiOwner` is filtered in SQL via `item.owners.some({ seq: { gte: 2 } })`, sorting executes in SQL with deterministic tie-breaker `{ id: "desc" }`, and pagination applies `skip`/`take` alongside `count({ where })`.
3. **Given** a user interacts with filters, search bar, sort selector, or "Xem thêm" pagination in `ProductsExplorer`, **When** criteria change, **Then** the client fetches `/api/listings` (debounced 300ms with `AbortController`) and displays real database `total` and `hasMore` pagination controls.

---

### User Story 4 - Supabase Object Storage for Images & Decree 13 Physical Deletion (Priority: P2)

Listing photos, user avatars, and student ID cards are compressed on the client and uploaded as binary files to Supabase Storage (`unicycle-public` for listings/avatars, `unicycle-private` for student ID cards). PostgreSQL stores only short public URLs or internal `storage://` references, rejects new Base64 payloads, serves student ID cards to admins via short-lived 15-minute signed URLs, and physically deletes files from buckets upon approval, rejection, replacement, account deletion, or listing deletion.

**Why this priority**: Removes multi-megabyte Base64 blobs from PostgreSQL and API payloads (preventing Vercel 4.5MB response payload limits and DB bloat) while enforcing Vietnam Decree 13/2023/NĐ-CP physical deletion of student ID cards.

**Independent Test**: Upload listing photos in `SellForm`, update avatar in `ProfileClient`, and submit a student ID card in `VerifyStudentClient`; confirm PostgreSQL stores only `https://...` or `storage://unicycle-private/student-cards/<userId>/...`, confirm `GET /api/admin` renders the card via signed URL, and confirm approving/rejecting the card removes the physical object from `unicycle-private` as well as setting `User.studentCardUrl = null`.

**Acceptance Scenarios**:

1. **Given** an authenticated user uploads a JPEG/PNG/WEBP file to `POST /api/uploads/image` with `purpose` (`listing`, `avatar`, or `student_card`), **When** magic bytes and size limits (`avatar <= 1MB`, `listing`/`student_card <= 3MB`) pass, **Then** the server stores the object in `unicycle-public` (for `listing`/`avatar`) or `unicycle-private` (for `student_card`) and returns `{ url, storageRef, sha256, size }`.
2. **Given** a user fills out `SellForm`, `ProfileClient`, or `VerifyStudentClient`, **When** selecting local images, **Then** previews use local `URL.createObjectURL(blob)` without uploading until form submission, and blob URLs are revoked on removal/unmount to prevent orphan files in Storage and memory leaks.
3. **Given** an API client sends `data:image/...` Base64 or `javascript:` URLs to `POST /api/listings`, `PATCH /api/profile`, or `POST /api/auth/verify-student`, **When** validated, **Then** the API rejects the request with HTTP `400`; `POST /api/auth/verify-student` also enforces that `storage://unicycle-private/student-cards/<dbUserId>/...` belongs to the authenticated user.
4. **Given** an Admin views `GET /api/admin`, **When** pending student ID cards exist, **Then** `studentCardUrl` values are transformed into 15-minute signed URLs via `createPrivateSignedUrl`; when the Admin approves or rejects a card (`verify_student_card`), or when a user verifies via `edu_email`, re-uploads a new card, changes/removes an avatar, deletes their account (`DELETE /api/auth/account`), or deletes a listing (`DELETE /api/listings/[id]`), **Then** the corresponding object(s) in Supabase Storage are physically deleted.
5. **Given** legacy Base64 rows exist in `ListingImage.url`, `User.avatarUrl`, or `User.studentCardUrl`, **When** `scripts/migrate-base64-images.ts` is executed (supporting `--dry-run`), **Then** all legacy `data:image/` values are uploaded to the appropriate bucket and replaced in PostgreSQL with short URLs or `storage://` references.

### Edge Cases

- **Vercel Plan Cron Limits**: On the confirmed **Vercel Hobby** plan, `vercel.json` uses a daily schedule (`0 2 * * *`) paired with `.github/workflows/cron-reconcile.yml` (`*/15 * * * *` + `workflow_dispatch`) invoking `/api/cron/reconcile` with `CRON_SECRET` (no-op gracefully if `APP_URL`/`CRON_SECRET` GitHub secrets are not yet configured).
- **Missing `CRON_SECRET` in Production**: If `NODE_ENV === "production"` and `CRON_SECRET` is unset, `GET /api/cron/reconcile` MUST fail closed (`500`) rather than executing unprotected.
- **Dropped Blockchain Transactions**: If a `SUBMITTED` transaction stays unconfirmed on Fuji RPC and `getTransaction` throws `TransactionNotFoundError` after 15 minutes from `submittedAt`, Cron marks it `FAILED` (or `NEEDS_ATTENTION` at `attempts >= 3`) so it is retried cleanly rather than stuck in `SUBMITTED` forever.
- **Legacy Calldata Anchors**: Older anchor transactions lacking `transfers=` or `flagged=` fields must never be misclassified as `VERIFIED_MATCH` 5/5 or falsely flagged as `MISMATCH_DETECTED` when `exists`, `commit`, and `owner` match — they map to `PARTIAL_ANCHOR_VERIFIED`.
- **Orphaned Storage Cleanup Failures**: Best-effort bucket deletions (`deleteStorageObject`) after DB commits must log warnings on network failure without crashing or rolling back already-committed business operations (e.g., student approval or account deletion).
- **Empty or Multi-Token Queries**: Queries with extra whitespace, punctuation, or mixed diacritics (e.g., `"  máy   tính casio  "`) must normalize cleanly and fall back to listing all active items when empty.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST provide `GET /api/orders/[id]/status` returning only `{ id, status, updatedAt }` with `Cache-Control: no-store`, restricted to `buyerId`, `sellerId`, or `ADMIN`.
- **FR-002**: `HandoverQrModal` MUST poll `GET /api/orders/[id]/status` instead of `GET /api/orders/[id]`, and MUST stop polling when expired or in a terminal order status.
- **FR-003**: System MUST remove `reconcileExpiredOrders()` and `reconcileBlindReviews48h()` from all `GET` endpoints (`/api/listings`, `/api/orders`, `/api/orders/[id]`, `/api/admin`, `/api/profile`), configure `vercel.json` daily Cron (`0 2 * * *` for Vercel Hobby), and add `.github/workflows/cron-reconcile.yml` (`*/15 * * * *`) targeting `/api/cron/reconcile`.
- **FR-004**: `GET /api/cron/reconcile` MUST enforce `CRON_SECRET` authorization in production (failing closed with HTTP `500` if unset and `401` on mismatch) and document `CRON_SECRET` in `.env.example`.
- **FR-005**: `POST /api/listings`, `POST /api/orders/[id]/handover`, and `PATCH /api/orders/[id]` (`confirm_handover`) MUST execute `processItemChainQueue()` asynchronously via Next.js `after()` and return immediately with `chainSyncStatus: "QUEUED"`.
- **FR-006**: Relayer (`lib/blockchain/relayer.ts`) MUST persist `txHash` with `status: "SUBMITTED"` immediately after broadcast, mark `CONFIRMED` ONLY when `receipt.status === "success"`, mark `FAILED`/`NEEDS_ATTENTION` when `receipt.status === "reverted"`, and keep `SUBMITTED` on receipt timeout while halting subsequent dependent transactions for the item.
- **FR-007**: Relayer MUST provide `reconcileSubmittedChainTxs(limit)` invoked by `/api/cron/reconcile` to finalize `SUBMITTED` transactions (confirming succeeded receipts, failing reverted ones or those missing from mempool past 15 minutes).
- **FR-008**: Verifier (`lib/blockchain/verifier.ts`) MUST verify transaction receipts (`status === "success"`) and parse `UNICYCLE_PASSPORT_V1|...` calldata (`parseCalldataAnchor`) on fallback `getTransaction` checks, returning `MISMATCH_DETECTED`, `PARTIAL_ANCHOR_VERIFIED`, `PENDING_SYNC`, or `VERIFIED_MATCH` truthfully; `PassportClient` MUST display `PARTIAL_ANCHOR_VERIFIED` accurately.
- **FR-009**: `Listing` schema MUST include `searchText` populated on create, update (`update_info`), seed, and backfill (`scripts/backfill-search-text.ts`) using normalized accent-stripped lowercase text (`title`, `description`, `category.name`, `school.name`, `school.shortName`).
- **FR-010**: `queryMarketplaceListings` and `GET /api/listings` MUST perform multi-token `searchText` filtering, `multiOwner` relation filtering (`item.owners.some({ seq: { gte: 2 } })`), category/campus/price/condition/verified/passport filtering, deterministic SQL sorting, and offset pagination (`page`, `limit`, `total`, `totalPages`, `hasMore`) directly in PostgreSQL.
- **FR-011**: SSR catalog pages (`/products`, `/search`, `/categories/[slug]`) and `ProductsExplorer` MUST use PostgreSQL-filtered queries and support debounced API filtering (`AbortController`) and "Xem thêm" pagination.
- **FR-012**: System MUST provide `lib/storage/supabase-storage.ts` managing `unicycle-public` (public) and `unicycle-private` (private) buckets using environment variables only (removing hardcoded Supabase URLs from `lib/supabase.ts`).
- **FR-013**: System MUST provide authenticated `POST /api/uploads/image` accepting `multipart/form-data` (`file`, `purpose`), validating magic bytes (JPEG/PNG/WEBP) and size caps (`avatar <= 1MB`, `listing`/`student_card <= 3MB`).
- **FR-014**: `SellForm`, `VerifyStudentClient`, and `ProfileClient` MUST preview compressed local images via `URL.createObjectURL(blob)` and upload binaries to `POST /api/uploads/image` only upon form submission.
- **FR-015**: `POST /api/listings`, `PATCH /api/profile`, and `POST /api/auth/verify-student` MUST reject `data:image/` Base64 and `javascript:` URLs, enforce max URL length `2048`, and validate user-scoped ownership (`student-cards/<dbUserId>/`) for private student card references.
- **FR-016**: `GET /api/admin` MUST convert private `storage://unicycle-private/...` student card references into 15-minute signed URLs.
- **FR-017**: System MUST physically delete storage objects via `deleteStorageObject`/`deleteStorageObjects` upon admin student card approval/rejection (`verify_student_card`), `.edu.vn` override, card re-upload, avatar replacement/removal, account deletion (`DELETE /api/auth/account`), and listing deletion (`DELETE /api/listings/[id]`).
- **FR-018**: System MUST provide an idempotent `scripts/migrate-base64-images.ts` script (with `--dry-run`) to migrate existing Base64 blobs in PostgreSQL to Supabase Storage.

### Key Entities

- **Listing**: Marketplace offer linked to optional `Item`, `Category`, `School`, and `User` (`seller`); gains `searchText` for accent-insensitive PostgreSQL search and composite index `(status, expiresAt, createdAt)`.
- **ListingImage**: Image record belonging to `Listing`; `url` stores short `https://` or `/` URLs (`<= 2048` chars) pointing to `unicycle-public` or static assets.
- **User**: Platform member; `avatarUrl` stores short public URL or `null`, and `studentCardUrl` stores `storage://unicycle-private/student-cards/<userId>/<uuid>.<ext>` strictly while pending review, cleared to `null` upon approval, rejection, or deletion.
- **Order**: Handover transaction between `buyer` and `seller`; exposes lightweight projection `{ id, status, updatedAt }` for polling.
- **ChainTx**: Blockchain outbox entry on `Item`; transitions through `QUEUED -> SUBMITTED -> CONFIRMED | FAILED -> NEEDS_ATTENTION` with persisted `txHash` during `SUBMITTED`.

### Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: `HandoverQrModal` polling payload via `GET /api/orders/[id]/status` is under 300 bytes JSON and triggers 0 reconciliation write queries.
- **SC-002**: `GET /api/listings`, `GET /api/orders`, `GET /api/orders/[id]`, `GET /api/admin`, and `GET /api/profile` execute zero mutation queries on read.
- **SC-003**: `POST /api/listings` and `POST /api/orders/[id]/handover` respond without blocking on the 20–25s Avalanche Fuji receipt wait (`after()` background execution).
- **SC-004**: Zero `ChainTx` records are marked `CONFIRMED` on receipt timeout or transaction revert, and `verifyPassportOnChain` never returns `VERIFIED_MATCH` 5/5 for unparsed or mismatched fallback transactions.
- **SC-005**: Search queries with or without Vietnamese accents and `multiOwner=true` return matching active listings across the entire database beyond the newest 50 items with accurate `total` and `hasMore`.
- **SC-006**: Newly created listings, avatars, and student cards store zero `data:image/` Base64 strings in PostgreSQL, and approving/rejecting a student card removes the object from `unicycle-private` in Supabase Storage.

## Assumptions

- **Object Storage Provider**: Confirmed **Supabase Storage** (`unicycle-public` + `unicycle-private`) because `@supabase/supabase-js` and Supabase service credentials are already configured in `.env` and `next.config.ts`.
- **Vercel Cron Frequency**: Confirmed **Vercel Hobby** tier — `vercel.json` uses `"0 2 * * *"` (daily), paired with `.github/workflows/cron-reconcile.yml` (`*/15 * * * *`) for 15-minute reconciliation once `APP_URL` and `CRON_SECRET` repository secrets are set.
- **Existing Legacy Data**: Existing Base64 rows in development/production databases will remain readable until `scripts/migrate-base64-images.ts` is run, after which `createPrivateSignedUrl` and UI components only encounter Storage URLs/refs.
