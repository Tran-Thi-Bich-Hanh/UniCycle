# API Contracts: High-Priority Architecture Fixes

**Feature**: `001-high-priority-fixes` | **Date**: 2026-12-10

---

## 1. Lightweight Order Status & Cron Reconciliation (Item #6)

### `GET /api/orders/[id]/status` *(NEW)*
- **Auth**: Required (`getSessionUser()` + DB user resolution); caller MUST be `order.buyerId`, `order.sellerId`, or `role === "ADMIN"`.
- **Side-Effects**: Read-only; ZERO calls to `reconcileExpiredOrders()`.
- **Headers**: `Cache-Control: no-store`.
- **Response `200`**:
```json
{
  "id": "uuid",
  "status": "ACCEPTED",
  "updatedAt": "2026-12-10T12:00:00.000Z"
}
```
- **Errors**: `401` (unauthenticated), `403` (not order participant or admin), `404` (order not found), `500` (server error).

### `GET /api/cron/reconcile` *(UPDATED)*
- **Auth**: Checks `Authorization: Bearer <CRON_SECRET>` (or `?secret=` fallback). When `NODE_ENV === "production"` and `CRON_SECRET` is unset, MUST fail closed with `500`.
- **Behavior**:
  1. Executes `reconcileExpiredOrders()` (order/listing/blind-review timeouts).
  2. Executes `reconcileSubmittedChainTxs(10)` to finalize `SUBMITTED` transactions.
  3. Processes up to `5` items with `QUEUED`/`FAILED` (`attempts < 3`) `ChainTx` records via `processItemChainQueue`.
- **Response `200`**:
```json
{
  "success": true,
  "executedAt": "2026-12-10T12:00:00.000Z",
  "submittedReconciliation": {
    "checkedCount": 2,
    "confirmedCount": 1,
    "failedCount": 0
  },
  "blockchainSync": {
    "processedItemsCount": 1,
    "confirmedTxsCount": 1,
    "errors": []
  },
  "message": "..."
}
```
- **Errors**: `401` (invalid secret), `500` (missing `CRON_SECRET` in production or execution error).

### Read-Only `GET` Guarantees *(UPDATED)*
- `GET /api/listings`, `GET /api/orders`, `GET /api/orders/[id]`, `GET /api/admin`, `GET /api/profile`: MUST NOT call `reconcileExpiredOrders()` or `reconcileBlindReviews48h()`.

---

## 2. Asynchronous Relayer & Honest Verifier (Item #8)

### `POST /api/listings`, `POST /api/orders/[id]/handover`, `PATCH /api/orders/[id]` (`action: "confirm_handover"`) *(UPDATED)*
- **Behavior**: Commit PostgreSQL business transaction + `ChainTx (QUEUED)` first, schedule `processItemChainQueue(itemId)` inside Next.js `after(...)`, and return HTTP response immediately without blocking on Fuji RPC.
- **Response Fields Added / Updated**:
```json
{
  "txHash": null,
  "snowtraceUrl": null,
  "chainSyncStatus": "QUEUED"
}
```
- *(HTTP status codes remain `201` for `POST /api/listings` and `200` for handover endpoints.)*

### `GET /api/passport/[id]/verify` *(UPDATED)*
- **Auth**: Public read-only verification.
- **Response `200`**:
  - `report.status`: `"VERIFIED_MATCH" | "PARTIAL_ANCHOR_VERIFIED" | "PENDING_SYNC" | "MISMATCH_DETECTED" | "NOT_ANCHORED_YET" | "SIMULATED_MODE"`
  - `report.checks`: `{ exists, commitMatch, ownerMatch, transferCountMatch, flagStatusMatch }` populated strictly from verified contract state or parsed `UNICYCLE_PASSPORT_V1|...` calldata + succeeded receipt.

---

## 3. PostgreSQL Marketplace Search, Filter & Pagination (Item #7)

### `GET /api/listings` *(UPDATED)*
- **Query Parameters**:
  - `q`: string (Vietnamese with or without accents; tokenized multi-word match against `Listing.searchText`)
  - `category`: category slug or `"all"` (supports `"goc-0d-cho-tang"`)
  - `campus`: school ID, short code (`ktx-b`, `hcmut`, ...), or name substring
  - `minPrice`, `maxPrice`: integer bounds (ignored when `isFree=true`)
  - `condition`: comma-separated grades/text (`A,B` or grade string) or `"all"`
  - `isFree`, `hasPassport`, `verifiedOnly`, `multiOwner`: `"true" | "false"`
  - `sort`: `"verified_priority" | "newest" | "price_asc" | "price_desc"` (default `"verified_priority"`)
  - `page`: positive integer (default `1`)
  - `limit`: integer `1..50` (default `24`)
- **Response `200`**:
```json
{
  "listings": [ /* ProductCardData[] */ ],
  "total": 84,
  "page": 1,
  "limit": 24,
  "totalPages": 4,
  "hasMore": true
}
```

---

## 4. Supabase Storage Uploads, Signed URLs & Physical Deletion (Item #5)

### `POST /api/uploads/image` *(NEW)*
- **Auth**: Required (`getSessionUser()` + DB user resolution).
- **Request**: `multipart/form-data`
  - `file`: Binary image file (`JPEG`, `PNG`, or `WEBP` verified by magic bytes; max `1MB` for `avatar`, max `3MB` for `listing` / `student_card`).
  - `purpose`: `"listing" | "avatar" | "student_card"`
- **Response `201`**:
```json
{
  "url": "https://<project>.supabase.co/storage/v1/object/public/unicycle-public/listings/<userId>/<uuid>.jpg",
  "storageRef": "https://<project>.supabase.co/storage/v1/object/public/unicycle-public/listings/<userId>/<uuid>.jpg",
  "sha256": "0x...",
  "size": 142310
}
```
  *(When `purpose === "student_card"`, both `url` and `storageRef` equal `"storage://unicycle-private/student-cards/<userId>/<uuid>.jpg"` — never a public URL.)*
- **Errors**: `400` (missing/invalid file, unsupported magic bytes, oversize, invalid purpose), `401` (unauthenticated), `500` (storage upload failure).

### Storage Validation & Cleanup Across Existing Endpoints *(UPDATED)*
- **`POST /api/listings`**: Each `images[i].url` MUST satisfy `https://` or `/` and length `<= 2048`; rejects `data:image/` and `javascript:` with `400`.
- **`PATCH /api/profile`**: `avatarUrl` (when non-empty) MUST satisfy `https://` or `/` and length `<= 2048`; rejects `data:image/` and `javascript:` with `400`. Deletes previous Supabase Storage avatar object after DB update if replaced or cleared.
- **`POST /api/auth/verify-student`**: When `method === "student_card"`, `studentCardUrl` MUST match `storage://unicycle-private/student-cards/<dbUserId>/...` (preventing cross-user ref spoofing) or `https://` (`<= 2048` chars), rejecting `data:image/` with `400`. Deletes previous card object on re-upload or when switching to `edu_email`.
- **`GET /api/admin`**: Resolves any `storage://unicycle-private/...` `studentCardUrl` into a 15-minute (`900s`) signed URL for Admin review.
- **`POST /api/admin` (`action: "verify_student_card"`)**: Clears `User.studentCardUrl = null` in PostgreSQL and calls `deleteStorageObject(previousStudentCardUrl)` to remove the physical object from `unicycle-private`.
- **`DELETE /api/auth/account`**: Clears PII in DB and calls `deleteStorageObjects([avatarUrl, studentCardUrl])`.
- **`DELETE /api/listings/[id]`**: Captures `images[].url` prior to listing delete and calls `deleteStorageObjects(...)`.
