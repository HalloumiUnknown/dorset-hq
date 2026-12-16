# Dorset HQ: project rules for Claude

Simple sharehouse organiser PWA: personal repeating tasks, weekly house jobs, a house calendar, shopping lists. Keep it simple; build nothing nobody asked for (parked: floor plan, recipes, meals, pantry, AI). Owner: Joseph. Windows + PowerShell: give PowerShell commands, not bash.

## Architecture (don't change without asking)
- Static PWA, vanilla JS ES modules, **no build step, no dependencies**. Hosted free on GitHub Pages from a **public** repo.
- Code is public; **data is private** behind Supabase auth. Row Level Security (RLS) does the enforcement, never the UI.
- All persistence goes through `data.js` (offline queue + sync) and `api.js`. Pure logic lives in `logic.js` and `store.js` (no DOM, no network) so it is unit-testable and portable to a future native app.
- Offline service worker: bump `VERSION` in `sw.js` on every deploy.

## Privacy (public repo)
- Never put a street name, suburb or address in the repo, site URL, app title, commit messages or test data. The app is called "Dorset HQ".
- Never commit exports/backups, `.env` files, or any key. The Supabase **anon** key is public by design and may be in client code; the **service_role** key must never be in the repo, the client, or any file Claude reads.
- Sign-ups are open (Joseph's decision, 2026-12-16): anyone can make an account in the app (username = name@dorset-hq.invalid, email confirmation off). House access still needs a single-use invite code AND the owner's approval; an account without them sees nothing but its own data.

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
