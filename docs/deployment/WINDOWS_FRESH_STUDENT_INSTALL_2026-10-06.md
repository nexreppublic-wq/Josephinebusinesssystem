# Windows Fresh Student Install — 2026-10-06

1. Install Node.js 24 LTS and confirm `node --version` begins with `v24`.
2. Verify the ZIP SHA-256 in PowerShell with `Get-FileHash .\AI-BUSINESS-SYSTEM-V1-STUDENT-MASTER-MAC-RC5-20261006.zip -Algorithm SHA256`.
3. Extract the ZIP to a new folder. Local folders, paths containing spaces, OneDrive folders, network paths, and Parallels `\\Mac\Home\...` shared folders are supported. Do not copy `.env`, `storage`, `node_modules`, or a database from another system.
4. Double-click `SETUP-WINDOWS.cmd`, wait for `SETUP COMPLETE`, and press a key only after reading the success message.
5. Double-click `START-WINDOWS.cmd`; wait for `AI BUSINESS SYSTEM IS RUNNING`. The default browser opens automatically. Keep the command window open while using the Dashboard.
6. Confirm the Dashboard opens at the local URL shown in the command window.
7. Verify OpenAI/Meta/WhatsApp are disconnected, Company Brain is not configured, and CRM is empty.
8. Complete Settings → Connections → OpenAI Secure Save → Test Connection.
9. Complete Company Brain Import → Validate → Preview → Human Review → Confirm → Activate → Verify.
10. Confirm all four employees are ready only after OpenAI and the ACTIVE Company Brain are ready.

The Windows and macOS helpers call the same Node scripts and the same product source. Railway, DNS, a domain, Meta WRITE, and WhatsApp connection are not required for Lesson 01.
