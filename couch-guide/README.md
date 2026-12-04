# The Couch Guide (parked)

Our shared TV and movie tracker. This folder keeps everything needed to pick the project back up.
It lives here, inside the HowTall project, only for safekeeping. It has nothing to do with the height tracker.

## Where things stand (December 4, 2026)

**In use today:** the claude.ai version, at https://claude.ai/artifact/VBx1PW1ACrYpAdu43XovuK.
It holds our shows, episode progress, ratings and reminders, and a scheduled task called
"Couch Guide morning update" refreshes its episode dates from TVmaze every morning.

**Parked:** a standalone web-app version with its own address, real posters, email-code sign-in and a
Supabase database. It's built and was tested in a browser against a stand-in database, but it was never
published or connected to a real Supabase project. We paused it to keep the one free Supabase project slot
for AskMyDad.

## What's in this folder

| Folder | What it is |
| --- | --- |
| `claude-artifact/` | A backup copy of the claude.ai version's page (`index.html`) and its morning refresh script (`refresh.py`). |
| `web-app/` | The standalone version: a static site for GitHub Pages, no build step. Its own `README.md` has the set-up checklist. |
| `web-app/supabase/schema.sql` | Database tables and the rule that only household emails can see or change the list. Tested on a real Postgres database. |
| `web-app/supabase/setup-with-our-shows.sql` | The same setup plus our eight shows as of December 1, 2026. Replace the two example email addresses before running. |

## To finish the standalone version later

1. Create a public GitHub repository named `couch-guide`, copy `web-app/` into it, and allow the Claude GitHub App on it.
2. In a Supabase project used only for this, run `web-app/supabase/setup-with-our-shows.sql` in the SQL Editor, with our real email addresses in it.
3. Put that project's Project URL and publishable key in `web-app/config.js`. Never the secret key.
4. Turn on GitHub Pages, then follow the Supabase sign-in settings in `web-app/README.md`.
5. Our list may have changed since December 1: export the latest from the claude.ai version before switching.

Don't set this up inside the RingersLLC Supabase project: sign-in settings are shared across a whole project.
