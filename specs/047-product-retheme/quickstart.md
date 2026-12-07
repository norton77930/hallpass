# Quickstart: validating 047

Prerequisites: `npm install`, `npm run build`, the test certificate (`npm run test:certs:verify`), and the
native host registered for this checkout (`npm run agent-host:install`, an owner step).

## Machine checks

```powershell
npm run typecheck
npm test                 # palette-047, panel-a11y, settings-*, agent-shell*, mcp-setup, routes, overview-model
npm run build
npm run test:contract    # locales, release build, host/extension version pin
npm run snapshot:check
```

## Live and visual checks (verify-hallpass)

```powershell
node .claude/skills/verify-hallpass/scripts/verify.mjs launch
node .claude/skills/verify-hallpass/scripts/verify.mjs doctor
node .claude/skills/verify-hallpass/scripts/verify.mjs capture --states <047 state ids> --out test-results/verify-hallpass/047-<run>
node .claude/skills/verify-hallpass/scripts/verify.mjs cleanup
```

The 047 states (added in S5): panel conversation with a consent card, sessions, and not-connected (with and
without a known MCP path); settings Overview (fine, one item, empty fixture) and each tab; each in light and
dark × zh-TW and en-US. Compare each `<id>.png` with `specs/047-product-retheme/design/` (judged, not
pixel-exact).

## Scenarios to walk

1. Light, then dark: panel, settings and a page with the corner card show no warm colour, the header runs
   edge to edge, and the glow matches the accent.
2. Settings opened with nothing pending → "Everything is fine". Make a skill outdated → "1 thing needs you",
   and its button opens Outside agents.
3. Open `settings.html#agents`, `#tools`, `#sites?site=https://localhost:19443` → Usher, Usher, Sites with
   the row marked.
4. Panel with no agent connected after one relay start → "Copy MCP setup"; read the clipboard back and
   compare with the line `install.ps1` printed. Restart the browser with the helper unregistered → the
   button still copies the last path.
5. Fresh profile, helper never reached → the next-step line says to run the installer, and "Check again" is
   primary.
6. Fresh install fixture in zh-TW and en-US: every empty place has a next-step sentence, and none is clipped
   at panel widths 320 px and 500 px or page width 800 px.
