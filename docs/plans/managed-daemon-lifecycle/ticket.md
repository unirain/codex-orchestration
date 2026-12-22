---
id: managed-daemon-lifecycle
kind: fix
title: "Manage daemon lifecycle with web app, stale-code auto-restart, UI controls, and stop-all"
parent:
created: 2026-12-22T03:16:06Z
---

# Manage daemon lifecycle with web app, stale-code auto-restart, UI controls, and stop-all

## Goal

Default CLI web to stop managed daemons on exit (with --keep-daemons opt-out), auto-restart idle stale-code daemons on attach, expose stop/restart API + UI controls + CLI stop-all.

## How to read this ticket

Live status is derived from the immutable files in `ticket-events/`.
Use the `manage-tickets` skill (`show managed-daemon-lifecycle`) or open the board. Do not edit or delete event files.
