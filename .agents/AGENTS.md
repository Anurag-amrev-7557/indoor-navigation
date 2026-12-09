# Indoor Navigation — Agent Guidelines

## Project Context

**Indoor Navigation** is a building-agnostic indoor navigation system (malls, airports, campuses) consisting of a map-authoring web tool and a navigation PWA that works in any building using floor plans, QR-code anchors, and phone sensors (no installed hardware).

### Monorepo Layout

- `packages/core`: Map schema, validation, graph generation, A* routing, and turn-by-turn instructions. **Pure TypeScript, zero browser APIs** — must run identically in Node.js and the browser.
- `packages/author`: Web map-authoring tool (planned).
- `packages/app`: Navigation PWA (planned).

## Engineering Conventions

1. **Strict TypeScript**: `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`. Avoid `any`, type assertions (`as`), and non-null assertions (`!`).
2. **Small Pure Functions**: Prefer small, single-purpose, side-effect-free functions over large stateful classes or deep nesting.
3. **Tests for Every Core Module**: Every module in `packages/core/src/` must have corresponding Vitest unit tests in `packages/core/tests/`, covering both happy paths and edge/error cases.
4. **JSDoc on Public APIs**: Every exported type, interface, constant, and function in `packages/core` must have a concise JSDoc comment explaining its purpose, parameters, and return value.
5. **Coordinates & Units**: All spatial coordinates are in **metres** in a local Cartesian frame per level (no global venue-level scale factor).
6. **Dependencies**: **Never add new dependencies without asking the user first.** Always pin exact versions (`--save-exact`) when dependencies are approved.

## Common Commands

- `pnpm test` — Run all Vitest test suites
- `pnpm typecheck` — Type-check all workspace packages
- `pnpm lint` — Run ESLint across the repository
- `pnpm format:check` — Verify Prettier formatting
- `pnpm build` — Build all workspace packages
