# Releasing Sampadha Portal

How a change gets from this folder to https://racrm.fintecindia.com, how to check it, and how to back
it out. There is one environment today: production. Until the staging copy below exists, every
release is tested on the live site, so follow the order and do the checks.

## The three parts of a release

| Part | Lives in | Goes live with | Reaches users |
|---|---|---|---|
| Database | `supabase/migrations/*.sql` | `supabase db query --file` | At once |
| Server functions | `supabase/functions/*` | `supabase functions deploy` | At once |
| Site | `Sampadha-v2/` | `npm run publish:v2` | Within about a minute (Hostinger pulls branch `deploy-v2`) |

A release may have one, two or all three. **Always go in that order: database, functions, site.**
The site calls the database and the functions, so shipping the site first shows users buttons that
fail. The reverse is safe: a new database function nobody calls yet harms nothing.

## Before releasing

- [ ] The change is committed on `main`. `npm run publish:v2` publishes commits, not unsaved files.
- [ ] `node --check` passes on every changed `.js` file.
- [ ] `npm test` passes. It checks the Quick input and advice CSV parsers, subscription periods and
      the invoice wording (files in `tests/`). Add a test with any change to those.
- [ ] Each new migration is one file, wrapped in `begin; … commit;`, so it applies fully or not at all.
- [ ] A migration only adds (columns, functions, triggers). If it changes or drops something the
      live site still uses, split it: release the site change first, the removal later.
- [ ] If the wording of a disclosure changed, it changed in both `Sampadha-v2/config.js` and
      `supabase/functions/_shared/disclosure.ts`.
- [ ] Not during market hours if the change touches sending reports, broker orders or CARE PaRRVA.
- [ ] You know which checks below you will do, and who can sign in as each role to do them.

## Releasing

Run from a PowerShell terminal. Skip a step that has nothing to release.

1. **Database.** One command per new migration, oldest first:

   ```powershell
   npx.cmd supabase db query --remote=nxtyswlxnmekpvlfuucg --workdir E:\Sampadha_Mahogha --yes --file E:\Sampadha_Mahogha\supabase\migrations\<file>.sql
   ```

   Read the output. An error means nothing was applied (the file is one transaction): fix the file
   and run it again. "Already exists" means it was applied earlier.

2. **Functions.** Name only the ones that changed. A change under `_shared/` means every function
   that imports it:

   ```powershell
   npx.cmd supabase functions deploy <name> <name> --project-ref nxtyswlxnmekpvlfuucg --use-api --workdir E:\Sampadha_Mahogha
   ```

3. **Site.**

   ```powershell
   npm.cmd --prefix E:\Sampadha_Mahogha run publish:v2
   ```

   ```powershell
   git -C E:\Sampadha_Mahogha push origin main
   ```

4. **Confirm the site is serving it.** Wait a minute, then:

   ```powershell
   npm.cmd --prefix E:\Sampadha_Mahogha run check:live
   ```

   It compares every script, stylesheet and page on the live site with branch `deploy-v2` and checks
   the PaRRVA relay. If it still reports differences after a few minutes, open hPanel →
   racrm.fintecindia.com → Advanced → GIT, check the repository is connected to branch `deploy-v2`,
   and press Deploy. (On 27 Nov 2026 that connection was missing and a release sat unserved.)

## After releasing: checks on the live site

Do the first block every time. Do the rest when the release touched that area.

**Every release**

- [ ] Sign out, then sign in with a login ID and password, then the emailed code.
- [ ] Sign in with a login ID and an email code alone.
- [ ] The page you changed loads, with no error in the browser console (F12).
- [ ] Admin → Overview and Admin → Audit trail load.

**Reports (Multi or Cash)**

- [ ] Create a draft and open its PDF preview.
- [ ] Press Send: the summary opens, lists the right clients and warnings, and Go back sends nothing.
- [ ] Discard the draft you made (Multi Segment → Created reports → Discard draft).

**Subscriptions and payments**

- [ ] Admin → Client subscriptions lists every client with the right end date and days left.
- [ ] Open Renew on one client: the new period and invoice amounts in the summary are right. Close it.
- [ ] Payment details → open one invoice (or receipt): the amounts add up and Print shows one page.

**Email**

- [ ] Admin → Broker auto-email → send a test email, and it arrives.
- [ ] Admin → Email delivery shows it as Sent, not Failed or Queued for more than two minutes.

**Client view** (needs a client login)

- [ ] Reports, All recommendations, Subscribed products and Help open.

## Backing a release out

- **Site.** Revert the commit on `main`, then publish again. This is quick and safe:

  ```powershell
  git -C E:\Sampadha_Mahogha revert <commit>
  ```

  then steps 3 and 4 above.

- **Functions.** Check out the earlier commit's function folder and deploy it again with step 2.

- **Database.** Migrations are not reversed automatically, and data written since cannot be
  un-written. If a migration must be undone, write a new migration that undoes it and release that.
  This is why migrations should only add: an unused column or function can simply stay.

- **A report sent in error** is not a release problem: withdraw it in the portal.

## Staging copy (tooling ready, not switched on)

Today a mistake in a release is found by a client. A staging copy removes that: a second, separate
portal with its own database and made-up clients, where a release is tried first.

The code side is in place: the site picks its Supabase project from the host name, the publish and
check commands take a staging form, and a script builds the staging database. None of it has run,
because the staging project and subdomain do not exist yet. To switch it on:

1. **Create a second Supabase project** ("Sampadha staging") in the Supabase dashboard. This is the
   cost and the decision: check the plan the account is on, since a free project may be enough.
   Note its project ref, URL and publishable key.
2. **Build its database.** This applies every migration in order, then `supabase/seed_v2.sql`:

   ```powershell
   npm.cmd --prefix E:\Sampadha_Mahogha run staging:db -- <staging-project-ref>
   ```

   It refuses the production project. It has never been run, so expect to fix a step or two the
   first time (for example an extension such as `pg_cron` that must be enabled in the dashboard
   first). Then create demo logins with `npm run seed:demo`, with `.env` pointed at the staging
   project. Demo logins must never be created on production.
3. **Deploy the functions** to it (step 2 of Releasing, with the staging project ref), and set its
   secrets:
   - a test mailbox for SMTP, so no real client is ever emailed;
   - `PORTAL_URL=https://staging-racrm.fintecindia.com`, so links in emails point at staging;
   - `ESIGN_RETURN_ORIGINS=https://staging-racrm.fintecindia.com`;
   - no `PDC_RELAY_KEY`, so nothing can be filed with CARE PaRRVA from staging;
   - the eSign provider's sandbox key if they offer one, otherwise leave eSign unset.
4. **Fill in `SAMPADHA_STAGING`** in `Sampadha-v2/config.js` with the staging URL and publishable
   key, and commit. Until then the staging host shows an error and never uses production.
5. **Create the subdomain** `staging-racrm.fintecindia.com` in hPanel and connect its GIT page to
   branch `deploy-v2-staging` (the first staging publish creates the branch).

From then on, a release goes to staging first:

```powershell
npm.cmd --prefix E:\Sampadha_Mahogha run publish:v2:staging
```

```powershell
npm.cmd --prefix E:\Sampadha_Mahogha run check:live:staging
```

Apply new migrations and functions to the staging project the same way as production, run the
checks above on the staging site (it shows a brown "Staging copy" bar at the top), then release to
production. A few email texts written inside older migrations name the production address; that is
harmless on staging because its mail goes to the test mailbox.

What staging cannot prove: real NSE filing, real Aadhaar eSign, and each client's own Gmail
connection. Those still need care on the first production use after a change.

## Not covered yet

- **Automated tests** cover the parsers only (`npm test`). The broker order text is built inside
  the database (`v2_private.broker_instruction_lines`) and is not tested: that needs the staging
  database. Nothing tests the screens.
- **Monitoring.** Admin → System health looks for failed or stuck emails, a stopped subscription
  job, failed PaRRVA filings, a down relay and work left waiting, and the Admin overview shows a
  notice when it finds something. It only tells someone who signs in: nothing sends an alert to a
  phone or mailbox when a failure happens.
- **Backups.** Supabase keeps its own; restoring one has never been rehearsed.
