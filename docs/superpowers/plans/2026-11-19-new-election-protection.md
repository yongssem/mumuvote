# New-election protection implementation plan
> Execution: inline in the authorized independent Z: clone; root performs the separate review and deployment.

Goal: protect only newly created elections without adding student login or changing voting steps.
Architecture: private capability ACL, WIF server gateway, direct Firestore denial for vote paths; legacy records are never auto-claimed.
Spec: registration-finalization/vote-gateway-feasibility-design.json plus explicit approval for new protected elections and separate legacy transition.

- [x] RED actual-rule tests: direct get/list/write denied, legacy never claimed.
- [x] RED API contracts: owner recovery, minimal student entry/claim, duplicate/cross-class rejection, kiosk/aggregation, recursive deletion.
- [x] Implement gateway, WIF helper, dataURL-only image selection, private client key/participation storage.
- [x] Adapt all existing callers; add teacher-only recovery help and explicit legacy/error handling.
- [x] Run existing tally tests, real emulator rules/API, actual browser voting/recovery/shortcuts/export behavior, build and diff checks twice.
- [x] Document exact processing/deletion limits and prepare a local commit. No push/deploy or existing-record migration.

Review focus: lost network response after create; local key persistence failure; missing/legacy ownership; malformed picks and duplicate retries; leaked management/ballot data through student shortcuts.
Ruling: first-selection claims and school student numbers are limited participation checks, not strong proof of child identity.
Ruling: existing administrative input may accept a server-only operator key; no client constant or session flag grants server access.
Ruling: student number labels show classroom order; the existing number-input modal remains, while number values stay server-side.
