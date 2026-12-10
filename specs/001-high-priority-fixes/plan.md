# Implementation Plan: High-Priority Architecture Fixes (Storage, Cron, Search, Honest Web3)

**Branch**: `001-high-priority-fixes` | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/001-high-priority-fixes/spec.md`

## Summary

Remediate the four 🟠 High architectural issues identified in `docs/architecture.md` (#5, #6, #7, #8) without disrupting active marketplace flows:
1. **Item #6 (Cron & Lightweight Polling)**: Remove `reconcileExpiredOrders()` and `reconcileBlindReviews48h()` from all `GET` routes, schedule `/api/cron/reconcile` in `vercel.json` with `CRON_SECRET` enforcement, and introduce `GET /api/orders/[id]/status` for `HandoverQrModal` 4-second polling.
2. **Item #8 (Honest Relayer/Verifier & `after()`)**: Persist `ChainTx.txHash` under `SUBMITTED` on broadcast, preserve `SUBMITTED` on receipt timeout for Cron reconciliation (`reconcileSubmittedChainTxs`), fail reverted transactions, decode and verify `UNICYCLE_PASSPORT_V1|...` anchor calldata in `verifier.ts` (introducing `PARTIAL_ANCHOR_VERIFIED`), and offload `processItemChainQueue` into Next.js 16 `after()`.
3. **Item #7 (PostgreSQL Search, `multiOwner` & Pagination)**: Add `Listing.searchText` + composite index, move multi-token accent-stripped search, `multiOwner` relation filtering, SQL sorting, and offset pagination (`page`/`limit`/`total`/`hasMore`) into PostgreSQL via `queryMarketplaceListings`, and wire `ProductsExplorer` + backfill script.
4. **Item #5 (Supabase Object Storage & Decree 13 Deletion)**: Build `lib/storage/supabase-storage.ts` (`unicycle-public` & `unicycle-private`), add `POST /api/uploads/image`, convert `SellForm`/`VerifyStudentClient`/`ProfileClient` to upload-on-submit binary uploads, reject new `data:image/` Base64 blobs in APIs, serve 15-minute signed URLs in `GET /api/admin`, trigger physical bucket deletions across approval/rejection/replacement/account-delete/listing-delete flows, and provide `scripts/migrate-base64-images.ts`.

## Technical Context

**Language/Version**: TypeScript `5` on Node.js (`@types/node ^20`), Next.js `16.4.5` (App Router, `cacheComponents: true`, `partialPrefetching: true`), React `19.3.0`  
**Primary Dependencies**: Prisma `6.4.1` (`@prisma/client`), `@supabase/supabase-js ^2.119.0`, `@supabase/ssr ^0.12.7`, `viem ^2.23.0`, `bcryptjs ^3.0.3`, Tailwind CSS `^4`  
**Storage**: PostgreSQL (Supabase PgBouncer pooler `DATABASE_URL` + direct `DIRECT_URL`) + Supabase Storage (`unicycle-public` public bucket, `unicycle-private` private bucket)  
**Testing**: Pre-commit verification gate (`npx prisma generate`, `npm run lint`, `npx tsc --noEmit`, `npm run build`) + task-specific manual/API verification scripts defined in `quickstart.md` (no Vitest/Playwright suite exists yet in repository)  
**Target Platform**: Vercel Serverless / Node.js runtime (`next/server` `after()` supported via `waitUntil`), modern mobile and desktop browsers  
**Project Type**: Full-stack Next.js Web Monolith (`app/` RSC & API Route Handlers + `components/` + `lib/` + `prisma/`)  
**Performance Goals**: `< 300B` payload on `GET /api/orders/[id]/status`; `< 1s` response on `POST /api/listings` and `POST /api/orders/[id]/handover` (no 25s RPC wait); `<= 2048`-char URLs in PostgreSQL image columns instead of multi-MB Base64 blobs  
**Constraints**: Must obey `AGENTS.md` Atomic Task workflow (implement ONE task, verify, give commit commands, stop for user acceptance); must comply with Vietnam Decree 13/2023/NĐ-CP for student ID card storage and deletion; confirmed **Vercel Hobby** (`vercel.json` `"0 2 * * *"` + `.github/workflows/cron-reconcile.yml` `"*/15 * * * *"`) and **Supabase Storage** (`unicycle-public` + `unicycle-private`)  
**Scale/Scope**: Full-catalog PostgreSQL search & pagination beyond 50 listings; ~25–30 files touched across 5 independent atomic commits

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Pre-Design Status | Post-Design Status | Evidence / Alignment |
|---|---|---|---|
| **I. Single Source of Truth & Spec-Before-Code** | PASS | PASS | Full `spec.md`, `research.md`, `data-model.md`, `contracts/api-contracts.md`, and `quickstart.md` authored under `specs/001-high-priority-fixes/` prior to code changes. |
| **II. Strict Layering & Modularity** | PASS | PASS | Storage logic extracted to `lib/storage/supabase-storage.ts`, search normalization to `lib/utils/listing-search.ts`, marketplace DB query to `lib/data/marketplace.ts`; no new logic stuffed into `GET /api/orders/[id]`; new files stay well under 400 lines. |
| **III. Security & Privacy by Design** | PASS | PASS | Removes hardcoded Supabase URL in `lib/supabase.ts`; enforces `CRON_SECRET` fail-closed in production; isolates student cards in private bucket `unicycle-private` with 15-min signed URLs (`GET /api/admin`), user-prefix ownership validation (`POST /api/auth/verify-student`), and physical bucket deletion on approve/reject/override/account-delete. |
| **IV. Honest State & Concurrency Safety** | PASS | PASS | Removes all `reconcileExpiredOrders()` and `reconcileBlindReviews48h()` calls from `GET` endpoints; keeps `ChainTx.status = SUBMITTED` on receipt timeout; parses calldata in `verifier.ts` (`PARTIAL_ANCHOR_VERIFIED` / `MISMATCH_DETECTED`); uses `after()` for async Relayer execution. |
| **V. Database-First Queries & Object Storage** | PASS | PASS | Replaces `ListingImage`/`User` Base64 storage with Supabase Storage URLs/refs and rejects new `data:image/` payloads; moves `q`, `multiOwner`, sorting, and pagination from Node.js memory (`take: 50`) into PostgreSQL (`Listing.searchText`, relation filter, `orderBy`, `skip`/`take`). |
| **VI. Verification Gates & Atomic Delivery** | PASS | PASS | Rollout strictly partitioned into 5 independent atomic tasks (`Task 1`, `Task 2`, `Task 3`, `Task 4A`, `Task 4B`), each gated by `npx prisma generate; npm run lint; npx tsc --noEmit; npm run build` and explicit user review before proceeding. |
| **VII. UI/UX Consistency & Accessibility** | PASS | PASS | `SellForm` async sync notice, `PassportClient` `PARTIAL_ANCHOR_VERIFIED` badge, `ProductsExplorer` pagination/debounce, and `HandoverQrModal` polling cleanup preserve existing UniCycle Tailwind v4 tokens and accessible Vietnamese copy. |

## Project Structure

### Documentation (this feature)

```text
specs/001-high-priority-fixes/
├── plan.md                        # This file (/speckit-plan output)
├── spec.md                        # Feature specification & requirements
├── research.md                    # Phase 0 research decisions & rationale
├── data-model.md                  # Phase 1 schema additions, constraints & state machines
├── quickstart.md                  # Phase 1 validation & verification guide
└── contracts/
    └── api-contracts.md           # Phase 1 HTTP endpoint & payload contracts
```

### Source Code (repository root)

```text
vercel.json                                        # [NEW - Task 1] Scheduled Cron /api/cron/reconcile (0 2 * * * Hobby)
.github/workflows/cron-reconcile.yml               # [NEW - Task 1] 15-minute Cron trigger for Vercel Hobby
.env.example                                       # [MODIFY - Task 1] Document CRON_SECRET

app/
├── api/
│   ├── admin/route.ts                             # [MODIFY - Task 1, 4A] Drop GET reconcile; signed URLs & bucket delete on card review
│   ├── auth/
│   │   ├── account/route.ts                       # [MODIFY - Task 4A] Delete avatar & card objects on account shred
│   │   └── verify-student/route.ts                # [MODIFY - Task 4A, 4B] Delete old card on override/re-upload; reject Base64 & verify prefix
│   ├── cron/reconcile/route.ts                    # [MODIFY - Task 1, 2] Fail-closed CRON_SECRET; reconcileSubmittedChainTxs
│   ├── listings/
│   │   ├── route.ts                               # [MODIFY - Task 1, 2, 3, 4B] Drop GET reconcile; after() Relayer; DB search/pagination; reject Base64
│   │   └── [id]/route.ts                          # [MODIFY - Task 3, 4A] Update searchText; delete listing images from bucket on DELETE
│   ├── orders/
│   │   ├── route.ts                               # [MODIFY - Task 1] Drop GET reconcile
│   │   └── [id]/
│   │       ├── route.ts                           # [MODIFY - Task 1, 2] Drop GET reconcile; after() Relayer on confirm_handover
│   │       ├── handover/route.ts                  # [MODIFY - Task 2] after() Relayer on QR handover POST
│   │       └── status/route.ts                    # [NEW - Task 1] Lightweight read-only order status endpoint
│   ├── profile/route.ts                           # [MODIFY - Task 1, 4A, 4B] Drop GET blind-review reconcile; delete old avatar; reject Base64
│   └── uploads/
│       └── image/route.ts                         # [NEW - Task 4A] Authenticated binary image upload to Supabase Storage
├── categories/[slug]/page.tsx                     # [MODIFY - Task 3] Pass initial filters & pagination props
├── products/page.tsx                              # [MODIFY - Task 3] Pass initial filters & pagination props
└── search/page.tsx                                # [MODIFY - Task 3] Pass initial query & pagination props

components/
├── orders/HandoverQrModal.tsx                     # [MODIFY - Task 1] Poll /api/orders/[id]/status; stop on terminal/expired
├── passport/PassportClient.tsx                    # [MODIFY - Task 2] Render PARTIAL_ANCHOR_VERIFIED status badge
├── products/ProductsExplorer.tsx                  # [MODIFY - Task 3] Debounced /api/listings queries + "Xem thêm" pagination
├── profile/ProfileClient.tsx                      # [MODIFY - Task 4B] ObjectURL preview + upload avatar on submit
├── auth/VerifyStudentClient.tsx                   # [MODIFY - Task 4B] ObjectURL preview + upload card on submit
└── sell/SellForm.tsx                              # [MODIFY - Task 2, 4B] Async Fuji note; ObjectURL preview + upload photos on submit

lib/
├── supabase.ts                                    # [MODIFY - Task 4A] Remove hardcoded Supabase project URL
├── blockchain/
│   ├── relayer.ts                                 # [MODIFY - Task 2] Honest SUBMITTED/reverted/timeout handling & reconcileSubmittedChainTxs
│   └── verifier.ts                                # [MODIFY - Task 2] Receipt check + parseCalldataAnchor + PARTIAL_ANCHOR_VERIFIED
├── data/
│   └── marketplace.ts                             # [MODIFY - Task 3] Shared PostgreSQL queryMarketplaceListings & pagination
├── storage/
│   └── supabase-storage.ts                        # [NEW - Task 4A] Dual-bucket client, magic bytes, signed URLs, delete helpers
└── utils/
    ├── listing-search.ts                          # [NEW - Task 3] buildListingSearchText & tokenizeSearchQuery
    └── upload-image-client.ts                     # [NEW - Task 4B] Client FormData uploader to /api/uploads/image

prisma/
├── schema.prisma                                  # [MODIFY - Task 3] Add Listing.searchText & composite index
└── seed.ts                                        # [MODIFY - Task 3] Populate Listing.searchText

scripts/
├── backfill-search-text.ts                        # [NEW - Task 3] Backfill Listing.searchText for existing rows
└── migrate-base64-images.ts                       # [NEW - Task 4B] Migrate legacy Base64 DB blobs to Supabase Storage
```

**Structure Decision**: Retain the existing Next.js 16 App Router full-stack monolith layout (`app/`, `components/`, `lib/`, `prisma/`), introducing focused domain modules (`lib/storage/supabase-storage.ts`, `lib/utils/listing-search.ts`, `lib/utils/upload-image-client.ts`) and dedicated one-off maintenance scripts (`scripts/`) rather than adding new services or microservices.

---

## Atomic Implementation Rollout (5 Independent Committable Tasks)

1. **Task 1 (Item #6 — Cron & Polling Separation)**: Add `vercel.json` (`0 2 * * *`), `.github/workflows/cron-reconcile.yml` (`*/15 * * * *`), `.env.example` `CRON_SECRET` + fail-closed check in `app/api/cron/reconcile/route.ts`, create `app/api/orders/[id]/status/route.ts`, update `HandoverQrModal.tsx`, and remove `reconcileExpiredOrders()`/`reconcileBlindReviews48h()` from the 5 `GET` routes. *(Verify, propose commit, stop for review.)*
2. **Task 2 (Item #8 — Honest Relayer/Verifier & `after()`)**: Update `lib/blockchain/relayer.ts` (`SUBMITTED` persistence, timeout preservation, `reconcileSubmittedChainTxs`), wire `reconcileSubmittedChainTxs` into `app/api/cron/reconcile/route.ts`, update `lib/blockchain/verifier.ts` (`parseCalldataAnchor`, `PARTIAL_ANCHOR_VERIFIED`) & `PassportClient.tsx`, and move Relayer calls into Next.js `after()` in `POST /api/listings`, `POST /api/orders/[id]/handover`, and `PATCH /api/orders/[id]` (+ `SellForm.tsx` async hint). *(Verify, propose commit, stop for review.)*
3. **Task 3 (Item #7 — PostgreSQL Search, `multiOwner` & Pagination)**: Add `Listing.searchText` + index to `prisma/schema.prisma`, create `lib/utils/listing-search.ts` & `scripts/backfill-search-text.ts`, update `POST /api/listings`, `PATCH /api/listings/[id]`, `prisma/seed.ts`, refactor `lib/data/marketplace.ts` (`queryMarketplaceListings`) & `GET /api/listings`, and connect SSR pages + `ProductsExplorer.tsx`. *(Verify, propose commit, stop for review.)*
4. **Task 4A (Item #5 Backend — Supabase Storage, Signed URLs & Physical Deletion)**: Create `lib/storage/supabase-storage.ts` & `app/api/uploads/image/route.ts`, remove hardcoded URL in `lib/supabase.ts`, add signed URLs in `GET /api/admin`, and integrate physical bucket deletion in `admin/route.ts`, `verify-student/route.ts`, `profile/route.ts`, `account/route.ts`, and `listings/[id]/route.ts`. *(Verify, propose commit, stop for review.)*
5. **Task 4B (Item #5 Client, Guard & Migration)**: Create `lib/utils/upload-image-client.ts`, switch `SellForm.tsx`, `VerifyStudentClient.tsx`, and `ProfileClient.tsx` to `URL.createObjectURL` + upload-on-submit, reject `data:image/` Base64 + enforce ownership prefix in `POST /api/listings`, `PATCH /api/profile`, and `POST /api/auth/verify-student`, and create `scripts/migrate-base64-images.ts`. *(Verify, propose commit, stop for review.)*

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| Dual Supabase Storage buckets (`unicycle-public` + `unicycle-private`) | Vietnam Decree 13/2023/NĐ-CP requires student ID cards to stay non-public, accessible only via short-lived signed URLs, and physically deleted after review. | A single public bucket with random UUIDs would keep uploaded student ID URLs permanently accessible without authentication if ever leaked or logged. |
