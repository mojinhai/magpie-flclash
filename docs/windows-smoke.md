# Windows smoke (manual, needs a Windows mihomo.exe)

Tested with MetaCubeX mihomo v1.19.33 windows-amd64-compatible (~61 MB exe),
provided via `corePath`.

1. `MihomoCore.start` → `/version` → `stop`: mixedPort 18390, controller 18391, version v1.19.33; stopped cleanly.
2. Detached check: start the core, then `process.exit(0)` the parent. The child pid stays alive (tasklist) and controller 18393 is still LISTENING.
3. Host lifecycle with `corePath`: addProfile → ensureRunning → `settings.proxy` becomes `http://127.0.0.1:17890`; stopCore → restored to the previous value.
4. No mihomo process left behind after stop.
