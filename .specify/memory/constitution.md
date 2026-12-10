<!--
Sync Impact Report:
- Version change: template -> 1.0.0
- Modified principles: Replaced template placeholders with 7 UniCycle core principles (I. Single Source of Truth & Spec-Before-Code, II. Strict Layering & Modularity, III. Security & Privacy by Design (NON-NEGOTIABLE), IV. Honest State & Concurrency Safety, V. Database-First Queries & Object Storage, VI. Verification Gates & Atomic Delivery, VII. UI/UX Consistency & Accessibility)
- Added sections: Security, Privacy & Technical Constraints; Development Workflow & Quality Gates; Governance
- Removed sections: None
- Follow-up TODOs: None
-->
# UniCycle Constitution

## Core Principles

### I. Single Source of Truth & Spec-Before-Code

Non-trivial features, architectural remediations, and cross-cutting refactors MUST define `spec.md`, `plan.md`, and `tasks.md` under `specs/` before modifying application source code. Removing or retiring a capability MUST remove orphaned Prisma models, unused API routes, dead helper files, and obsolete business rules in `docs/` within the same change set so documentation and runtime code never diverge.

*Rationale*: Parallel uncoordinated docs and leftover code create hidden coupling and misleading assumptions during maintenance.

### II. Strict Layering & Modularity

Route Handlers (`app/api/**`) MUST remain thin HTTP controllers responsible only for session authentication, input schema validation, authorization checks, and HTTP response mapping. Shared business logic, state-machine transitions, and multi-table database transactions MUST reside in `lib/services/` (or dedicated domain modules under `lib/`). Pure browser-safe helpers in `lib/utils/` MUST NOT perform database or network I/O. New code files MUST stay under 400 lines; existing files exceeding 600 lines MUST NOT absorb new unrelated responsibilities and MUST be decomposed incrementally when touched.

*Rationale*: Isolating HTTP handling from business logic and keeping files focused prevents God Files and allows independent testing.

### III. Security & Privacy by Design (NON-NEGOTIABLE)

Hardcoded secrets, fallback HMAC signing keys, hardcoded infrastructure project URLs, and production demo account passwords MUST NEVER exist in the codebase. Every session token and action token MUST enforce an explicit signed expiration (`exp`) and constant-time signature verification (`crypto.timingSafeEqual`). All protected mutations MUST verify resource ownership and active user status (`status !== "SUSPENDED"`) against PostgreSQL. Personal data MUST comply with Vietnam Decree 13/2023/NĐ-CP: student ID card images MUST reside in private object storage accessed strictly through short-lived signed URLs and MUST be physically deleted from the storage bucket upon approval, rejection, email verification override, or account deletion; personally identifiable information (PII) MUST NEVER be written on-chain (BR27).

*Rationale*: A student marketplace handling identity cards and immutable blockchain passports cannot rely on demo fallbacks or expose PII in public databases or buckets.

### IV. Honest State & Concurrency Safety

Competitive state transitions (such as `Order` acceptance, handover completion, and timeout reconciliation) MUST execute conditional updates inside PostgreSQL transactions (checking affected row counts) to prevent TOCTOU race conditions. HTTP `GET` handlers MUST remain strictly read-only and idempotent: they MUST NOT trigger `reconcileExpiredOrders()`, blind-review unlocks, or gas-spending blockchain Relayer transactions. Blockchain Relayer and Verifier modules MUST report truthful on-chain state: transaction receipt timeouts MUST preserve `ChainTx.status = SUBMITTED` (with persisted `txHash`) for Cron verification rather than marking `CONFIRMED`; fallback verification MUST decode and match actual on-chain calldata rather than fabricating `VERIFIED_MATCH` 5/5; chain synchronization MUST execute asynchronously via the transactional outbox (`ChainTx`) using Next.js `after()` and scheduled Cron jobs.

*Rationale*: Suppressing errors or timeouts into fake success states breaks financial/passport integrity and triggers serverless bottlenecks under polling traffic.

### V. Database-First Queries & Object Storage

User-uploaded images (listing photos, avatars, student ID cards) MUST be stored in Object Storage (Supabase Storage) with only short public URLs or internal `storage://` references persisted in PostgreSQL; new `data:image/` Base64 payloads MUST be rejected at API boundaries. Search, Vietnamese accent-insensitive matching, relation filtering (`multiOwner`, campus, category, price, condition), sorting, and pagination MUST execute in PostgreSQL rather than fetching fixed arbitrary slices (`take: N`) and filtering in Node.js memory.

*Rationale*: Storing Base64 blobs in PostgreSQL inflates responses toward serverless payload limits, while in-memory filtering after `take: N` silently drops valid search results.

### VI. Verification Gates & Atomic Delivery

Every multi-part feature or remediation MUST be decomposed into small, independent, immediately committable Atomic Tasks (per `AGENTS.md`). After completing ONE atomic task, work MUST stop with clear verification steps and `git add` / `git commit` instructions for user review and acceptance before starting the next task. If a task modifies many files across distinct concerns, commits MUST be split cleanly by related scope. Every code task MUST pass `npx prisma generate`, `npm run lint`, `npx tsc --noEmit`, and `npm run build`, plus applicable automated tests for modified domain logic, before being presented as complete.

*Rationale*: Atomic delivery with strict build and type gates catches regressions early and keeps git history auditable.

### VII. UI/UX Consistency & Accessibility

Any UI or user-flow change MUST adhere to the existing UniCycle visual system (referencing UI UX Pro Max design principles), preserve mobile-first responsive layouts, maintain keyboard accessibility and focus management, and present clear, honest Vietnamese status feedback matching actual backend state.

*Rationale*: Student users primarily transact on mobile devices and rely on transparent handover and verification cues.

## Security, Privacy & Technical Constraints

- **Approved Core Stack**: Next.js `16.4.5` (App Router, `cacheComponents: true`, `partialPrefetching: true`), React `19.3.0`, TypeScript `5`, Tailwind CSS v4, Prisma ORM `6.4.1` with PostgreSQL (Supabase Pooler + Direct URL), Supabase Auth (`@supabase/ssr`) and Supabase Storage (`@supabase/supabase-js`), and `viem` `2.23.0` targeting Avalanche Fuji C-Chain (`UniCyclePassport.sol`).
- **Environment & Secrets Hygiene**: `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `MASTER_WALLET_PRIVATE_KEY`, `SESSION_SECRET`, and `CRON_SECRET` MUST be supplied via environment configuration and documented in `.env.example` without secret values or hardcoded project URLs in source files.
- **Background Jobs & Polling**: Scheduled background reconciliation MUST run via `/api/cron/reconcile` secured by `CRON_SECRET`, and client polling (such as handover QR status checks) MUST target dedicated lightweight status projections rather than full-detail endpoints.

## Development Workflow & Quality Gates

- **Spec Kit Lifecycle**: New work follows `/speckit-constitution` → `/speckit-specify` → `/speckit-plan` → `/speckit-tasks` → `/speckit-analyze` → `/speckit-implement` executed one atomic task at a time.
- **Pre-Commit Verification Gate**: Before reporting an atomic task complete, run:
  `npx prisma generate; npm run lint; npx tsc --noEmit; npm run build`
  All four commands MUST exit `0` after the final edit of that task.
- **Documentation Integrity**: Existing comments, docstrings, and `docs/` business rules unrelated to the current change MUST be preserved unless explicitly retired as part of removing dead functionality.

## Governance

- This Constitution supersedes ad-hoc coding shortcuts and overrides conflicting conventions when evaluating specifications, plans, tasks, and pull requests.
- **Amendments**: Any change to these principles MUST be proposed explicitly, documented with rationale and migration impact in the top Sync Impact Report, and approved by the project owner.
- **Versioning Policy**: Semantic versioning (`MAJOR.MINOR.PATCH`):
  - `MAJOR`: Removing or redefining existing principles in a backward-incompatible way.
  - `MINOR`: Adding a new principle or materially expanding mandatory governance/constraints.
  - `PATCH`: Wording clarifications, typo fixes, or non-semantic refinements.
- **Compliance Review**: Every `plan.md` MUST include an explicit `Constitution Check` gate evaluating alignment both before Phase 0 research and after Phase 1 design.

**Version**: 1.0.0 | **Ratified**: 2026-12-10 | **Last Amended**: 2026-12-10
