# LoanWizard — Node.js + Supabase + Vercel

Smart lending & transparent loan tracking app.  
**Stack:** Express.js · Supabase (PostgreSQL) · Vercel

---

## 1. Supabase Setup

Go to [supabase.com](https://supabase.com), create a new project, then run the following SQL in **SQL Editor**:

```sql
-- Investors table
CREATE TABLE investors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  capital NUMERIC NOT NULL DEFAULT 0,
  invested NUMERIC NOT NULL DEFAULT 0,
  active_loans INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Borrowers table
CREATE TABLE borrowers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT DEFAULT '',
  borrowed NUMERIC NOT NULL DEFAULT 0,
  active_loans INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Loans table
CREATE TABLE loans (
  id TEXT PRIMARY KEY,
  investor_id TEXT NOT NULL REFERENCES investors(id),
  borrower_id TEXT NOT NULL REFERENCES borrowers(id),
  investor_name TEXT NOT NULL,
  borrower_name TEXT NOT NULL,
  amount NUMERIC NOT NULL,
  borrower_rate NUMERIC NOT NULL,
  investor_rate NUMERIC NOT NULL,
  frequency TEXT NOT NULL,
  duration NUMERIC NOT NULL,
  duration_unit TEXT NOT NULL DEFAULT 'months',
  duration_in_months NUMERIC NOT NULL,
  start_date DATE NOT NULL,
  total_interest NUMERIC NOT NULL DEFAULT 0,
  investor_share NUMERIC NOT NULL DEFAULT 0,
  commission_amount NUMERIC NOT NULL DEFAULT 0,
  total_payable NUMERIC NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  completed_date DATE,
  due_date DATE,
  delays JSONB DEFAULT '[]',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- App settings (dismissedAlerts, totalCommissionEarned)
CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT 'null'
);

-- Disable RLS (app uses service key — all access is server-side)
ALTER TABLE investors DISABLE ROW LEVEL SECURITY;
ALTER TABLE borrowers DISABLE ROW LEVEL SECURITY;
ALTER TABLE loans DISABLE ROW LEVEL SECURITY;
ALTER TABLE app_settings DISABLE ROW LEVEL SECURITY;
```

---

## 2. Local Development

```bash
# Clone / download the project
cd loanwizard

# Install dependencies
npm install

# Copy env file and fill in your credentials
cp .env.example .env
# Edit .env with your SUPABASE_URL and SUPABASE_SERVICE_KEY

# Start the server
npm start
# → Open http://localhost:3000
```

---

## 3. Deploy to Vercel

### Option A — Vercel CLI

```bash
npm install -g vercel
vercel

# Set environment variables when prompted, or add them in the dashboard:
# SUPABASE_URL  →  https://your-project.supabase.co
# SUPABASE_SERVICE_KEY  →  your-service-role-key
```

### Option B — Vercel Dashboard

1. Push this project to a GitHub/GitLab/Bitbucket repo
2. Go to [vercel.com](https://vercel.com) → **New Project** → import the repo
3. Under **Environment Variables**, add:
   - `SUPABASE_URL` = your Supabase project URL
   - `SUPABASE_SERVICE_KEY` = your service role key (found in Supabase → Settings → API)
4. Click **Deploy**

> ⚠️ **Never use the `anon` key in server code** — always use the `service_role` key since it bypasses RLS.

---

## 4. Project Structure

```
loanwizard/
├── server.js          ← Express API + static file serving
├── vercel.json        ← Vercel deployment config
├── package.json
├── .env.example       ← Copy to .env for local dev
└── public/
    ├── index.html     ← Frontend (expense button removed)
    ├── style.css
    └── script.js      ← All API calls (no localStorage)
```

---

## 5. API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/data` | Load all investors, borrowers, loans, settings |
| POST | `/api/investors` | Add investor |
| PUT | `/api/investors/:id` | Update investor capital |
| DELETE | `/api/investors/:id` | Delete investor |
| POST | `/api/borrowers` | Add borrower |
| DELETE | `/api/borrowers/:id` | Delete borrower |
| POST | `/api/loans` | Create loan |
| PUT | `/api/loans/:id/complete` | Mark loan as completed |
| PUT | `/api/loans/:id/delay` | Add delay/penalty to loan |
| DELETE | `/api/loans/:id` | Delete loan |
| POST | `/api/settings` | Update app settings |

---

## 6. Push Subscriptions Table (add this to Supabase SQL Editor)

```sql
-- Push subscriptions for Web Push notifications
CREATE TABLE push_subscriptions (
  id SERIAL PRIMARY KEY,
  endpoint TEXT UNIQUE NOT NULL,
  subscription JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE push_subscriptions DISABLE ROW LEVEL SECURITY;
```

---

## 7. How Notifications Work

| Event | When | Delivery |
|-------|------|----------|
| **New Loan Created** | Instantly when you create a loan | Online push |
| **5 Days Before Due** | Every morning at 8 AM via Vercel cron | Online **+** Offline |
| **Due Today** | Every morning at 8 AM via Vercel cron | Online **+** Offline |

- **Offline support**: The Service Worker (`/sw.js`) caches the app shell. Push notifications are delivered by the browser even when the app tab is closed.
- Click **🔔 Notify** in the header to enable. The browser will ask for permission once.
- Vercel cron requires a **Pro plan** or higher. On the free plan, call `/api/cron/check-dues` manually or set up an external cron (e.g. cron-job.org hitting your Vercel URL daily).

---

## 8. Google Sign-In Setup (One-Time Configuration)

### Step 1 — Get your Supabase Anon Key
1. Go to [supabase.com](https://supabase.com) → your project
2. **Settings → API**
3. Copy the **anon / public** key
4. Open `public/auth.js` and replace `YOUR_SUPABASE_ANON_KEY` with it

### Step 2 — Enable Google OAuth in Supabase
1. In Supabase → **Authentication → Providers → Google** → Enable it
2. You'll need a **Google OAuth Client ID & Secret**

### Step 3 — Create Google OAuth credentials
1. Go to [Google Cloud Console](https://console.cloud.google.com)
2. Create a new project (or use existing)
3. **APIs & Services → Credentials → Create Credentials → OAuth 2.0 Client ID**
4. Application type: **Web application**
5. Add Authorized redirect URI:
   ```
   https://bdvdwvpqptlsapixrioe.supabase.co/auth/v1/callback
   ```
6. Copy **Client ID** and **Client Secret** into Supabase → Google provider settings
7. Save

### Step 4 — Add your site URL to Supabase
1. Supabase → **Authentication → URL Configuration**
2. Set **Site URL** to your Vercel URL: `https://your-app.vercel.app`
3. Add to **Redirect URLs**: `https://your-app.vercel.app/`

That's it! The Google sign-in button on `/login.html` will work.

---

## 9. Auth Flow Summary

```
User visits /  →  auth.js checks session
         ↓ no session           ↓ has session
  redirect to /login.html    show app normally
         ↓
  clicks "Continue with Google"
         ↓
  Google OAuth → Supabase callback
         ↓
  redirect back to /  with session
         ↓
  Bearer token attached to every API call
         ↓
  server.js verifies token with supabase.auth.getUser()
```
