---
id: fix-main-session-stale-instructions
kind: fix
title: "Rotate Main session thread when instructions or tools change"
parent:
created: 2026-12-22T06:26:39Z
---

# Rotate Main session thread when instructions or tools change

## Goal

Track Main session prompt and tool definition fingerprint in SQLite and rotate Main to a fresh Codex thread after recovery whenever MAIN_INSTRUCTIONS or roleTools.main changes, while keeping recovery, trace attribution, and turn idempotency intact.

## How to read this ticket

Live status is derived from the immutable files in `ticket-events/`.
Use the `manage-tickets` skill (`show fix-main-session-stale-instructions`) or open the board. Do not edit or delete event files.
