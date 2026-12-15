# Dorset HQ: project rules for Claude

Personal household organiser PWA (cleaning/upkeep tasks, recipes, meal plan, shopping list, pantry forecast) for a sharehouse. Owner: Joseph. Windows + PowerShell: give PowerShell commands, not bash.

## Architecture (don't change without asking)
- Static PWA, vanilla JS ES modules, **no build step, no dependencies**. Hosted free on GitHub Pages from a **public** repo.
- Code is public; **data is private** behind Supabase auth. Row Level Security (RLS) does the enforcement, never the UI.
- All persistence goes through `store.js`. Pure logic lives in `logic.js` (no DOM) so it is unit-testable.
- Offline service worker: bump `VERSION` in `sw.js` on every deploy.

## Privacy (public repo)
- Never put a street name, suburb or address in the repo, site URL, app title, commit messages or test data. The app is called "Dorset HQ".
- Never commit exports/backups, `.env` files, or any key. The Supabase **anon** key is public by design and may be in client code; the **service_role** key must never be in the repo, the client, or any file Claude reads.
- Sign-ups must stay disabled in Supabase; housemates join via single-use invite codes.

## Security rules
- No `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval` or inline scripts/handlers. Build DOM with the `h()` helper (text via `textContent`).
- Keep the strict CSP in `index.html`. When Supabase is added, widen `connect-src` to that one project URL only, nothing broader.
- Every table has RLS enabled and a policy per operation. Anonymous users get nothing.
- Any schema/policy change needs an RLS test that acts as different users (member, non-member, logged out, personal vs shared). Test on a throwaway Supabase project first.
- Don't add dependencies or CDN scripts without asking. Third-party code is a supply-chain risk.
- Treat AI-written code (including yours) as a draft. Say plainly what you have not been able to verify.

## Workflow
- Work on a branch and open a PR; don't push to `main` directly. Ask before `git push`.
- Run `node --test tests/*.test.mjs` after any logic change; add tests for new logic.
- Keep CI (`.github/workflows/test.yml`), Dependabot, secret scanning and CodeQL on.
- Explain changes briefly. Flag security-relevant choices.
