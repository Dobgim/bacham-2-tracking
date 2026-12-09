# Global Parcel Xpress — Logistics & Freight

A React rebuild of the Global Parcel Xpress website, with a live shipment-tracking map,
a Node.js admin API, a hosted PostgreSQL database and printable invoices. The
API runs as Vercel Node.js Functions and uses Neon Postgres; no Supabase client
or local database is used.

| URL | What |
|---|---|
| `/` | The website (same design, images and animations as the original) |
| `/track` | Tracking page — search a tracking number, live map, status and history |
| `/track?code=GPX1234567890` | Tracking page for one shipment (invoice QR codes link here; old `/?track=` links redirect) |
| `/admin/login` | Admin dashboard sign-in (secure server-side authentication) |

## Run locally

```bash
npm install
npm run dev        # http://localhost:5180  and  http://localhost:5180/admin
npm run build      # production build in dist/
npm run preview
```

Copy `.env.example` to the ignored `.env.local` file and fill in the hosted
Neon `DATABASE_URL`, a random `SESSION_SECRET`, and the first admin's email
and password. The API connects to the hosted database from both development
and production; it does not create a local database. The schema is installed
automatically on the first API request.

## Deploy on Vercel

1. In Neon, create a project and database. Open **Connect**, choose the
   database, branch, and role, enable **Pooled connection**, then copy the
   PostgreSQL connection string. Keep it private.
2. In Vercel, import this GitHub repository (or open its existing project).
   Go to **Project Settings → Environment Variables** and add the values
   below for **Production**. Add them to Preview too only if you use preview
   deployments.
3. Save the variables and redeploy from **Deployments**. The first API request
   creates the database schema and, if there is no admin yet, the bootstrap
   administrator. The dashboard is at `/admin/login`.

The required server-side variables are:

- `DATABASE_URL` — Neon pooled PostgreSQL connection string.
- `SESSION_SECRET` — a random secret of at least 32 characters; generate it
  locally and do not reuse an account password.
- `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` — create the first
  admin on the first request (password must be at least 12 characters).

To generate `SESSION_SECRET` in PowerShell, run:

```powershell
$bytes = New-Object byte[] 48
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
[Convert]::ToBase64String($bytes)
$rng.Dispose()
```

Optional variables:

- `RESEND_API_KEY` and `EMAIL_FROM` — optional; required for email notifications.
- `PUBLIC_SITE_URL` — optional base URL used in shipment emails.
- `VITE_GOOGLE_MAPS_API_KEY` — optional fallback; the key can also be saved in
  Admin → Settings. Create it in Google Cloud Console → **APIs & Services →
  Credentials**, enable the Maps APIs used by the site, and restrict it to your
  website's referrer domain.

The Neon string is copied from Neon; `SESSION_SECRET` is a secret you generate
yourself. Resend API keys come from the Resend dashboard, and `EMAIL_FROM`
must use a sender domain verified there. Never put database credentials or
session secrets in the repository or send them in chat.

The database schema is created automatically. The `api/` Node.js Function and
the Vite website share the same domain and admin session cookie.
This setup starts with an empty database; it does not import Supabase records.
Remove `BOOTSTRAP_ADMIN_PASSWORD` from Vercel after the first request creates
the initial administrator.
The bootstrap credentials only create an administrator when the database has
none; they do not reset an existing admin password. Keep the password in Vercel
environment settings only, never in source control.

After the first deploy, restrict your Google Maps key (Google Cloud → APIs &
Services → Credentials) to your Vercel domain and `localhost`.

## Admin dashboard

- **Overview** — totals, shipments by status, latest shipments and quote requests.
- **Shipments** — create, edit, delete; post tracking updates; live map of the
  package; billing lines; one-click invoice.
- **Invoice** — A4, print or save as PDF, with a QR code that opens the
  shipment's live tracking.
- **Quote requests** — from the website's quote form; mark contacted/closed or
  turn one into a shipment.
- **Subscribers** — footer newsletter sign-ups, CSV export.
- **Settings** — change password, Google Maps API key, company and invoice
  details, administrators.

Customer login/account pages have been removed. Shipment tracking remains public.

Create additional admin accounts in **Settings → Administrators**. Use a
unique temporary password of at least 12 characters and share it securely.
The new admin can change it after signing in.

## How the moving package works

Each shipment stores a *checkpoint*: `progress_km` covered as of `progress_at`,
plus an average `speed_kmh` (defaults: road 60, rail 80, sea 30, air 750 km/h).

```
distance covered = progress_km + (status is In Transit / Out for Delivery
                                  ? speed_kmh × hours since progress_at : 0)
```

- The map recomputes this every second, so the package moves in real time at a
  real-world speed along the actual road route (truck/train) or the
  great-circle line (sea/air).
- Whenever the status or speed changes, a database trigger
  (`shipments_before_write`) freezes the distance covered into a new
  checkpoint. So **On Hold keeps the package exactly where it was**, and going
  back to In Transit continues from that point — nothing jumps.
- A departure date/time in the future keeps the package at the origin until then.
- Delivered puts it at the destination.

## Database

The Node.js API is the only database client. Admin routes require a signed,
HTTP-only session cookie; public routes return only tracking fields safe for
customers and accept quote/newsletter submissions:

| Endpoint | Purpose |
|---|---|
| `GET /api/public/track?code=...` | Tracking data (no sender/receiver contact details) |
| `GET /api/public/settings` | Map key + public contact details |
| `POST /api/public/quote` | Quote form |
| `POST /api/public/subscribe` | Newsletter form |

## Responsive layout and theme start-up

- **Theme scripts start in the original order.** `src/useLegacyScripts.js`
  holds jQuery's ready event until all 69 theme scripts have loaded, so
  Elementor initialises every widget (the Industries carousel, counters,
  accordions, scroll reveals) exactly as on the original page.
- **Elementor's lazy-loaded bundles** (`public/wp-content/plugins/elementor/assets/js/*.bundle.min.js`)
  were missing from the export; they come from the official Elementor 4.2.3
  release on WordPress.org.
- **`src/responsive.css`** (hand-written, loaded after the theme) prevents any
  sideways scrolling, keeps media inside its column, shows the Delivery
  Flexibility card text on touch screens (the photo becomes a banner instead of
  sliding away on hover), and makes the floating Track & Help button a compact
  badge on phones.
- The Industries carousel slides on its own (pauses on hover); this is applied
  by `tools/convert.mjs` so it survives regeneration.

Checked at 360, 390, 768, 820, 1024, 1440, 1680 and 1920 px wide: no
horizontal overflow and no clipped text.

## Project layout

```
index.html / admin.html      the two entry points (website, dashboard)
public/                      the theme's CSS, JS, fonts and images, unchanged
src/components/              website: header, footer, 19 home-page sections,
                             SiteForms (form wiring), TrackingModal, ShipmentMap
src/lib/                     API client, Google Maps loader,
                             movement maths (tracking.js)
src/admin/                   dashboard: data layer, pages, invoice
api/                         Vercel Node.js API route
server/                      API handler, authentication and Postgres schema
tools/convert.mjs            regenerates the website components from the
                             original static export (needs ../demo6.* locally)
tools/verify.mjs             checks the rendered site still matches the original
```
