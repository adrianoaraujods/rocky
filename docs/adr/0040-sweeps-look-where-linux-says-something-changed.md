---
status: accepted
---

# On Linux, a sweep looks only where the system says that something changed

The watcher's sweep (ADR-0004's model, in ADR-0013) listed every folder. In a vault of 160,000 files that took half a second to a second each time, all day long, and the pause that kept it from taking a whole core made a change show after two seconds, or eight after an `npm install`.

## Decision

- **The storage backend tells where something changed** (`Storage::changes`): in no folder, in these, anywhere, or that it does not know. This takes the place of ADR-0019's "optional watch". The sweep stays the one that finds out what changed; it only looks in fewer places. So what the system tells never has to be right about more than where to look.
- **A vault is watched whole or not at all.** One with a folder on a network drive or another filesystem that does not tell of every change, or with more folders than half of what Linux watches for a user, is swept as before. The other half is for editors and dev servers.
- **Everything is still looked at every two minutes**, when the system says that it lost count, and after a sweep that failed.
- **The vault opens first**, with only its files listed on the desktop (ADR-0041). The first sweep after that is of everything, and begins to watch each folder before it lists it, so nothing falls between the two.
- **A burst is told once a second**, and a single change within a quarter of one.

## Considered options

- **The `notify` crate:** it watches on every system, but it walks the folders itself, follows links in its own way, and has no answer for a vault that can only be watched in part. The rest of the work, which is what to do with its events, stays the same. It is the way to go for macOS and Windows, whose systems watch a whole folder tree at once.
- **Acting on the events themselves**, without a sweep: every lost or misread one would be a mistake that stays.

## Consequences

- What changes a file without Linux telling of it, such as a write through a memory map, shows within two minutes.
- Android, macOS, Windows and the browser sweep as before.
