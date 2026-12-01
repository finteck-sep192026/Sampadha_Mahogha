// Public browser configuration. The publishable key is safe to ship: access is enforced by
// Row Level Security and server-side functions in Postgres, not by hiding this key.
// NEVER put the secret / service_role key in this folder.
window.SAMPADHA_CONFIG = {
  supabaseUrl: 'https://nxtyswlxnmekpvlfuucg.supabase.co',
  supabaseKey: 'sb_publishable_mJg6cVoioce1RDgBrncqEQ_s5Xn6V6A',
  // The eSign service only returns signers to HTTPS addresses; local copies use the live site.
  liveSiteUrl: 'https://racrm.fintecindia.com',
  // The firm's regulatory details, shown in the portal footer, the Help page and report PDFs.
  // The same wording is in supabase/functions/_shared/disclosure.ts for emails: change both.
  // Leave grievanceOfficer and phone empty until the compliance officer supplies them; empty
  // values are not shown.
  firm: {
    name: 'Sampadha',
    registration: 'SEBI-registered Research Analyst (Corporate), registration number INH000031107',
    riskWarning:
      'Investment in securities market are subject to market risks. Read all the related documents carefully before investing.',
    sebiNote:
      'Registration granted by SEBI and certification from NISM in no way guarantee performance of the intermediary or provide any assurance of returns to investors.',
    contactEmail: 'reach@sampadha.com',
    grievanceOfficer: '',
    phone: '',
    scoresUrl: 'https://scores.sebi.gov.in',
    odrUrl: 'https://smartodr.in',
    // The firm is not registered under GST, so these stay empty: renewals record the amount with
    // no GST, and the invoice printed from Payment details has no tax lines. If the firm registers,
    // fill in all of them together: the Renew form then asks for a GST rate and the invoice prints
    // as a "Tax invoice" with CGST and SGST.
    legalName: '', // the name on the GST registration, if it differs from name
    address: '', // registered address, one line
    state: '', // for example 'Telangana'
    stateCode: '', // two-digit GST state code, for example '36'
    gstin: '',
    sac: '', // service accounting code for the subscription
    serviceDescription: 'Research analyst subscription',
  },
};

// The staging copy (see RELEASE.md). The same files serve both sites: a page opened on the staging
// host uses the staging Supabase project, so nothing tried there can touch a real client. Fill in
// supabaseUrl and supabaseKey when the staging project exists; until then the staging host shows
// an error instead of quietly using production.
const SAMPADHA_STAGING = {
  host: 'staging-racrm.fintecindia.com',
  supabaseUrl: '',
  supabaseKey: '',
};
if (location.hostname === SAMPADHA_STAGING.host) {
  Object.assign(window.SAMPADHA_CONFIG, {
    staging: true,
    // An unset project must fail, never fall back to production.
    supabaseUrl: SAMPADHA_STAGING.supabaseUrl || 'https://staging-not-set-up.invalid',
    supabaseKey: SAMPADHA_STAGING.supabaseKey || 'not-set',
    liveSiteUrl: 'https://' + SAMPADHA_STAGING.host,
  });
  addEventListener('DOMContentLoaded', () => {
    const bar = document.createElement('div');
    bar.className = 'staging-bar';
    bar.setAttribute('role', 'status');
    bar.textContent = SAMPADHA_STAGING.supabaseUrl
      ? 'Staging copy: made-up clients and a test mailbox. Nothing here reaches a real client, a broker or NSE.'
      : 'Staging copy is not set up yet: its Supabase project is missing from config.js.';
    document.body.prepend(bar);
  });
}
