# Tasks: High-Priority Architecture Fixes (Storage, Cron, Search, Honest Web3)

**Input**: Design documents from `specs/001-high-priority-fixes/`

**Prerequisites**: [plan.md](./plan.md) (required), [spec.md](./spec.md) (required), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/api-contracts.md](./contracts/api-contracts.md)

**Workflow Rule (`AGENTS.md` & Constitution VI)**: Work is split into **5 Atomic Tasks** (`Task 1`, `Task 2`, `Task 3`, `Task 4A`, `Task 4B`). Implement ONE atomic task at a time, run the full verification gate (`npx prisma generate; npm run lint; npx tsc --noEmit; npm run build`), provide clear commit instructions, and STOP for user acceptance before starting the next task.

---

## Phase 1: Task 1 (US1 / Item #6) — Read-Only Endpoints, Cron Scheduling & Lightweight Order Status Polling

**Goal**: Remove `reconcileExpiredOrders()` and `reconcileBlindReviews48h()` from all `GET` routes, schedule `/api/cron/reconcile` for Vercel Hobby (`0 2 * * *`) + GitHub Actions (`*/15 * * * *`), enforce `CRON_SECRET` fail-closed in production, and serve lightweight `Order.status` polling via `GET /api/orders/[id]/status`.

**Independent Test**: Open `HandoverQrModal` and verify DevTools Network polls only `GET /api/orders/[id]/status` (`{ id, status, updatedAt }`), stopping automatically on expiry or terminal status; verify `/api/cron/reconcile` auth and execution; verify zero reconciliation calls on `GET` routes.

- [x] T001 [P] [US1] Create `vercel.json` with Hobby-compatible daily cron schedule (`0 2 * * *`) for `/api/cron/reconcile`
- [x] T002 [P] [US1] Create `.github/workflows/cron-reconcile.yml` (`*/15 * * * *` and `workflow_dispatch`) calling `/api/cron/reconcile` with `APP_URL` and `CRON_SECRET` secrets (gracefully skipping when unconfigured)
- [x] T003 [P] [US1] Document `CRON_SECRET` in `.env.example` and enforce production fail-closed `crypto.timingSafeEqual` verification in `app/api/cron/reconcile/route.ts`
- [x] T004 [P] [US1] Create lightweight read-only `app/api/orders/[id]/status/route.ts` projecting `Order.status` (per `data-model.md` `Order.status`: `{ id, status, updatedAt }` with `Cache-Control: no-store`, participant/admin auth)
- [x] T005 [US1] Update `components/orders/HandoverQrModal.tsx` to poll `/api/orders/[id]/status` and stop polling when `isExpired` or terminal `Order.status` (`COMPLETED`, `AUTO_COMPLETED`, `CANCELLED`, `EXPIRED`, `REJECTED`) is reached (depends on T004)
- [x] T006 [US1] Remove `reconcileExpiredOrders()` from `app/api/listings/route.ts`, `app/api/orders/route.ts`, `app/api/orders/[id]/route.ts`, `app/api/admin/route.ts`, and remove `reconcileBlindReviews48h()` from `app/api/profile/route.ts`
- [x] T007 [US1] Run verification gate (`npx prisma generate; npm run lint; npx tsc --noEmit; npm run build`) for Task 1

**Checkpoint (Task 1)**: Stop and submit Task 1 for user review & commit before starting Task 2.

---

## Phase 2: Task 2 (US2 / Item #8) — Honest Blockchain Relayer/Verifier & Next.js `after()`

**Goal**: Make `ChainTx` status truthful (`SUBMITTED` with persisted `txHash` on broadcast and receipt timeout, `FAILED`/`NEEDS_ATTENTION` on revert or mempool drop >15m), verify fallback calldata accurately (`parseCalldataAnchor` + `PARTIAL_ANCHOR_VERIFIED`), and push Relayer execution into Next.js `after()`.

**Independent Test**: `POST /api/listings` and `POST /api/orders/[id]/handover` return immediately with `chainSyncStatus: "QUEUED"` while `after()` runs `processItemChainQueue`; receipt timeouts preserve `ChainTx.status = SUBMITTED`; `GET /api/cron/reconcile` finalizes `SUBMITTED` rows; `GET /api/passport/[id]/verify` never fakes `VERIFIED_MATCH` 5/5.

- [x] T008 [US2] Update `lib/blockchain/relayer.ts` to persist `ChainTx.txHash` under `ChainTx.status = SUBMITTED` immediately on broadcast, keep `SUBMITTED` with `ChainTx.lastError` (<= 500 chars) on 20s receipt timeout (halting dependent queued txs for the item), transition reverted txs to `FAILED`/`NEEDS_ATTENTION` (`ChainTx.attempts >= 3`), include `transfers`/`flagged` in `buildCalldataAnchorHex`, and add `reconcileSubmittedChainTxs(limit)` (per `data-model.md` `ChainTx.*`)
- [x] T009 [US2] Wire `reconcileSubmittedChainTxs(10)` into `app/api/cron/reconcile/route.ts` before pending queue retries (depends on T008)
- [x] T010 [US2] Update `lib/blockchain/verifier.ts` to check `getTransactionReceipt` (`status === "success"`), parse `UNICYCLE_PASSPORT_V1|...` calldata via `parseCalldataAnchor`, return `MISMATCH_DETECTED` / `PARTIAL_ANCHOR_VERIFIED` / `PENDING_SYNC` / `VERIFIED_MATCH` truthfully, and update `components/passport/PassportClient.tsx` badge UI for `PARTIAL_ANCHOR_VERIFIED`
- [x] T011 [P] [US2] Move `processItemChainQueue` into Next.js `after()` in `app/api/listings/route.ts` (`POST`), `app/api/orders/[id]/handover/route.ts` (`POST`), and `app/api/orders/[id]/route.ts` (`PATCH` `confirm_handover`), returning `chainSyncStatus: "QUEUED"`, and add async sync note in `components/sell/SellForm.tsx`
- [x] T012 [US2] Run verification gate (`npx prisma generate; npm run lint; npx tsc --noEmit; npm run build`) for Task 2

**Checkpoint (Task 2)**: Stop and submit Task 2 for user review & commit before starting Task 3.

---

## Phase 3: Task 3 (US3 / Item #7) — PostgreSQL Vietnamese Search, `multiOwner` Filter & Pagination

**Goal**: Move accent-stripped Vietnamese search (`Listing.searchText`), `multiOwner` relation filtering, sorting, and offset pagination (`page`/`limit`/`total`/`hasMore`) into PostgreSQL across SSR pages, API, and `ProductsExplorer`.

**Independent Test**: Seed/backfill >50 listings and verify `GET /api/listings?q=...&multiOwner=true&page=1&limit=24` returns matching listings older than the newest 50 with accurate `total` and `hasMore`.

- [x] T013 [US3] Add `Listing.searchText` (`String @default("")`) and `@@index([status, expiresAt, createdAt])` to `prisma/schema.prisma` (per `data-model.md` `Listing.searchText`, `Listing.status`, `Listing.expiresAt`) and run `npx prisma db push`
- [x] T014 [P] [US3] Create `lib/utils/listing-search.ts` (`buildListingSearchText`, `tokenizeSearchQuery`) and `scripts/backfill-search-text.ts` (depends on T013)
- [x] T015 [US3] Populate `Listing.searchText` on `POST /api/listings` (`app/api/listings/route.ts`), `PATCH /api/listings/[id]` (`app/api/listings/[id]/route.ts`), and `prisma/seed.ts` (depends on T014)
- [x] T016 [US3] Implement PostgreSQL `queryMarketplaceListings(filters)` (multi-token `Listing.searchText` match, `multiOwner` via `item.owners.some({ seq: { gte: 2 } })`, deterministic `orderBy`, offset pagination) in `lib/data/marketplace.ts` and refactor `GET /api/listings` (`app/api/listings/route.ts`) to use it (depends on T013, T014)
- [x] T017 [US3] Wire PostgreSQL filters & pagination into `app/products/page.tsx`, `app/search/page.tsx`, `app/categories/[slug]/page.tsx`, and `components/products/ProductsExplorer.tsx` (debounced fetch + `AbortController` + "Xem thêm") (depends on T016)
- [x] T018 [US3] Run backfill script & verification gate (`npx prisma generate; npm run lint; npx tsc --noEmit; npm run build`) for Task 3

**Checkpoint (Task 3)**: Stop and submit Task 3 for user review & commit before starting Task 4A.

---

## Phase 4: Task 4A (US4 / Item #5 Backend) — Supabase Storage, Signed URLs & Physical Deletion

**Goal**: Build dual-bucket Supabase Storage service (`unicycle-public` + `unicycle-private`), add `POST /api/uploads/image`, serve 15-minute signed URLs to Admins, and physically delete objects from buckets across all review/replace/delete flows.

**Independent Test**: Upload via `POST /api/uploads/image`, verify `unicycle-public` vs `unicycle-private` placement, confirm `GET /api/admin` returns signed URLs for `storage://unicycle-private/...`, and confirm Admin `verify_student_card` physically removes the file from `unicycle-private`.

- [x] T019 [P] [US4] Create `lib/storage/supabase-storage.ts` (`unicycle-public` & `unicycle-private`, lazy `ensureBucketExists`, magic-byte + size validation, `uploadImageBuffer`, `createPrivateSignedUrl`, `deleteStorageObject`, `deleteStorageObjects`, `isAllowedImageUrl`) and remove hardcoded URL from `lib/supabase.ts`
- [x] T020 [US4] Create authenticated `app/api/uploads/image/route.ts` (`POST` multipart `file` + `purpose`) enforcing `ListingImage.url`, `User.avatarUrl`, and `User.studentCardUrl` path/format rules (depends on T019)
- [x] T021 [US4] Update `app/api/admin/route.ts` to resolve 15-minute signed URLs for `User.studentCardUrl` in `GET` and call `deleteStorageObject` after clearing `User.studentCardUrl = null` in `POST` `verify_student_card` (depends on T019)
- [x] T022 [P] [US4] Integrate `deleteStorageObject`/`deleteStorageObjects` in `app/api/auth/verify-student/route.ts` (on `edu_email` override or card re-upload), `app/api/profile/route.ts` (on `User.avatarUrl` replace/clear), `app/api/auth/account/route.ts` (on account deletion), and `app/api/listings/[id]/route.ts` (on `DELETE` listing `ListingImage.url` cleanup) (depends on T019)
- [x] T023 [US4] Run verification gate (`npx prisma generate; npm run lint; npx tsc --noEmit; npm run build`) for Task 4A

**Checkpoint (Task 4A)**: Stop and submit Task 4A for user review & commit before starting Task 4B.

---

## Phase 5: Task 4B (US4 / Item #5 Client & Migration) — Client Upload-on-Submit, Base64 Rejection & Legacy Migration

**Goal**: Switch `SellForm`, `VerifyStudentClient`, and `ProfileClient` to `URL.createObjectURL` preview + binary upload on submit, reject new `data:image/` Base64 strings in PostgreSQL APIs, and provide `scripts/migrate-base64-images.ts`.

**Independent Test**: Submit new listings, avatars, and student cards from UI and confirm DB holds only short Storage URLs/`storage://` refs; send `data:image/...` directly to APIs and confirm HTTP `400`; run `scripts/migrate-base64-images.ts --dry-run`.

- [x] T024 [P] [US4] Create `lib/utils/upload-image-client.ts` (`uploadCompressedImage` sending `FormData` to `POST /api/uploads/image`)
- [x] T025 [US4] Update `components/sell/SellForm.tsx`, `components/auth/VerifyStudentClient.tsx`, and `components/profile/ProfileClient.tsx` to preview compressed blobs via `URL.createObjectURL` (revoking on remove/unmount) and upload via `uploadCompressedImage` only upon submit (depends on T024)
- [x] T026 [US4] Enforce strict URL/reference validation (per `data-model.md` `ListingImage.url`, `User.avatarUrl`, `User.studentCardUrl` — max 2048 chars, reject `data:image/` & `javascript:`, verify `student-cards/<dbUserId>/` prefix) in `app/api/listings/route.ts`, `app/api/profile/route.ts`, and `app/api/auth/verify-student/route.ts`
- [x] T027 [P] [US4] Create idempotent `scripts/migrate-base64-images.ts` (`--dry-run` supported) migrating legacy `data:image/` values in `ListingImage.url`, `User.avatarUrl`, and `User.studentCardUrl` to Supabase Storage
- [x] T028 [US4] Run `quickstart.md` verification and full gate (`npx prisma generate; npm run lint; npx tsc --noEmit; npm run build`) for Task 4B

**Checkpoint (Task 4B)**: Stop and submit Task 4B for final user review & commit.

---

## Dependencies & Execution Order

- **Sequential Atomic Rollout**: `Phase 1 (Task 1)` → `Phase 2 (Task 2)` → `Phase 3 (Task 3)` → `Phase 4 (Task 4A)` → `Phase 5 (Task 4B)`.
- **Within Task 1**: `T001`, `T002`, `T003`, `T004`, and `T006` touch independent files and can be prepared together; `T005` depends on `T004`; `T007` validates the complete Task 1 slice.
