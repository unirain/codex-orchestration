---
id: design-to-impl-pipeline
kind: feature
title: "Design-to-Impl SDLC Pipeline (MVP-0/1/2)"
parent:
created: 2026-12-23T08:52:33Z
---

# Design-to-Impl SDLC Pipeline (MVP-0/1/2)

## Goal

Upgrade the Design-to-Impl pipeline across three tiers: fix Design FS/stage bugs and mount immutable /handoff/:ro snapshots (MVP-0), integrate upstream unirain/sdlc-tickets with structured Deliverable Ticket and human GATE orchestration (MVP-1), and add Design Revision reflow, independent Verifier, Repo Researcher, and optional remote integration branch (MVP-2).

## How to read this ticket

Live status is derived from the immutable files in `ticket-events/`.
Use the `manage-tickets` skill (`show design-to-impl-pipeline`) or open the board. Do not edit or delete event files.
