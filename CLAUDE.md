# CLAUDE.md

Hallpass: a Manifest V3 Chrome extension plus a local stdio MCP server that lets coding agents
drive the user's own Chrome under per-site, per-action consent given in the side panel.

- Commands are the scripts in `package.json`. `npm run test:contract` needs `npm run build` first.
- A behaviour change comes with the one focused failing test that would have caught its absence.
