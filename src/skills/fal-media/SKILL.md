---
name: fal-media
description: Generate images and videos with fal.ai (T2I, T2V, I2V)
version: 1.0.0
tools: [fal_generate_image, fal_generate_video]
---
# fal-media Skill

Additive media generation via `fal.ai` using `@fal-ai/client`.

Environment:
- `FAL_KEY` (preferred)
- `FAL_API_KEY` (alias)

Config overrides:
- `media.fal.outputDir`
- `media.fal.timeoutMs`
- `media.fal.defaults.imageModel`
- `media.fal.defaults.videoTextModel`
- `media.fal.defaults.videoImageModel`
