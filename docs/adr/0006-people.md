# 0006. People: a timeline per person, shared resources, meetings and timed follow-ups

- **Status:** Accepted (2026-12-03)
- **Date:** 2026-12-03
- **Target release:** 0.6.0

## Context

Keel knows a person only as a handle on a commitment. Talking to people about a project needs more: who I met, what was said, what I sent them, when we meet next, and what I should do if they stay silent. A date-only commitment can't say "7:30 pm", and nothing stops me chasing someone who has already answered.

## Decision

1. **A person gets a profile** (role, organisation, location, time zone, email, link) and a **link to each project** with a stage: new, contacted, accepted, replied, meeting, met, closed. Stages move forward on their own and never move back unless set by hand.
2. **Interactions** (`n1`) form the timeline: when, channel, direction (in, out, note), a summary and optionally the full text.
3. **Resources** (`r1`) are titles with a location (link or path). A **share** records who got which one.
4. **Meetings** (`m1`) have a start instant, the other side's time zone, a length, a link and a status: proposed, confirmed, held, missed, cancelled. Both local times are shown.
5. **Follow-ups stay commitments.** `owe` gains `remind:` (a time), `draft:` (the message to send) and `--unless-reply`. Logging an incoming message from that person drops the open `--unless-reply` follow-ups created before it, and says so.
6. **Reminders leave Keel as a calendar file.** `ics` writes upcoming meetings and timed follow-ups with alerts, with stable ids so a second import updates the same events.
7. **Keel never sends anything.** Drafts are text the user reads, edits and sends.

## Options considered

- **Notes inside lists.** No dates, channels, reminders or sharing record. Rejected.
- **A new "follow-up" item beside commitments.** It would need its own place in today, review and export. Rejected in favour of three columns on commitments.
- **Google Calendar sync.** Needs OAuth setup and stored tokens. Deferred.
- **Web push for meetings.** Needs `keel serve` always running and a subscribed device. Deferred.

## Consequences

- One additive migration; older data needs nothing. Export version becomes 4, so an older Keel refuses a newer export.
- Devices sharing a synced database should all update before using these commands.
- Contact details are personal data in the user's own database and exports. Nothing is sent anywhere.
- Importing a calendar file doesn't reliably delete events in every calendar app, so a cancelled follow-up may need deleting by hand.
- No new phone screens in this release.
