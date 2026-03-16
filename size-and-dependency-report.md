# OpenWolf vs OpenWolf Size/Dependency Snapshot (2026-02-16)

## Current repo size (filtered)

- `openwolf` (excluding `node_modules` and `dist`, counting `.ts`, `.tsx`, `.json`, `.md`):
  - `171` files
  - `33,850` lines
  - `32,456` lines in `src/**/*.ts` + `src/**/*.tsx`.
- `openwolf` (same scan scope):
  - `4,313` files
  - `1,090,808` lines
  - `490,016` lines in `src/**/*.ts` + `src/**/*.tsx`.

## Dependency footprint

- `openwolf`: `11` production + `8` dev = `19` direct deps.
- `openwolf`: `52` production + `21` dev + `2` peer = `75` direct deps.

## Command surface scale (same pass)

- `openwolf`: `50` `.command(...)` registrations in `src/bin/openwolf.ts`.
- `openwolf`: `25` lazy command entries in `src/cli/program/register.subclis.ts` plus fixed eager commands.

## Practical “keep it small” readout

OpenWolf is still substantially smaller than OpenWolf while now covering local multi-channel runtime, diagnostics, and a compact authenticated control RPC endpoint.

## What to add next for maximal value

1. Health/security contract hardening
   - Keep schema contracts deterministic and versioned for CI consumers.
   - Continue low-risk hardening in `security-audit --fix`.
2. Control-plane hardening
   - Keep auth/token validation strict and endpoint status semantics consistent.
3. Capability surfacing
   - Add richer machine-readable capability exports (without broad command-family expansion).
4. Operational reporting
   - Add concise risk rollups in `doctor` for automation gates.
