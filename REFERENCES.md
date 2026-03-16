# References & Inspiration

Repos that influenced OpenWolf's design, architecture, or feature set.

## Upstream
- [jlia0/openwolf](https://github.com/jlia0/openwolf) — Original OpenWolf (bash scripts + tmux). We forked the concept and rebuilt in TypeScript as an embeddable SDK.

## Core Dependencies
- [@mariozechner/pi-agent-core](https://www.npmjs.com/package/@mariozechner/pi-agent-core) — Agent execution runtime (prompt loop, tool dispatch, context management)
- [@mariozechner/pi-ai](https://www.npmjs.com/package/@mariozechner/pi-ai) — LLM provider abstraction layer

## Analyzed Forks
These repos were analyzed for feature comparison and architectural inspiration:

- [sipeed/picoclaw](https://github.com/sipeed/picoclaw) — Go, embedded focus, 10 channels
- [HKUDS/nanobot](https://github.com/HKUDS/nanobot) — Python, 3.6K lines, 12 channels
- [ComposioHQ/secure-openclaw](https://github.com/ComposioHQ/secure-openclaw) — JS, Composio integration, 500+ apps

## Internal Reference Projects
- [BinHexer/openwolf](https://github.com/BinHexer/openwolf) — TypeScript, 490K LOC. Reference for Lettermint email, WhatsApp Business API patterns, planned Lit SPA web dashboard

## Memory / Retrieval References
- [openclaw/openclaw memory docs](https://github.com/openclaw/openclaw/tree/main/docs/concepts) — Reference for QMD fallback posture, DM-first retrieval scope defaults, and memory operator workflows.
- [tobi/qmd](https://github.com/tobi/qmd) — Local hybrid memory search backend (BM25 + embeddings + reranking) used as optional OpenWolf memory sidecar.
