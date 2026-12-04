# The Couch Guide

A shared tracker for the shows and movies we're watching: which episode we're on, where each one streams, and what's coming soon.

- **Tonight**: what's ready to watch (one tap to mark it), what's airing this week, and every show we're in the middle of, each with an episode grid.
- **Coming soon**: premieres, new episodes and movie releases as calendar cards, with reminders and an "Add to Google Calendar" link.
- **Our library**: everything, with filters (lists, movies, ratings), search, and grouping by streaming service, air day, type or rating.
- 👎 / 👍 / ♥ ratings, Undo after every change, and live sync between phones.

Episode data comes from the free [TVmaze API](https://www.tvmaze.com/api). Data lives in a Supabase project that only household members can read.

## How it's built

A static site with no build step, served by GitHub Pages.

| File | What it is |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The app |
| `config.js` | The Supabase project URL and **publishable** key (both public by design) |
| `vendor/supabase-2.119.0.js` | Supabase's browser library, pinned |
| `supabase/schema.sql` | Tables, access rules and live updates. Run once in Supabase's SQL Editor |
| `manifest.webmanifest`, `icons/` | Lets phones add it to the home screen like an app |

## Set-up checklist

1. **Supabase → SQL Editor:** run `supabase/schema.sql`, then add the household's email addresses:
   `insert into public.members (email) values ('you@example.com'), ('them@example.com');`
2. **Supabase → Authentication → URL Configuration:** set **Site URL** to the GitHub Pages address and add it under **Redirect URLs**.
3. **Supabase → Authentication → Emails → Magic Link template:** add `{{ .Token }}` so the email includes a 6-digit code. (Phones that open the app from the home screen sign in with the code; a link would open in the browser instead.)
4. **`config.js`:** fill in the Project URL and publishable key.
5. **GitHub → Settings → Pages:** deploy from the `main` branch, root folder.

Never put Supabase's *secret* / *service_role* key in this repository.
