# Coverage: 046

| Requirement | Decision | Tasks | Test |
|---|---|---|---|
| FR-664 bare names only | R-609 | T1301, T1302, T1311, T1312 | upload-store.test.ts, mcp-server-panel-upload-046.test.ts |
| FR-665 only this conversation's attachments | R-607, R-609 | T1311, T1312, T1320 | mcp-server-panel-upload-046.test.ts, panel-upload-046.integration.test.ts |
| FR-666 no upload directories, card or list write | R-609 | T1311, T1312, T1314 | mcp-server-panel-upload-046.test.ts |
| FR-667 site consent as for any change (Q3) | — (unchanged gate) | T1316 | panel-local-pages-042.test.ts (existing gate tests) |
| FR-668 local tab refused before the page gets bytes (amended) | R-610 | T1316 | panel-local-pages-042.test.ts |
| FR-669 outside agents unchanged | R-609 | T1315 | existing upload tests |
| FR-670 descriptor text, shape unchanged | R-613 | T1321 | agent-tools-008 / agent-upload contract |
| FR-671 whole conversation, across restarts | R-607, R-608 | T1309, T1310, T1320 | broker-upload-store-046.test.ts, integration |
| FR-672 files, pictures, screenshots uploadable | R-607, R-612 | T1303, T1304 | broker-attachments.test.ts |
| FR-673 diagnostics, no path in answers | R-609 | T1311 | mcp-server-panel-upload-046.test.ts |
| FR-674 design notes corrected | R-613 | T1323 | — (doc) |
| FR-675 non-text files kept, named, unreadable | R-611 | T1303..T1308, T1332 | broker-attachments, broker-conversation-attachments, broker-replayed-attachments, composer-attach-files.test.tsx |
| FR-676 pictures named | R-612 | T1303..T1308 | same |
| FR-677 too large refused at upload | R-609 | T1311 | mcp-server-panel-upload-046.test.ts |
| SC-298 0 bytes read / 0 questions on refusal | R-609 | T1311, T1313, T1314, T1320 | unit + integration |
| SC-299 attached file reaches the input | R-609 | T1320 | integration (fake worker) |
| SC-300 outside tests unchanged | — | T1315 | existing |
| SC-301 no path in panel answers | R-609 | T1311 | unit |
| SC-302 PDF uploadable in a later turn, after restart | R-607, R-608 | T1320, T1335 | integration; owner trial |
