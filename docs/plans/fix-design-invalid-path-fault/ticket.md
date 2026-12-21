---
id: fix-design-invalid-path-fault
kind: fix
title: "Fix benign Design INVALID_PATH red fault and older-daemon reply metrics fallback"
parent:
created: 2026-12-21T10:13:50Z
---

# Fix benign Design INVALID_PATH red fault and older-daemon reply metrics fallback

## Goal

Allow single-file subPath in initiative_search, stop writing benign read-only INVALID_PATH mistakes to host_faults, and fall back to preceding user message trace matching for pre-upgrade daemons.

## How to read this ticket

Live status is derived from the immutable files in `ticket-events/`.
Use the `manage-tickets` skill (`show fix-design-invalid-path-fault`) or open the board. Do not edit or delete event files.
