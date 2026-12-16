# Dorset HQ

Private home, cleaning and (soon) meal organiser. Installable PWA, works offline.

**Now:** a floor plan home screen (pan, pinch-zoom; open a room to see and arrange its furniture), recurring chores per room or piece of furniture (due date counts from "last done"), templates and due views. Everything is stored in Supabase behind logins:
- **House login** (one shared password): a phone can look at the house plan and the shared rooms' chores, nothing more. The admin sees each phone by name and can kick any of them off.
- **Your own login**: tick things off, edit shared rooms and your own private rooms. New housemates join with a single-use invite code and wait for admin approval.
- **Private rooms** (bedrooms, bathroom) show as locked outlines to everyone not in them. Row Level Security in the database enforces all of this; the app only follows along.

**Next:** recipes, meal plan, shopping list, pantry and forecast.

The app talks to Supabase through its own small client (`api.js`, no third-party library). `config.js` holds the project URL and the publishable key, which is public by design: on its own it can read nothing.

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
This includes static checks on the migrations (RLS on every table, nothing granted to anon, etc.).

### Supabase RLS tests
CI (`.github/workflows/test.yml`) applies `supabase/migrations/*.sql` to a throwaway local Supabase database and runs `supabase/tests/rls.test.sql`, which acts as different users (logged out, outsider, pending, member, admin, owner, new invitee, and the house login on registered / revoked / new phones). The script always ends with an error so everything rolls back; `RLS TESTS PASSED: N of N` means all good.

### Database deploys
Merging a new migration to `main` runs `.github/workflows/deploy-db.yml`, which applies it to the real project. Its secrets live only in the GitHub `production` environment, restricted to `main`.

## Deploy on GitHub Pages (free)
1. Create a GitHub repo (it will be public on the free plan, which is fine: it holds no personal data).
2. Push these files to the repo root. Don't commit exports/backups or any keys.
3. Repo Settings > Pages > Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
4. Visit `https://<you>.github.io/<repo>/`. On iPhone: Safari > Share > Add to Home Screen.
5. When you change files, bump `VERSION` in `sw.js` so installed copies refresh.

## Privacy
The code is public; the data isn't. Anyone can open the site, but without the house password or their own account they only see the welcome screen, and the database refuses everything else. Sign-ups are off in Supabase: accounts are made by the admin.

## Data safety
Settings > Download a copy saves what you can see as a JSON file. It isn't locked, so keep it private and never commit it.
