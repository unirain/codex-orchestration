---
id: pinned-active-runs-and-stream-cleanup
kind: fix
title: "Move live run progress to pinned top bar, filter low-level noise, and deduplicate stream notices/doc cards"
parent:
created: 2026-12-22T07:00:51Z
---

# Move live run progress to pinned top bar, filter low-level noise, and deduplicate stream notices/doc cards

## Goal

Move live/paused/failed Main/Design/Worker execution progress out of the bottom of ConversationStream into a compact expandable pinned bar above the stream, filter low-level protocol noise from live steps, soften duplicate initiative routing notices, and show initiative doc cards only when relevant (doc written/updated or awaiting approval).

## How to read this ticket

Live status is derived from the immutable files in `ticket-events/`.
Use the `manage-tickets` skill (`show pinned-active-runs-and-stream-cleanup`) or open the board. Do not edit or delete event files.
