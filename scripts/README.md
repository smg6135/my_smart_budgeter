# Repository scripts

Run commands from the repository root unless noted. Cloud deployment and Firebase emulator scripts have been retired. These helpers do not start an EAS build or deploy a backend.

## iOS simulator helpers

The manual GitHub direct-release workflow uses [ios/ci-signing.sh](ios/ci-signing.sh), [ios/ci-export-options.py](ios/ci-export-options.py) and [ios/verify-release.py](ios/verify-release.py). These are CI-only helpers for the protected signing environment; never print signing secrets or check generated signing assets into source. [Workflow setup](../docs/TESTFLIGHT.md#github-macos-runner).

For a signed device archive and optional direct Apple upload, use [ios/release-testflight.sh](ios/release-testflight.sh) on a Mac signed into the Apple developer account in Xcode. It does not call EAS Build/Submit. See [release instructions](../docs/TESTFLIGHT.md#direct-xcode-release-without-eas-build).

Requires macOS and current Xcode command-line tools. Reuse a matching native artifact when native dependencies have not changed; do not dispatch native CI merely to check documentation.

| Script | Purpose |
| --- | --- |
| [ios/download-ios-simulator.py](ios/download-ios-simulator.py) | Download an existing HTTPS EAS simulator artifact from `POCKET_SIMULATOR_URL` into `/tmp/pocket-native`; requires Python 3.12+ for safe tar extraction. |
| [ios/smoke-ios-launch.py](ios/smoke-ios-launch.py) | Boot an available iPhone simulator, install the supplied `.app`, and verify the local Overview. Optional `--local-ai` waits for the test-only AI marker. |
| [ios/check-ios-screen.swift](ios/check-ios-screen.swift) | Use Vision to check a simulator screenshot for Overview, budget and spent labels; called by the launch helper. |

```bash
POCKET_SIMULATOR_URL='<matching HTTPS artifact URL>' python3 scripts/ios/download-ios-simulator.py
python3 scripts/ios/smoke-ios-launch.py /path/to/PocketBudget.app
```

The launch helper replaces the simulator installation and relaunches it; use a test simulator. AI smoke mode requires an artifact with the test-only flag; never enable that flag for a customer release. Keep signed artifact URLs out of committed files.

## Asset generation

[assets/generate-icons.mjs](assets/generate-icons.mjs) rasterizes the code-authored leaf mark to the mobile SVG, icon and favicon assets. Requires Node 24, installed mobile dependencies and Playwright Chromium:

```bash
node scripts/assets/generate-icons.mjs
```

This intentionally rewrites files in `apps/mobile/assets`; review generated changes before committing. It is not run by normal CI.


## Receipt diagnostics

From the repository root, run `apps/mobile/node_modules/.bin/tsx scripts/debug/receipt-flow.ts` (`tsx.cmd` on PowerShell). Opens no services and writes ignored `.tools/receipt-debug/report.html` and `results.json` reports. Each case shows READY/REVIEW/FAILED, final title/detail/merchant/amount/date/category, failure stage/message, regression checks and expandable raw traces. Six scenarios cover valid/noisy OCR, invalid date, extraction failure, category failure and image decode failure. The command exits nonzero on regression-check failures. Inputs and AI responses are controlled fixtures; this tests the production pipeline, not native OCR/model accuracy. No ledger entries are created.

For actual photos, enable **Tools > Receipts > Debug** in a compatible mobile build and choose photos. Each review includes the image, OCR/confidence/bounds, parser output, extraction/category prompts and responses, validation and stage timings. Debug mode pauses automatic additions; manual save and duplicate protection remain. Traces are memory-only, cleared when debug is switched off or the batch is discarded; nothing is sent to a server. Native OCR and local inference cannot run in the Windows web preview.
