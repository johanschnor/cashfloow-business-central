// Reads the data the analysis needs from Dynamics 365 Business Central (online), in the same shape as
// cashfloow/lib/economic.js. Auth: an app registration in the company's own Microsoft Entra tenant (client
// credentials), given the read-only permission set "D365 READ" in Business Central. Only GET requests are sent.
//
// Two of Microsoft's own APIs are used:
// - api/v2.0: company, customers, vendors, accounts, G/L entries, items. Its invoices have no payment dates.
// - api/microsoft/analytics: customer and vendor ledger entries with their detailed entries, which say when each
//   invoice was paid and by which payment. Microsoft made it for its Power BI reports; it is in every online environment.
//
// Amounts are in the company's local currency (LCY). Phone, email and addresses are never requested.
import { tr, kr, setCurrency } from "cashfloow/lib/i18n.js";
import { settle, round2, countryName } from "./settle.js";

const HOST = () => (process.env.BC_API_URL || "https://api.businesscentral.dynamics.com").replace(/\/$/, "");
const LOGIN = () => (process.env.BC_LOGIN_URL || "https://login.microsoftonline.com").replace(/\/$/, "");
const DAY = 86400000, HISTORY_MONTHS = 36, SALE_MONTHS = 24;
const VAT_COUNTRIES = ["GB", "UK", "AU", "NZ", "IE"]; // where the forecast works VAT out from the documents (cashfloow/lib/vat.js)
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const day = (s) => (s && !String(s).startsWith("0001") ? String(s).slice(0, 10) : null); // 0001-01-01 is an empty date
const monthsAgo = (today, n) => iso(Date.parse(today) - n * 30.44 * DAY);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (s) => String(s ?? "").replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16))).trim(); // "Credit_x0020_Memo"
const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const num = (x) => Number(x || 0);

export class BusinessCentralError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export class BusinessCentralClient {
  constructor({ tenantId, clientId, clientSecret, environment = "Production", company }) {
    Object.assign(this, { tenantId, clientId, clientSecret, environment, company, token: null });
  }

  async login() {
    const res = await fetch(`${LOGIN()}/${encodeURIComponent(this.tenantId)}/oauth2/v2.0/token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: this.clientId, client_secret: this.clientSecret, scope: "https://api.businesscentral.dynamics.com/.default" }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = /AADSTS\d+/.exec(body.error_description || "")?.[0] || body.error || res.status;
      const why = { AADSTS7000222: tr("Client secret er udløbet. Lav en ny i Microsoft Entra.", "The client secret has expired. Create a new one in Microsoft Entra."),
        AADSTS7000215: tr("Client secret er forkert. Brug hemmelighedens værdi, ikke dens id.", "The client secret is wrong. Use the secret's value, not its id."),
        AADSTS700016: tr("Client id findes ikke i den tenant.", "The client id does not exist in that tenant."),
        AADSTS90002: tr("Tenant-id findes ikke.", "The tenant id does not exist.") }[code] || tr("Tjek tenant id, client id og client secret.", "Check the tenant id, client id and client secret.");
      throw new BusinessCentralError(tr(`Microsoft afviste login (${code}). ${why}`, `Microsoft rejected the login (${code}). ${why}`), res.status);
    }
    this.token = { value: body.access_token, until: Date.now() + Math.max(60, (body.expires_in || 3600) - 120) * 1000 };
  }

  async bearer() {
    if (!this.token || Date.now() > this.token.until) await (this.loggingIn ||= this.login().finally(() => { this.loggingIn = null; }));
    return this.token.value;
  }

  async getUrl(url, { allow404 = false } = {}) {
    const to = new URL(url); // a paging link comes from the answer: never send the token to anyone but Business Central
    if (to.origin !== new URL(HOST()).origin && !(to.protocol === "https:" && to.hostname.endsWith(".businesscentral.dynamics.com"))) throw new BusinessCentralError(tr("Uventet adresse i svaret fra Business Central.", "Unexpected address in the answer from Business Central."));
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${await this.bearer()}`, Accept: "application/json", "Data-Access-Intent": "ReadOnly" } });
      if (res.ok) return res.json();
      // Only the error code is passed on: the message can hold data from the books.
      const code = (await res.json().catch(() => ({})))?.error?.code || "";
      if (res.status === 404 && allow404) return null;
      if (res.status === 401 && attempt === 0) { this.token = null; continue; }
      if ([429, 503, 504].includes(res.status) && attempt < 5) {
        await sleep(Math.min(Number(res.headers.get("retry-after")) || 2 ** attempt * 2, 60) * 1000);
        continue;
      }
      const what = new URL(url).pathname.split("/").pop();
      if (res.status === 401 || res.status === 403) throw new BusinessCentralError(tr(
        `Business Central gav ikke adgang til ${what} (${res.status}${code ? ", " + code : ""}). Åbn siden "Microsoft Entra-applikationer" i Business Central, tjek at appens client id er oprettet og aktiveret, og giv den rettighedssættet D365 READ.`,
        `Business Central denied access to ${what} (${res.status}${code ? ", " + code : ""}). Open the page "Microsoft Entra applications" in Business Central, check that the app's client id is there and enabled, and give it the permission set D365 READ.`), res.status);
      if (res.status === 404) throw new BusinessCentralError(tr(
        `Business Central fandt ikke ${what} (404). Tjek miljøets navn (${this.environment}).`, `Business Central did not find ${what} (404). Check the environment name (${this.environment}).`), 404);
      throw new BusinessCentralError(tr(`Business Central svarede ${res.status} på ${what}${code ? ` (${code})` : ""}.`, `Business Central answered ${res.status} on ${what}${code ? ` (${code})` : ""}.`), res.status);
    }
  }

  url(api, path, query) {
    const q = Object.entries(query || {}).filter(([, v]) => v).map(([k, v]) => `$${k}=${encodeURIComponent(v)}`).join("&");
    return `${HOST()}/v2.0/${encodeURIComponent(this.tenantId)}/${encodeURIComponent(this.environment)}/api/${api}/${path}${q ? "?" + q : ""}`;
  }

  /** Every record of a company's entity set, following the paging links. Null when the API is not there (allow404). */
  async all(path, query, { api = "v2.0", allow404 = false } = {}) {
    const out = [];
    let next = this.url(api, `companies(${this.companyId})/${path}`, query);
    while (next) {
      const data = await this.getUrl(next, { allow404 });
      if (!data) return null;
      out.push(...(data.value || []));
      next = data["@odata.nextLink"];
    }
    return out;
  }

  async findCompany() {
    const { value: companies = [] } = await this.getUrl(this.url("v2.0", "companies", { select: "id,name,displayName" }));
    const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
    const hit = this.company ? companies.find((c) => same(c.name, this.company) || same(c.displayName, this.company) || same(c.id, this.company)) : companies.length === 1 ? companies[0] : null;
    if (!hit) {
      const names = companies.map((c) => c.name).join(", ") || tr("ingen", "none");
      throw new BusinessCentralError(tr(`Angiv, hvilken virksomhed i Business Central der skal læses (BC_COMPANY). Der er: ${names}.`,
        `Set which Business Central company to read (BC_COMPANY). There are: ${names}.`));
    }
    this.companyId = hit.id;
    return hit;
  }
}

// ---------------- Ledger entries ----------------
// One row per detailed entry, with the ledger entry's own fields repeated. The same shape for customers and vendors.
const SIDES = {
  customer: { path: "customerLedgerEntries", e: "cle", d: "dcle", party: "dcleCustomerNo", applied: "dcleAppliedCustLedgerEntryNo", sign: 1 },
  vendor: { path: "vendorLedgerEntries", e: "vle", d: "dvle", party: "dvleVendorNo", applied: "dvleAppliedVendLedgerEntryNo", sign: -1 },
};

async function loadLedger(client, side, from) {
  const { path, e, d, party, applied, sign } = SIDES[side];
  const select = [`${e}EntryNo`, `${e}DueDate`, `${e}Open`, `${e}PostingDate`, `${e}DocumentDate`,
    `${d}EntryNo`, `${d}PostingDate`, `${d}EntryType`, `${d}DocumentType`, `${d}DocumentNo`, `${d}AmountLCY`, party, `${d}ApplicationNo`, applied].join(",");
  let rows = null;
  // Business Central cannot filter with "or" across two fields, so recent and still open entries are two requests.
  for (const version of ["v1.0", "v0.5"]) {
    const api = `microsoft/analytics/${version}`;
    rows = await client.all(path, { select, filter: `${e}PostingDate ge ${from}` }, { api, allow404: true });
    if (rows) { rows.push(...(await client.all(path, { select, filter: `${e}Open eq true and ${e}PostingDate lt ${from}` }, { api }))); break; }
  }
  if (!rows) throw new BusinessCentralError(tr(
    "Business Central mangler Microsofts analytics-API, som betalingsdatoerne kommer fra. Det følger med Business Central online; tjek under Udvidelsesstyring, at Microsofts Power BI-udvidelse er installeret.",
    "Business Central lacks Microsoft's analytics API, which the payment dates come from. It comes with Business Central online; check under Extension Management that Microsoft's Power BI extension is installed."));

  const byNo = new Map(), seen = new Set();
  for (const r of rows) {
    if (seen.has(r[`${d}EntryNo`])) continue;
    seen.add(r[`${d}EntryNo`]);
    const no = r[`${e}EntryNo`];
    if (!byNo.has(no)) byNo.set(no, { no, due: day(r[`${e}DueDate`]), open: !!r[`${e}Open`], posted: day(r[`${e}PostingDate`]), date: day(r[`${e}DocumentDate`]) || day(r[`${e}PostingDate`]), details: [] });
    const x = byNo.get(no);
    const detail = { type: text(r[`${d}EntryType`]), date: day(r[`${d}PostingDate`]), amount: num(r[`${d}AmountLCY`]) * sign, application: num(r[`${d}ApplicationNo`]), applied: num(r[applied]) };
    x.details.push(detail);
    if (/^initial entry$/i.test(detail.type)) Object.assign(x, { type: text(r[`${d}DocumentType`]), doc: r[`${d}DocumentNo`], party: r[party], amount: detail.amount });
  }
  // From here on: a customer's invoice and a vendor's invoice are both positive, their payments negative.
  const byApplication = new Map();
  for (const x of byNo.values()) for (const a of x.details) if (/^application$/i.test(a.type) && a.application) {
    if (!byApplication.has(a.application)) byApplication.set(a.application, new Set());
    byApplication.get(a.application).add(x);
  }
  for (const x of byNo.values()) {
    x.remaining = x.open ? round2(x.details.reduce((s, a) => s + a.amount, 0)) : 0;
    x.isInvoice = x.amount > 0 && !/payment|refund|credit/i.test(x.type || "");
    if (!x.isInvoice) continue;
    // What was applied to the invoice, per payment or credit memo. An application that was undone nets to zero.
    const from = new Map();
    for (const a of x.details.filter((a) => /^application$/i.test(a.type))) {
      // "Applied entry" is the entry the user started from, which can be the invoice itself; then the other side
      // is the entry that shares the application number.
      const other = (a.applied !== x.no && byNo.get(a.applied)) || [...(byApplication.get(a.application) || [])].find((o) => o !== x && o.amount < 0);
      const key = other?.no ?? `?${a.date}`;
      const hit = from.get(key) || { amount: 0, cash: !/credit/i.test(other?.type || ""), date: other?.posted || a.date };
      hit.amount -= a.amount;
      from.set(key, hit);
    }
    // A prepayment is older than its invoice; the invoice then counts as paid on its own date.
    x.payments = settle(x.amount, x.remaining, [...from.values()].map((p) => ({ ...p, amount: round2(p.amount), date: p.date < x.date ? x.date : p.date })));
    x.cancelled = x.remaining <= 0.01 && !x.payments.length;
  }
  return [...byNo.values()].filter((x) => x.type != null && x.party);
}

const listed = (s) => String(s || "").split(/[,;\s]+/).filter(Boolean);

/** Which accounts are bank and VAT: the numbers the user gave, otherwise from the account's category and name. */
export function pickAccounts(accounts, { bankAccounts, vatAccounts } = {}) {
  const posting = accounts.filter((a) => text(a.accountType || "Posting") === "Posting");
  const given = (xs) => posting.filter((a) => xs.includes(String(a.number)));
  const inCategory = (a, re) => { const c = text(a.category); return !c || re.test(c); };
  const bank = listed(bankAccounts).length ? given(listed(bankAccounts))
    : posting.filter((a) => inCategory(a, /^(assets|liabilities)$/i) && (/^(cash|likvid|bank)/i.test(text(a.subCategory)) || /\b(bank|giro|kasse|kassekredit|likvide?|cash|checking|savings?|revolving)|bankkonto/i.test(a.displayName || ""))
      && !/debitor|receivable|gebyr|fee|rente|interest|discount|rabat/i.test(a.displayName || ""));
  const vat = listed(vatAccounts).length ? given(listed(vatAccounts))
    : posting.filter((a) => inCategory(a, /^(assets|liabilities)$/i) && /moms|\bvat\b|\bgst\b/i.test(a.displayName || ""));
  return { bank, vat: vat.filter((a) => !bank.includes(a)) };
}

export async function loadFromBusinessCentral(client, { progress = {}, today = iso(Date.now()), bankAccounts, vatAccounts, vatPeriodEndMonth } = {}) {
  const company = await client.findCompany();
  const from = monthsAgo(today, HISTORY_MONTHS), costsFrom = iso(Date.parse(today) - 95 * DAY);
  const [info, setup, customers, vendors, accounts, receivables, payables, openInvoices] = await Promise.all([
    client.all("companyInformation", { select: "country,currencyCode" }).then((x) => x[0] || {}),
    client.all("generalLedgerSetup", { select: "localCurrencyCode" }, { allow404: true }).then((x) => x?.[0] || {}).catch(() => ({})),
    client.all("customers", { select: "number,displayName,type,country,taxRegistrationNumber" }),
    client.all("vendors", { select: "number,displayName,country,currencyCode,taxRegistrationNumber" }),
    client.all("accounts", { select: "number,displayName,category,subCategory,accountType,netChange" }),
    loadLedger(client, "customer", from),
    loadLedger(client, "vendor", from),
    client.all("salesInvoices", { select: "number,remainingAmount", filter: "status eq 'Open'" }).catch(() => null), // only for the check below
  ]);
  const country = (text(info.country) || "DK").toUpperCase().replace(/^UK$/, "GB");
  const currency = text(setup.localCurrencyCode) || text(info.currencyCode) || "DKK";
  setCurrency(currency);
  const notes = [];

  // VAT per document, only where the forecast needs it. Turned into local currency with the ledger's own amount.
  const taxOf = { customer: new Map(), vendor: new Map() };
  if (VAT_COUNTRIES.includes(country)) {
    const filter = `postingDate ge ${monthsAgo(today, 7)}`, select = "number,totalTaxAmount,totalAmountIncludingTax";
    const [s, p] = await Promise.all([client.all("salesInvoices", { select, filter }), client.all("purchaseInvoices", { select, filter })]);
    for (const [side, docs] of [["customer", s], ["vendor", p]]) for (const x of docs) if (num(x.totalAmountIncludingTax)) taxOf[side].set(x.number, num(x.totalTaxAmount) / num(x.totalAmountIncludingTax));
  }
  const tax = (side, x) => (taxOf[side].has(x.doc) ? { tax: round2(taxOf[side].get(x.doc) * x.amount) } : {});

  // ---------------- Customers ----------------
  const invoices = [], entries = [], used = new Set();
  let unapplied = 0;
  for (const x of receivables.sort((a, b) => a.no - b.no)) {
    if (x.isInvoice) {
      const number = used.has(x.doc) ? `${x.doc} (${x.no})` : x.doc;
      used.add(number);
      invoices.push({ number, date: x.date, dueDate: x.due || x.date, amount: x.amount, remainder: Math.max(0, x.remaining), customer: x.party, ...tax("customer", x) });
      for (const p of x.payments) entries.push({ type: "customerPayment", date: p.date, amount: p.amount, customer: x.party, invoiceNumber: number });
    } else {
      if (/credit/i.test(x.type)) invoices.push({ number: tr(`Kreditnota ${x.doc}`, `Credit memo ${x.doc}`), date: x.date, dueDate: x.date, amount: -Math.abs(x.amount), remainder: 0, customer: x.party });
      if (x.remaining < -0.01) unapplied -= x.remaining;
    }
  }
  if (unapplied > 1) notes.push(tr(`Der ligger ${kr(unapplied)} i kundebetalinger og kreditnotaer, som ikke er udlignet mod en faktura i Business Central. Det reelle udestående er så meget lavere.`,
    `There is ${kr(unapplied)} in customer payments and credit memos not applied to an invoice in Business Central. What is really outstanding is that much lower.`));
  // The analytics API follows a date range that can be set up for the Power BI reports. Say so if it hides open invoices.
  const known = new Set(receivables.map((x) => x.doc));
  const hidden = (openInvoices || []).filter((i) => num(i.remainingAmount) > 0.01 && !known.has(i.number)).length;
  if (hidden) notes.push(tr(`${hidden} åbne fakturaer mangler i analysen. Tjek datointervallet for debitorposter på siden "Power BI-rapportopsætning" i Business Central, og ryd det.`,
    `${hidden} open invoices are missing from the analysis. Check the date range for customer ledger entries on the page "Power BI Reports Setup" in Business Central, and clear it.`));

  // ---------------- Vendors ----------------
  const paidOut = new Map(); // document and date -> what the payment took from the bank
  let prepaid = 0;
  for (const x of payables) {
    if (x.isInvoice) {
      if (x.cancelled) continue; // credited in full: no purchase in the end
      entries.push({ type: "supplierInvoice", date: x.date, dueDate: x.due || x.date, amount: -x.amount, remainder: -Math.max(0, x.remaining), supplier: x.party, bill: x.no, ...tax("vendor", x) });
      for (const p of x.payments) entries.push({ type: "supplierPayment", date: p.date, amount: p.amount, supplier: x.party, bill: x.no });
    } else {
      if (!/credit/i.test(x.type)) { const k = `${x.doc}|${x.posted}`; paidOut.set(k, (paidOut.get(k) || 0) - x.amount); }
      if (x.remaining < -0.01) prepaid -= x.remaining;
    }
  }
  if (prepaid > 1) notes.push(tr(`Der ligger ${kr(prepaid)} i leverandørbetalinger og kreditnotaer, som ikke er udlignet mod en regning.`, `There is ${kr(prepaid)} in vendor payments and credit memos not applied to a bill.`));

  // ---------------- Bank, VAT and other costs ----------------
  const { bank, vat } = pickAccounts(accounts, { bankAccounts, vatAccounts });
  if (!bank.length) notes.push(tr("Ingen bankkonto blev genkendt i kontoplanen. Angiv finanskontonumrene i indstillingen for bankkonti.", "No bank account was recognised in the chart of accounts. Give the G/L account numbers in the bank accounts setting."));
  const postings = async (xs) => (await Promise.all(xs.map((a) => client.all("generalLedgerEntries",
    { select: "postingDate,documentNumber,accountNumber,debitAmount,creditAmount", filter: `accountNumber eq ${quote(a.number)} and postingDate ge ${costsFrom}` })))).flat();
  const [bankRows, vatRows] = await Promise.all([postings(bank), postings(vat)]);
  const net = (rows) => { const m = new Map(); for (const r of rows) { const k = `${r.documentNumber}|${day(r.postingDate)}`; const x = m.get(k) || { amount: 0, account: r.accountNumber, date: day(r.postingDate) };
    x.amount += num(r.debitAmount) - num(r.creditAmount); m.set(k, x); } return m; };
  const vatNet = net(vatRows);
  // Money leaving the bank for anything but vendors and VAT. Per document, so a transfer between own accounts is zero.
  for (const [k, x] of net(bankRows)) {
    const out = round2(-x.amount - Math.max(0, paidOut.get(k) || 0));
    if (out <= 1) continue;
    if ((vatNet.get(k)?.amount || 0) >= out - 1) continue; // a VAT payment; the forecast has VAT on its own line
    entries.push({ type: "financeVoucher", date: x.date, amount: -out, account: x.account });
  }
  const account = (a, role) => ({ number: a.number, name: a.displayName, type: "status", role, balance: round2(num(a.netChange)) });

  const party = (c) => ({ number: c.number, name: c.displayName, country: countryName(text(c.country) || country), cvr: text(c.taxRegistrationNumber) || null,
    // Business Central's own mark for a private person. Without it, the name decides.
    ...(/^person$/i.test(text(c.type)) ? { isPerson: true } : {}) });
  const active = new Set([...receivables, ...payables].map((x) => x.party));
  return {
    company: company.displayName || company.name, source: "Dynamics 365 Business Central", sourceName: "Business Central",
    currency, country, homeCountry: countryName(country), supplierPaymentsLinked: true, ...(vatPeriodEndMonth ? { vatPeriodEndMonth } : {}),
    invoices, entries, notes,
    customers: customers.filter((c) => active.has(c.number)).map(party),
    suppliers: vendors.filter((v) => active.has(v.number)).map((v) => ({ ...party(v), currency: text(v.currencyCode) || currency })),
    accounts: [...bank.map((a) => account(a, "bank")), ...vat.map((a) => account(a, "vat"))],
  };
}

/** Items, stock and sales per item. Only read when an inventory tool is used. */
export async function loadInventoryFromBusinessCentral(client, { today = iso(Date.now()) } = {}) {
  const notes = [];
  const orders = (path, expand, done) => client.all(path, { select: "id", expand: `${expand}($select=lineType,lineObjectNumber,quantity,${done})` }).then((docs) => {
    const m = new Map();
    for (const l of docs.flatMap((o) => o[expand] || [])) if (/^item$/i.test(text(l.lineType))) m.set(l.lineObjectNumber, (m.get(l.lineObjectNumber) || 0) + Math.max(0, num(l.quantity) - num(l[done])));
    return m;
  }).catch(() => null);
  const [items, sold, incoming, reserved] = await Promise.all([
    client.all("items", { select: "number,displayName,type,itemCategoryCode,blocked,inventory,unitPrice,unitCost" }),
    client.all("itemLedgerEntries", { select: "itemNumber,postingDate,sourceNumber,documentNumber,quantity,salesAmountActual,costAmountActual", filter: `entryType eq 'Sale' and postingDate ge ${monthsAgo(today, SALE_MONTHS)}` }),
    orders("purchaseOrders", "purchaseOrderLines", "receivedQuantity"),
    orders("salesOrders", "salesOrderLines", "shippedQuantity"),
  ]);
  if (!incoming) notes.push(tr("Købsordrerne kunne ikke læses, så varer på vej fra leverandører er ikke regnet med.", "The purchase orders could not be read, so goods on the way from vendors are not counted."));
  if (!reserved) notes.push(tr("Salgsordrerne kunne ikke læses, så varer reserveret til kunder er ikke trukket fra.", "The sales orders could not be read, so goods reserved for customers are not subtracted."));
  return {
    sourceName: "Business Central", hasStock: items.some((i) => text(i.type) === "Inventory"), notes,
    products: items.map((i) => {
      const stocked = text(i.type) === "Inventory", inStock = num(i.inventory), out = reserved?.get(i.number) || 0;
      return { number: i.number, name: i.displayName, group: i.itemCategoryCode || null, costPrice: num(i.unitCost), salesPrice: num(i.unitPrice), barred: !!i.blocked, inventoryEnabled: stocked,
        inventory: stocked ? { inStock, available: inStock - out, orderedByCustomers: out, orderedFromSuppliers: incoming?.get(i.number) || 0 } : null };
    }),
    // A sale takes goods out of stock, so the quantity is negative; a return is positive.
    lines: sold.filter((l) => num(l.quantity)).map((l) => ({ date: day(l.postingDate), invoice: l.documentNumber, customer: l.sourceNumber, product: l.itemNumber,
      quantity: -num(l.quantity), unitNetPrice: round2(num(l.salesAmountActual) / -num(l.quantity)), unitCostPrice: round2(num(l.costAmountActual) / num(l.quantity)) })),
  };
}
