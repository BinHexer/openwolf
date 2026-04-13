# Security Policy

## Supported Versions

OpenWolf currently supports the latest release on the `main` branch and tagged v0.1 releases. Security fixes are prioritized for the latest released version.

## Reporting a Vulnerability

Please report security issues privately before public disclosure.

Preferred path:

- Open a private GitHub security advisory for `BinHexer/openwolf` if available.
- If advisories are unavailable, contact the repository maintainer privately and include `OpenWolf security report` in the subject.

Do not include live secrets, full production configs, private keys, access tokens, or customer data in a report. Redact values and provide only the minimum evidence needed to reproduce the issue.

## What To Report

Examples of issues we want to hear about:

- Secret exposure in docs, examples, logs, packages, or release artifacts
- Authentication or authorization bypass in the control server
- Webhook signature, replay, or sender-pairing bypasses
- Path traversal, symlink escape, unsafe file handling, or SSRF issues
- Unsafe shell execution or approval-bypass paths
- Vulnerable dependency chains with a practical exploit path

## Public Repository Hygiene

This repository is public. Contributors must not commit:

- Real API keys, OAuth tokens, npm tokens, bot tokens, webhook secrets, or private keys
- Local workstation paths, internal hostnames, private IP inventories, or customer data
- Private repository names or private deployment topology unless explicitly approved for public docs
- Generated config files containing live credentials

Run this before publishing or opening sensitive PRs:

```bash
pnpm public:safety
```

## Runtime Security Notes

- Keep `senderPairing.enabled=true` and `senderPairing.requireApproval=true` for untrusted inbound channels.
- Keep `controlServer.host` on `127.0.0.1` unless you have a documented tunnel/reverse-proxy setup.
- Use separate control read/write tokens.
- Avoid legacy query-token auth unless explicitly needed for a private, trusted environment.
- Keep `bashPolicy.allowDangerous=false` unless an operator knowingly accepts the risk.
