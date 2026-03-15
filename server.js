// ============================================
// LOANWIZARD – Node.js + Supabase Backend
// with Web Push Notifications
// ============================================

const express = require('express');
const cors    = require('cors');
const path    = require('path');
const webpush = require('web-push');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Supabase ──────────────────────────────────────────────
const supabase = createClient(
  'https://qancsthpzzlnpnxfrhqs.supabase.co',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFhbmNzdGhwenpsbnBueGZyaHFzIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3MzU2NTAzMCwiZXhwIjoyMDg5MTQxMDMwfQ.GhNeOK0nM_UgGnOmcF2udEw1Eu6LEcdxM76zEKYr7gI'
);

// ── VAPID (Web Push) ──────────────────────────────────────
const VAPID_PUBLIC  = 'BHXEgmiW5FOvdzzpKSyZmn-KOrduGdhQSRX8IAgnG1_6E4Rz0zg6pF4Hof9aU8PTqTGoFGxMQXYHeBuWX22g0jE';
const VAPID_PRIVATE = 'A1JTAddNVIvF_KL7kg12DuJ0OgbE_O3gysb_RmPCjdA';

webpush.setVapidDetails('mailto:admin@loanwizard.app', VAPID_PUBLIC, VAPID_PRIVATE);

// ── Auth middleware ───────────────────────────────────────
// Verifies Supabase JWT on every protected API call.
// Public routes (VAPID key, subscribe, cron) are excluded.

const PUBLIC_ROUTES = [
  '/api/vapid-public-key',
  '/api/subscribe',
  '/api/unsubscribe',
  '/api/cron/check-dues'
];

async function requireAuth(req, res, next) {
  // Skip public routes
  if (PUBLIC_ROUTES.some(r => req.path.startsWith(r))) return next();

  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No auth token provided' });
  }

  const token = authHeader.replace('Bearer ', '');

  try {
    const { data: { user }, error } = await supabase.auth.getUser(token);
    if (error || !user) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }
    req.user = user; // attach user to request
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Auth verification failed' });
  }
}

// Apply auth middleware to all /api/ routes
app.use('/api', requireAuth);

// ── Row mappers ───────────────────────────────────────────
function toInvestor(row) {
  return { id: row.id, name: row.name, phone: row.phone, capital: Number(row.capital), invested: Number(row.invested || 0), activeLoans: Number(row.active_loans || 0) };
}
function toBorrower(row) {
  return { id: row.id, name: row.name, phone: row.phone, address: row.address || '', borrowed: Number(row.borrowed || 0), activeLoans: Number(row.active_loans || 0) };
}
function toLoan(row) {
  return {
    id: row.id, investorId: row.investor_id, borrowerId: row.borrower_id,
    investorName: row.investor_name, borrowerName: row.borrower_name,
    amount: Number(row.amount), borrowerRate: Number(row.borrower_rate), investorRate: Number(row.investor_rate),
    frequency: row.frequency, duration: Number(row.duration), durationUnit: row.duration_unit,
    durationInMonths: Number(row.duration_in_months), startDate: row.start_date,
    totalInterest: Number(row.total_interest), investorShare: Number(row.investor_share),
    commissionAmount: Number(row.commission_amount), totalPayable: Number(row.total_payable),
    status: row.status, completedDate: row.completed_date || null, dueDate: row.due_date || null, delays: row.delays || []
  };
}

function handle(fn) {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (err) { console.error(err); res.status(500).json({ error: err.message || 'Internal server error' }); }
  };
}

// ── Send push to all subscribers ──────────────────────────
async function sendPushToAll(payload) {
  const { data: subs } = await supabase.from('push_subscriptions').select('*');
  if (!subs || subs.length === 0) return;
  await Promise.allSettled(subs.map(async (row) => {
    try {
      await webpush.sendNotification(row.subscription, JSON.stringify(payload));
    } catch (err) {
      if (err.statusCode === 410 || err.statusCode === 404) {
        await supabase.from('push_subscriptions').delete().eq('id', row.id);
      }
    }
  }));
}

// ── Due-date calculation ──────────────────────────────────
function calcDueDate(loan) {
  const start = new Date(loan.start_date || loan.startDate);
  const unit  = loan.duration_unit || loan.durationUnit;
  const dur   = Number(loan.duration);
  const durMonths = Number(loan.duration_in_months || loan.durationInMonths);
  if (unit === 'days')   { start.setDate(start.getDate() + dur); }
  else if (unit === '15days') { start.setDate(start.getDate() + dur * 15); }
  else if (unit === 'weeks')  { start.setDate(start.getDate() + dur * 7); }
  else if (unit === 'years')  { start.setFullYear(start.getFullYear() + dur); }
  else { start.setMonth(start.getMonth() + (durMonths || dur)); }
  return start;
}

function fmt(amount) {
  return '₹' + parseFloat(amount).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

// ============================================
// PUSH ROUTES
// ============================================

app.get('/api/vapid-public-key', (req, res) => res.json({ publicKey: VAPID_PUBLIC }));

app.post('/api/subscribe', handle(async (req, res) => {
  const { subscription } = req.body;
  if (!subscription || !subscription.endpoint) return res.status(400).json({ error: 'Invalid subscription' });
  const { error } = await supabase.from('push_subscriptions')
    .upsert({ endpoint: subscription.endpoint, subscription }, { onConflict: 'endpoint' });
  if (error) throw error;
  res.json({ success: true });
}));

app.post('/api/unsubscribe', handle(async (req, res) => {
  const { endpoint } = req.body;
  if (endpoint) await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
  res.json({ success: true });
}));

// ── Daily cron: 5-day reminders + due-today alerts ────────
app.get('/api/cron/check-dues', handle(async (req, res) => {
  const { data: loans, error } = await supabase.from('loans').select('*').eq('status', 'active');
  if (error) throw error;
  if (!loans || loans.length === 0) return res.json({ sent: 0 });

  const today = new Date(); today.setHours(0, 0, 0, 0);
  let sent = 0;

  for (const loan of loans) {
    const due = calcDueDate(loan); due.setHours(0, 0, 0, 0);
    const days = Math.round((due - today) / 86400000);
    const dueDateStr = due.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

    if (days === 5) {
      await sendPushToAll({
        type: 'DUE_REMINDER',
        title: '⏰ LoanWizard – Due in 5 Days',
        body:  `${loan.borrower_name} must repay ${fmt(loan.total_payable)} by ${dueDateStr}`,
        icon:  '/icons/icon-192.png',
        badge: '/icons/badge-72.png',
        data:  { url: '/', loanId: loan.id }
      });
      sent++;
    }

    if (days === 0) {
      await sendPushToAll({
        type:  'DUE_TODAY',
        title: '🚨 LoanWizard – Due TODAY',
        body:  `${loan.borrower_name}'s repayment of ${fmt(loan.total_payable)} is due today!`,
        icon:  '/icons/icon-192.png',
        badge: '/icons/badge-72.png',
        data:  { url: '/', loanId: loan.id }
      });
      sent++;
    }
  }

  console.log(`[cron] Checked ${loans.length} loans, sent ${sent} notifications`);
  res.json({ checked: loans.length, sent });
}));

// ============================================
// DATA
// ============================================

app.get('/api/data', handle(async (req, res) => {
  const [
    { data: investors, error: e1 },
    { data: borrowers, error: e2 },
    { data: loans,     error: e3 },
    { data: settings,  error: e4 }
  ] = await Promise.all([
    supabase.from('investors').select('*').order('created_at', { ascending: true }),
    supabase.from('borrowers').select('*').order('created_at', { ascending: true }),
    supabase.from('loans').select('*').order('created_at', { ascending: true }),
    supabase.from('app_settings').select('*')
  ]);
  if (e1 || e2 || e3 || e4) throw e1 || e2 || e3 || e4;
  const settingsMap = {};
  (settings || []).forEach(s => { settingsMap[s.key] = s.value; });
  res.json({
    investors: (investors || []).map(toInvestor),
    borrowers: (borrowers || []).map(toBorrower),
    loans:     (loans     || []).map(toLoan),
    totalCommissionEarned: Number(settingsMap.totalCommissionEarned) || 0,
    dismissedAlerts: settingsMap.dismissedAlerts || {}
  });
}));

// ============================================
// INVESTORS
// ============================================

app.post('/api/investors', handle(async (req, res) => {
  const { id, name, phone, capital } = req.body;
  const { data, error } = await supabase.from('investors')
    .insert({ id, name, phone, capital: Number(capital), invested: 0, active_loans: 0 })
    .select().single();
  if (error) throw error;
  res.json(toInvestor(data));
}));

app.put('/api/investors/:id', handle(async (req, res) => {
  const { data, error } = await supabase.from('investors')
    .update({ capital: Number(req.body.capital) })
    .eq('id', req.params.id).select().single();
  if (error) throw error;
  res.json(toInvestor(data));
}));

app.delete('/api/investors/:id', handle(async (req, res) => {
  const { error } = await supabase.from('investors').delete().eq('id', req.params.id);
  if (error) throw error;
  res.json({ success: true });
}));

// ============================================
// BORROWERS
// ============================================

app.post('/api/borrowers', handle(async (req, res) => {
  const { id, name, phone, address } = req.body;
  const { data, error } = await supabase.from('borrowers')
    .insert({ id, name, phone, address: address || '', borrowed: 0, active_loans: 0 })
    .select().single();
  if (error) throw error;
  res.json(toBorrower(data));
}));

app.delete('/api/borrowers/:id', handle(async (req, res) => {
  const { error } = await supabase.from('borrowers').delete().eq('id', req.params.id);
  if (error) throw error;
  res.json({ success: true });
}));

// ============================================
// LOANS
// ============================================

app.post('/api/loans', handle(async (req, res) => {
  const loan = req.body;
  const { error: loanErr } = await supabase.from('loans').insert({
    id: loan.id, investor_id: loan.investorId, borrower_id: loan.borrowerId,
    investor_name: loan.investorName, borrower_name: loan.borrowerName,
    amount: loan.amount, borrower_rate: loan.borrowerRate, investor_rate: loan.investorRate,
    frequency: loan.frequency, duration: loan.duration, duration_unit: loan.durationUnit,
    duration_in_months: loan.durationInMonths, start_date: loan.startDate,
    total_interest: loan.totalInterest, investor_share: loan.investorShare,
    commission_amount: loan.commissionAmount, total_payable: loan.totalPayable,
    status: 'active', delays: []
  });
  if (loanErr) throw loanErr;

  const { data: inv } = await supabase.from('investors').select('invested, active_loans').eq('id', loan.investorId).single();
  await supabase.from('investors').update({ invested: Number(inv.invested) + Number(loan.amount), active_loans: Number(inv.active_loans) + 1 }).eq('id', loan.investorId);

  const { data: bor } = await supabase.from('borrowers').select('borrowed, active_loans').eq('id', loan.borrowerId).single();
  await supabase.from('borrowers').update({ borrowed: Number(bor.borrowed) + Number(loan.amount), active_loans: Number(bor.active_loans) + 1 }).eq('id', loan.borrowerId);

  // Push: new loan created
  const due = calcDueDate(loan);
  const dueDateStr = due.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  await sendPushToAll({
    type: 'LOAN_CREATED',
    title: '✅ LoanWizard – New Loan Created',
    body:  `${loan.borrowerName} borrowed ${fmt(loan.amount)} from ${loan.investorName}. Due: ${dueDateStr}`,
    icon:  '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
    data:  { url: '/', loanId: loan.id }
  });

  res.json({ success: true });
}));

app.put('/api/loans/:id/complete', handle(async (req, res) => {
  const { data: loan, error: fetchErr } = await supabase.from('loans').select('*').eq('id', req.params.id).single();
  if (fetchErr) throw fetchErr;
  await supabase.from('loans').update({ status: 'completed', completed_date: new Date().toISOString().split('T')[0] }).eq('id', req.params.id);
  const { data: inv } = await supabase.from('investors').select('invested, active_loans').eq('id', loan.investor_id).single();
  await supabase.from('investors').update({ invested: Math.max(0, Number(inv.invested) - Number(loan.amount)), active_loans: Math.max(0, Number(inv.active_loans) - 1) }).eq('id', loan.investor_id);
  const { data: bor } = await supabase.from('borrowers').select('borrowed, active_loans').eq('id', loan.borrower_id).single();
  await supabase.from('borrowers').update({ borrowed: Math.max(0, Number(bor.borrowed) - Number(loan.amount)), active_loans: Math.max(0, Number(bor.active_loans) - 1) }).eq('id', loan.borrower_id);
  const { data: setting } = await supabase.from('app_settings').select('value').eq('key', 'totalCommissionEarned').maybeSingle();
  await supabase.from('app_settings').upsert({ key: 'totalCommissionEarned', value: (setting ? Number(setting.value) : 0) + Number(loan.commission_amount || 0) }, { onConflict: 'key' });
  res.json({ success: true });
}));

app.put('/api/loans/:id/delay', handle(async (req, res) => {
  const { data: loan, error: fetchErr } = await supabase.from('loans').select('*').eq('id', req.params.id).single();
  if (fetchErr) throw fetchErr;
  const { durationInMonths, dueDate, penaltyAmount, delayEntry } = req.body;
  const updates = { duration_in_months: durationInMonths, due_date: dueDate, delays: [...(loan.delays || []), delayEntry] };
  if (Number(penaltyAmount) > 0) {
    const pen = Number(penaltyAmount); const penComm = pen * 0.2;
    updates.total_payable = Number(loan.total_payable) + pen;
    updates.total_interest = Number(loan.total_interest) + pen;
    updates.commission_amount = Number(loan.commission_amount) + penComm;
    updates.investor_share = Number(loan.investor_share) + (pen - penComm);
  }
  const { error } = await supabase.from('loans').update(updates).eq('id', req.params.id);
  if (error) throw error;
  res.json({ success: true });
}));

app.delete('/api/loans/:id', handle(async (req, res) => {
  const { data: loan, error: fetchErr } = await supabase.from('loans').select('*').eq('id', req.params.id).single();
  if (fetchErr) throw fetchErr;
  if (loan.status === 'active') {
    const { data: inv } = await supabase.from('investors').select('invested, active_loans').eq('id', loan.investor_id).single();
    await supabase.from('investors').update({ invested: Math.max(0, Number(inv.invested) - Number(loan.amount)), active_loans: Math.max(0, Number(inv.active_loans) - 1) }).eq('id', loan.investor_id);
    const { data: bor } = await supabase.from('borrowers').select('borrowed, active_loans').eq('id', loan.borrower_id).single();
    await supabase.from('borrowers').update({ borrowed: Math.max(0, Number(bor.borrowed) - Number(loan.amount)), active_loans: Math.max(0, Number(bor.active_loans) - 1) }).eq('id', loan.borrower_id);
  }
  const { error } = await supabase.from('loans').delete().eq('id', req.params.id);
  if (error) throw error;
  res.json({ success: true });
}));

// ============================================
// SETTINGS
// ============================================

app.post('/api/settings', handle(async (req, res) => {
  const { key, value } = req.body;
  const { error } = await supabase.from('app_settings').upsert({ key, value }, { onConflict: 'key' });
  if (error) throw error;
  res.json({ success: true });
}));

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 LoanWizard running on port ${PORT}`));
module.exports = app;
