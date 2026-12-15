# Dorset HQ

Private home, cleaning and (soon) meal organiser. Installable PWA, works offline.

**Now:** a floor plan home screen (pan, pinch-zoom, drag furniture, reshape rooms; zoom in to see furniture and due tasks), recurring tasks per room or piece of furniture (due date counts from "last done"), templates, due views, backup/restore. Data is stored on the device (`localStorage`). The repo only contains a generic sample house; your real layout stays on your device (and later in the private database).
**Next:** Supabase login + sync + household sharing (schema drafted in `supabase/schema.sql`), then recipes, meal plan, shopping list, pantry and forecast.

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
This includes static checks on `supabase/schema.sql` (RLS on every table, nothing granted to anon, etc.).

### Supabase RLS tests
The real policy tests act as different users (logged out, non-member, member, admin, owner, new invitee) and need a database:
1. Create a **throwaway** Supabase project (never your real one).
2. SQL editor: run `supabase/schema.sql`, then run `supabase/tests/rls.test.sql`.
3. The test script always ends with an error so everything rolls back. `RLS TESTS PASSED: N of N` means all good; otherwise it lists each failing test.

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
