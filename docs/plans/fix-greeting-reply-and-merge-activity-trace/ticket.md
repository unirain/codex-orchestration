---
id: fix-greeting-reply-and-merge-activity-trace
kind: fix
title: "Reply to greetings in Main and merge completed activity records into Trace"
parent:
created: 2026-12-22T03:01:21Z
---

# Reply to greetings in Main and merge completed activity records into Trace

## Goal

Update MAIN_INSTRUCTIONS so direct user greetings and casual chat receive kind='reply' instead of silent ignore, and remove completed Main/Design/Worker activity cards from ConversationStream so execution history lives cleanly in Trace.

## How to read this ticket

Live status is derived from the immutable files in `ticket-events/`.
Use the `manage-tickets` skill (`show fix-greeting-reply-and-merge-activity-trace`) or open the board. Do not edit or delete event files.
