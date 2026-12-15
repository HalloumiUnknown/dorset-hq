# Dorset HQ

Private home, cleaning and (soon) meal organiser. Installable PWA, works offline.

**Now:** a floor plan home screen (pan, pinch-zoom, drag furniture, reshape rooms; zoom in to see furniture and due tasks), recurring tasks per room or piece of furniture (due date counts from "last done"), templates, due views, backup/restore. Data is stored on the device (`localStorage`). The repo only contains a generic sample house; your real layout stays on your device (and later in the private database).
**Next:** Supabase logins and sync (database in `supabase/migrations/`: shared and private rooms, a view-only house login per registered phone, invites with admin approval), then recipes, meal plan, shopping list, pantry and forecast.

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

## Important: Phase 1 privacy
There is no login yet. Anyone who opens the URL sees an empty/starter app, **not your data**, because your data lives only in your own browser. Don't deploy the multi-user version until Supabase auth and RLS are in place and tested.

## Data safety
Settings > Export backup downloads a JSON file. Do this occasionally; browser storage can be cleared.
