# Sampadha Research Portal

The portal of Sampadha, a SEBI-registered Research Analyst: Admin, Research Analyst, Sales and
Client roles, live at https://racrm.fintecindia.com.

| Where | What |
|---|---|
| [`Sampadha-v2/`](Sampadha-v2/) | The website: plain HTML, CSS and JavaScript, no build step. Its [README](Sampadha-v2/README.md) explains the screens and the security model. |
| [`supabase/`](supabase/) | The back end: database migrations (schema `v2`) and server functions. |
| [`scripts/`](scripts/) | Publishing, the live check, vendor files and the staging database builder. |
| [`tests/`](tests/) | Automated tests for the parsers and calculations: `npm test`. |
| [RELEASE.md](RELEASE.md) | How a change reaches the live site, the checks to do, and how to back it out. |

## Everyday commands

```powershell
npm.cmd run serve:v2      # the site on http://localhost:8766 (uses the live database)
npm.cmd test              # automated tests
npm.cmd run publish:v2    # publish committed changes to the live site
npm.cmd run check:live    # confirm the live site matches what was published
```

Never put the Supabase secret key in `Sampadha-v2/`: the browser uses the publishable key only, and
access is enforced in the database.

## The retired first version (v1)

The first version of the portal lived in `Sampadha-mah/` and used the tables in schema `public`. It
was removed from this folder on 2 Dec 2026. Nothing was deleted from the database. It is kept in
two places:

- **Git tag `archive/v1-sampadha-mah`** on GitHub: the last commit that contains it.
- **Zip** at `E:Sampadha_Mahogha_archiveSampadha-mah-v1-2026-12-02.zip` on the office computer:
  the folder, its seed data and its README.

To bring the folder back exactly as it was:

```powershell
git -C E:Sampadha_Mahogha checkout archive/v1-sampadha-mah -- Sampadha-mah
```

Its old README (setup, security notes, authenticator signing) comes back with it, as
`Sampadha-mah/README.md`.
