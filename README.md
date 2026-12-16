# Dorset HQ

A simple sharehouse organiser. Installable PWA, works offline.

Four tabs:
- **Today**: a calendar strip and your repeating tasks for the day (daily, weekly, monthly, yearly or custom; counted from when you last did it, or on a fixed schedule). A strip shows what the house has on.
- **House**: this week's house jobs with "I'll do it" (jobs can take turns, e.g. front lawn / back lawn), a midweek nudge for unclaimed jobs, and the house calendar: guest heads-ups, and big events that need a majority of housemates to approve.
- **Shop**: reusable shopping lists. Quick add, tick as you go (works offline, syncs later), and start a new shop from a list.
- **Me**: your name, the house members, invites and approvals (admin), your data, sign out.

Two scopes only: **Mine** (just you) and **House** (approved housemates). Tasks and lists are private unless you switch on "Share with house". Row Level Security in Supabase enforces this; the app only follows along. It is access control, not encryption: whoever runs the database could read the raw data.

Code layout: `logic.js` (dates, repeats, weeks, approval rule; pure), `store.js` (the app's copy of the data and how a change applies; pure), `data.js` (sync with offline queue), `api.js` (own minimal Supabase client, no third-party library), `app.js` (screens). `config.js` holds the project URL and the publishable key, which is public by design.

## Run locally
```
cd dorset-hq
python3 -m http.server 8080      # or: npx serve
```
Open http://localhost:8080. Service workers need `localhost` or HTTPS.

## Test
```
node --test tests/*.test.mjs
```
This includes static checks on the schema (RLS on every table, nothing granted to anon, etc.).

### Supabase RLS tests
CI (`.github/workflows/test.yml`) applies `supabase/migrations/*.sql` to a throwaway local Supabase database and runs `supabase/tests/rls.test.sql`, which acts as different users (logged out, outsider, pending, members, the admin, a removed member, a new invitee and someone with no house). The script always ends with an error so everything rolls back; `RLS TESTS PASSED: N of N` means all good.

### Database deploys
Merging a new migration to `main` runs `.github/workflows/deploy-db.yml`, which applies it to the real project. Its secrets live only in the GitHub `production` environment, restricted to `main`.

## Deploy on GitHub Pages (free)
1. Create a GitHub repo (it will be public on the free plan, which is fine: it holds no personal data).
2. Push these files to the repo root. Don't commit exports/backups or any keys.
3. Repo Settings > Pages > Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
4. Visit `https://<you>.github.io/<repo>/`. On iPhone: Safari > Share > Add to Home Screen.
5. When you change files, bump `VERSION` in `sw.js` so installed copies refresh.

## Privacy
The code is public; the data isn't. Anyone can open the site and make an account (a username and password), but an account sees only its own tasks and lists until it joins the house with a single-use invite code and the admin approves it. The database (Row Level Security) refuses everything else.

## Data safety
Settings > Download a copy saves what you can see as a JSON file. It isn't locked, so keep it private and never commit it.
