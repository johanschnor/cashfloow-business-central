#!/usr/bin/env node
// Cashfloow for Business Central: the Cashfloow analyses (open source, npm package "cashfloow") on data from
// Microsoft Dynamics 365 Business Central (online).
// Free, runs locally over stdio with the company's own app registration, and only reads. Privacy mode is on unless it is turned off.
//   cashfloow-business-central            the MCP server
//   cashfloow-business-central --check    test the keys from a terminal: what could be read, as counts and totals
// NOTE: stdout is the MCP channel, so nothing but --check may write to it.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "cashfloow/lib/tools.js";
import { analyze } from "cashfloow/lib/analyze.js";
import { loadSample } from "cashfloow/lib/sample.js";
import { tr } from "cashfloow/lib/i18n.js";
import { BusinessCentralClient, loadFromBusinessCentral, loadInventoryFromBusinessCentral } from "./lib/business-central.js";
import { Background } from "./lib/background.js";

const VERSION = "1.0.0";
// An extension field left blank arrives as an unfilled "${user_config...}" placeholder.
const env = (name) => { const v = (process.env[name] || "").trim(); return v.startsWith("${") ? "" : v; };
if (!env("CASHFLOOW_PRIVACY")) process.env.CASHFLOOW_PRIVACY = "on";
if (!env("CASHFLOOW_LANG")) process.env.CASHFLOOW_LANG = "en"; // English unless the user picks Danish

export const BC_SOURCE = { id: "business-central", en: "business-central", name: "Business Central",
  da: "live regnskabsdata fra Microsoft Dynamics 365 Business Central (kræver egen app-registrering)",
  enDesc: "live accounting data from Microsoft Dynamics 365 Business Central (needs your own app registration)" };

// CASHFLOOW_TODAY (YYYY-MM-DD) fixes "today" for the tests; normally the real date.
const today = () => (/^\d{4}-\d{2}-\d{2}$/.test(process.env.CASHFLOOW_TODAY || "") ? process.env.CASHFLOOW_TODAY : new Date().toISOString().slice(0, 10));
let client;
function connect() {
  const keys = { tenantId: env("BC_TENANT_ID"), clientId: env("BC_CLIENT_ID"), clientSecret: env("BC_CLIENT_SECRET"), environment: env("BC_ENVIRONMENT") || "Production", company: env("BC_COMPANY") };
  if (!keys.tenantId || !keys.clientId || !keys.clientSecret) throw new Error(tr(
    "Adgangen til Business Central mangler. Registrér en app i Microsoft Entra, giv den rettighedssættet D365 READ i Business Central, og indsæt tenant id, client id og client secret i Cashfloows indstillinger (ikke i chatten). Vejledningen står i README. Eksempeldata virker uden.",
    "Access to Business Central is not set up. Register an app in Microsoft Entra, give it the permission set D365 READ in Business Central, and enter the tenant id, client id and client secret in Cashfloow's settings (not in the chat). The README has the steps. Sample data works without."));
  return (client ||= new BusinessCentralClient(keys));
}

const live = new Background("Business Central", async () => {
  const month = Number(env("BC_VAT_PERIOD_END_MONTH"));
  const data = await loadFromBusinessCentral(connect(), { today: today(), bankAccounts: env("BC_BANK_ACCOUNTS"), vatAccounts: env("BC_VAT_ACCOUNTS"), vatPeriodEndMonth: month >= 1 && month <= 12 ? month : undefined });
  const result = analyze(data, today());
  if (data.notes.length) result.asOfNote = [result.asOfNote, ...data.notes].filter(Boolean).join(" ");
  Object.defineProperty(result, "_data", { value: data }); // kept for the forecast, not serialised
  return result;
});
const inventory = new Background("Business Central", async () => { await live.get(); return loadInventoryFromBusinessCentral(connect(), { today: today() }); });

let sample;
function getSample() {
  const day = today();
  if (sample?.day !== day) {
    const data = loadSample(new Date(day + "T00:00:00Z"));
    const result = analyze(data, day);
    Object.defineProperty(result, "_data", { value: data });
    sample = { day, result };
  }
  return sample.result;
}

if (process.argv.includes("--check")) {
  try {
    live.waitMs = 2 ** 31 - 1;
    console.log(tr("Læser fra Business Central …", "Reading from Business Central …"));
    const a = await live.get();
    const d = a._data, n = (type) => d.entries.filter((e) => e.type === type).length;
    console.log(JSON.stringify({ company: d.company, currency: d.currency, country: d.country, asOf: a.asOf, invoices: d.invoices.length, customerPayments: n("customerPayment"), outstanding: a.receivables.outstanding,
      bills: n("supplierInvoice"), supplierPayments: n("supplierPayment"), unpaidBills: a.payables.open, otherBankPayments: n("financeVoucher"), accounts: d.accounts, notes: d.notes }, null, 2));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
} else {
  const server = createServer({
    getAnalysis: async (kilde = "eksempel") => (kilde === "business-central" ? live.get() : getSample()),
    loadInventory: () => inventory.get(),
    sources: [BC_SOURCE], info: { name: "cashfloow-business-central", version: VERSION },
    instructions: {
      da: "Svarer et værktøj, at data stadig hentes fra Business Central, så sig det til brugeren og kald det igen lidt efter. Bed aldrig brugeren om at skrive nøgler i chatten.",
      en: "If a tool answers that data is still being read from Business Central, tell the user and call it again a little later. Never ask the user to type keys in the chat.",
    },
  });
  await server.connect(new StdioServerTransport());
}
