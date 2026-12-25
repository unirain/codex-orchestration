---
id: fix-live-ux-bugs
kind: fix
title: "Fix live ENOENT red fault, stale doc cache, unified composer target, and Design prompt copy"
parent: design-to-impl-pipeline
created: 2026-12-25T07:35:39Z
---

# Fix live ENOENT red fault, stale doc cache, unified composer target, and Design prompt copy

## Goal

Return structured NOT_FOUND for benign ENOENT/ENOTDIR/EISDIR read lookups instead of host_faults, auto-refresh initiativeDetail on SSE updates and open clicks, unify initiative follow-up into the main Composer with target chip, and suppress CLI 'reply Approve' phrasing in Design replies.

## How to read this ticket

Live status is derived from the immutable files in `ticket-events/`.
Use the `manage-tickets` skill (`show fix-live-ux-bugs`) or open the board. Do not edit or delete event files.
