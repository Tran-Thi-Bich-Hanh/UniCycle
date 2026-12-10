# Quickstart Validation Guide: High-Priority Architecture Fixes

**Feature**: `001-high-priority-fixes` | **Date**: 2026-12-10  
**References**: [spec.md](./spec.md) | [data-model.md](./data-model.md) | [api-contracts.md](./contracts/api-contracts.md)

---

## 1. Prerequisites & Environment

Ensure `.env` contains valid runtime credentials (see `.env.example`):
- `DATABASE_URL` & `DIRECT_URL` (PostgreSQL / Supabase)
- `NEXT_PUBLIC_SUPABASE_URL` & `SUPABASE_SERVICE_ROLE_KEY` (required for Supabase Storage buckets `unicycle-public` and `unicycle-private`)
- `CRON_SECRET` (required for secured `/api/cron/reconcile` invocations, mandatory in production)
- `NEXT_PUBLIC_PASSPORT_CONTRACT_ADDRESS`, `NEXT_PUBLIC_AVALANCHE_FUJI_RPC`, `MASTER_WALLET_PRIVATE_KEY` (for Avalanche Fuji verification & Relayer tests)

---

## 2. Per-Task Verification Gate (Mandatory Before Every Commit)

Run after completing each atomic task:

```powershell
npx prisma generate
npm run lint
npx tsc --noEmit
npm run build
```

All four commands must exit with code `0`.

---

## 3. Atomic Rollout Validation Scenarios

### Slice 1 — Read-Only `GET`, Cron & Lightweight Polling (Task 1)
1. Start the dev server (`npm run dev`), log in as seller on an `ACCEPTED` order, and open `HandoverQrModal`.
2. In browser DevTools Network tab, confirm 4-second polling calls `GET /api/orders/<id>/status` (`< 300B` payload `{ id, status, updatedAt }`) and does not call `GET /api/orders/<id]`.
3. Complete handover as buyer on `/orders/<id]/handover?token=...` and confirm the seller modal transitions to completed on the next poll and stops polling.
4. Call `GET /api/cron/reconcile` with `Authorization: Bearer <CRON_SECRET>` and verify HTTP `200`; call without header when `CRON_SECRET` is set and verify HTTP `401`.
5. Load `/products`, `/orders`, `/admin`, `/profile` and confirm no reconciliation writes occur during `GET`.

### Slice 2 — Honest Relayer, Verifier & `after()` (Task 2)
1. Submit a new listing on `/sell` and verify `POST /api/listings` returns `201` immediately with `chainSyncStatus: "QUEUED"` and `txHash: null`, while `/passport/<id>` reflects the queued/confirmed `ChainTx` shortly afterward.
2. Confirm QR handover and verify immediate HTTP `200` return.
3. Call `GET /api/passport/<id>/verify` and verify status accuracy (`VERIFIED_MATCH`, `PARTIAL_ANCHOR_VERIFIED`, `PENDING_SYNC`, or `MISMATCH_DETECTED` — never fake 5/5 for unparsed transactions).
4. With a `ChainTx` row in `SUBMITTED` state holding a valid Fuji `txHash`, invoke `GET /api/cron/reconcile` and verify `submittedReconciliation` promotes it to `CONFIRMED`.

### Slice 3 — PostgreSQL Search, `multiOwner` & Pagination (Task 3)
1. Push schema and backfill existing rows:
   ```powershell
   npx prisma db push
   npx ts-node --compiler-options "{\"module\":\"CommonJS\"}" scripts/backfill-search-text.ts
   ```
2. Query `GET /api/listings?q=giao+trinh+ktx&multiOwner=true&page=1&limit=12` and verify `{ listings, total, page, limit, totalPages, hasMore }` reflects full-DB PostgreSQL counts even beyond 50 rows.
3. Test filter/sort changes and "Xem thêm" pagination on `/products` and `/search`.

### Slice 4A & 4B — Supabase Storage & Physical Deletion (Tasks 4A & 4B)
1. Submit listing photos (`/sell`), update avatar (`/profile`), and submit a student ID card (`/verify-student`).
2. Confirm `ListingImage.url` and `User.avatarUrl` store short `https://.../unicycle-public/...` URLs and `User.studentCardUrl` stores `storage://unicycle-private/student-cards/<userId>/...`.
3. Confirm raw `data:image/` payloads sent to `POST /api/listings`, `PATCH /api/profile`, or `POST /api/auth/verify-student` return HTTP `400`.
4. Open `/admin` to verify pending student card renders via signed URL; approve or reject the card and verify `User.studentCardUrl` becomes `null` in PostgreSQL AND the object is gone from `unicycle-private` in Supabase Storage.
5. Run legacy Base64 migration dry-run then live run if legacy rows exist:
   ```powershell
   npx ts-node --compiler-options "{\"module\":\"CommonJS\"}" scripts/migrate-base64-images.ts --dry-run
   npx ts-node --compiler-options "{\"module\":\"CommonJS\"}" scripts/migrate-base64-images.ts
   ```
