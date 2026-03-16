# Python Sidecars

OpenWolf supports optional Python sidecars for isolated capabilities where Python libraries are a clear win.

## Contract

- Input: JSON via stdin
- Output: JSON via stdout
- Envelope:

```json
{ "ok": true, "data": {} }
```

or

```json
{ "ok": false, "error": { "code": "E_CODE", "message": "reason" } }
```

## Runtime guarantees

- Sidecar timeout and retry policy are controlled by TypeScript caller.
- Sidecar failure must not break core channel routing.
- Sidecars never own Telegram/WhatsApp webhook/channel lifecycle.

## TypeScript API

Use `runPythonSidecar` from:

- `src/core/sidecar/python-sidecar.ts`

This API validates envelope shape and supports retries for transient failures.
