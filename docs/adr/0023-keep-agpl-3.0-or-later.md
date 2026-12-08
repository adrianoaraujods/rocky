---
status: accepted
---

# Keep AGPL-3.0-or-later

Rocky stays **AGPL-3.0-or-later**, with contributions under the DCO. The driver wants Rocky to stay free, wants to discourage anyone selling a closed Rocky app, and wants forks to feed back rather than drift away. No open-source license can forbid selling. Among open-source licenses, the AGPL is the strongest barrier: anyone who distributes a modified Rocky, or runs a modified Rocky server for others (the self-hosted server, ADR-0019), must publish their source under the AGPL, so their changes can always be pulled back into Rocky. The earlier reasoning ("the whole app is a server") is replaced by this one.

## Considered Options

| | Apache-2.0 | AGPL-3.0 (chosen) | Source-available (FSL-1.1, PolyForm Noncommercial) |
|---|---|---|---|
| Can it be sold? | Yes, even closed | Yes, but only with full source under the AGPL | FSL: not as a competing product for 2 years, then Apache or MIT. PolyForm NC: never |
| Closed forks | Allowed | Not allowed | Not allowed |
| Open source | Yes | Yes | **No** |
| F-Droid, Debian | Yes | Yes | No |

Source-available licenses fit "nobody may sell it" more tightly, but they cost the open-source label, F-Droid and Linux distributions, and some contributors.

## Consequences

- Apache-2.0 code (Typbase, Typst) may be included. GPL-2.0-only code may not.
- With the DCO, contributions arrive under the AGPL and can't be relicensed. Selling commercial licenses later would need a CLA instead.
