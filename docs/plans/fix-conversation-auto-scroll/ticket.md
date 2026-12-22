---
id: fix-conversation-auto-scroll
kind: fix
title: "Auto-scroll conversation stream on user prompt, new replies, repo switch, and layout resize"
parent:
created: 2026-12-22T07:53:06Z
---

# Auto-scroll conversation stream on user prompt, new replies, repo switch, and layout resize

## Goal

Automatically scroll ConversationStream to the bottom whenever the user submits a message, switches repositories, receives new replies while near the bottom, or when top bar resize shrinks the stream while pinned to bottom, without hijacking scroll when the user manually scrolled up to read history.

## How to read this ticket

Live status is derived from the immutable files in `ticket-events/`.
Use the `manage-tickets` skill (`show fix-conversation-auto-scroll`) or open the board. Do not edit or delete event files.
