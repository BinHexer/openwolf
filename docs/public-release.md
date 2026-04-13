# Public Release Readiness

OpenWolf is public source, but public package releases must pass this checklist before maintainers publish them broadly.

## Current Position

- Source repository: public GitHub repository.
- Package target: public npm package metadata is configured in `package.json`.
- Supported contract: v0.1 local-first runtime with Telegram and WhatsApp as supported channels.
- Experimental/internal surfaces: broader adapters and control-plane pieces may exist in code before they are documented as public support.

## Release Checklist

Before tagging a release:

1. Run `pnpm install --frozen-lockfile`.
2. Run `pnpm typecheck`.
3. Run `pnpm test`.
4. Run `pnpm build`.
5. Run `pnpm public:safety`.
6. Run `pnpm release:check`.
7. Confirm `CHANGELOG.md` has a release entry.
8. Confirm generated package contents contain only intended files:

```bash
npm pack --dry-run
```

## Secret And Private-Data Gate

`pnpm public:safety` blocks obvious public-repo leaks:

- local workstation paths such as `/Users/<name>/...`
- private package registry configuration such as `npm.pkg.github.com`
- GitHub Packages-only publish tokens
- common live secret token formats
- private migration names that should not appear in public onboarding docs

This check is not a full secret scanner. Maintainers should still review staged diffs manually before publishing.

## Public Package Publishing

The release workflow expects an npm automation token stored as `NPM_TOKEN` in GitHub Actions secrets.

The package is scoped as `@hxr/openwolf`. If the npm organization or package scope is not available, either create it before release or update the package name intentionally in a separate migration PR.

## What Not To Publish

Do not publish:

- production configs
- generated `.npmrc` files
- private deployment inventories
- local transcripts, sessions, memory files, or media
- screenshots/logs containing tokens or customer data
- private TinyClaw or fleet-management repo details
