# Cashfloow for Business Central

[![Cashfloow for Business Central MCP server](https://mcprush.com/badge/cashfloow-for-business-central-mcp/card.svg)](https://mcprush.com/to/cashfloow-for-business-central-mcp?ref=badge)

Ask Claude whether the money will last. Cashfloow reads your books in Microsoft Dynamics 365 Business Central and gives Claude finished analyses instead of raw data. Free, open source (MIT), runs on your own computer. [Dansk vejledning](README.da.md).

- a 13-week cash forecast with risk, the lowest point and what-if scenarios
- customers who tie up cash, and who has become slower to pay
- unpaid invoices and payment time by month
- vendors, and bills paid before they are due
- sales forecasts with measured uncertainty
- stock, reordering, dead stock and margins per item
- possible duplicate invoices and unusual amounts

Not affiliated with Microsoft.

## Privacy

- **Private persons are hidden.** Claude sees `[[PERSON_1]]` instead of the name, and you can ask on with the code. Company names are shown. Customers of type Person are always hidden; otherwise the name decides, which can be wrong.
- **Read-only.** Cashfloow only sends GET requests, and the permission set it needs cannot write.
- **Phone numbers, emails and addresses are never requested.**
- **No one in between.** Data goes from Business Central to your computer. The results of the analyses go to Claude. The books are not stored on disk.
- **A local log.** `~/.cashfloow/audit.jsonl` records when each tool was called and how many values were hidden, never the values. `CASHFLOOW_AUDIT_LOG=off` turns it off; a path moves it.

Turn privacy mode off with `CASHFLOOW_PRIVACY=off`.

## Setup

You need Business Central **online** and an administrator for steps 1–3.

**1. Register an app** in the [Microsoft Entra admin center](https://entra.microsoft.com): App registrations → New registration. Single tenant, no redirect URI. Copy the *Application (client) ID* and the *Directory (tenant) ID*.

**2. Give it access to the API.** On the app: API permissions → Add → Dynamics 365 Business Central → Application permissions → `API.ReadWrite.All` → Grant admin consent. The name says write, but this only opens the door; what the app may do is decided in step 3. Then Certificates & secrets → New client secret, and copy its *value*.

**3. Let it read, and only read.** In Business Central, open the page **Microsoft Entra Applications** → New. Paste the client ID, set State to *Enabled*, and add the permission set **D365 READ**. Nothing else is needed.

**4. Install.** Enter the values in the settings, never in the chat.

*Claude Desktop:* download [cashfloow-business-central.mcpb](https://github.com/johanschnor/cashfloow-business-central/releases/latest/download/cashfloow-business-central.mcpb), double-click it and fill in the fields.

*Other MCP clients:*

```json
{
  "mcpServers": {
    "cashfloow-business-central": {
      "command": "npx",
      "args": ["-y", "cashfloow-business-central"],
      "env": {
        "BC_TENANT_ID": "…",
        "BC_CLIENT_ID": "…",
        "BC_CLIENT_SECRET": "…",
        "BC_ENVIRONMENT": "Production"
      }
    }
  }
}
```

Then ask, for example: *"Use Business Central: will we run out of cash in the next 13 weeks?"* Sample data works without access.

| Setting | When |
|---|---|
| `BC_COMPANY` | the environment has more than one company |
| `BC_BANK_ACCOUNTS`, `BC_VAT_ACCOUNTS` | the accounts are not recognised from the chart of accounts; G/L account numbers, comma-separated |
| `BC_VAT_PERIOD_END_MONTH` | UK VAT quarters that do not follow the calendar |
| `CASHFLOOW_LANG=da` | Danish tools and answers |

To test the access from a terminal, with the variables set (shows counts and totals, not customer names):

```bash
npx -y cashfloow-business-central --check
```

## Where the numbers come from

| Number | Source in Business Central |
|---|---|
| Payment habits, customers and vendors | ledger entries and their applications: the payment's own posting date, not the date it was applied |
| Bank balance and VAT owed | balances of the G/L accounts |
| Fixed costs | other money that left the bank in the last 3 months, without VAT payments and transfers between own accounts |
| Stock and margins | items, item ledger entries, open purchase and sales orders |

Amounts are in the company's local currency. VAT deadlines are included for Denmark, the UK, Ireland, Australia and New Zealand; for other countries the answer says that VAT is left out.

Payment dates come from Microsoft's `analytics` API, which is part of Business Central online and used by its Power BI reports. If a date range is set on the page *Power BI Reports Setup*, entries outside it are missing; Cashfloow warns when that hides open invoices.

## Development

The analyses come from the open [cashfloow](https://github.com/johanschnor/cashfloow) package. `npm install`, then `npm run build:mcpb`, which writes `dist/cashfloow-business-central.mcpb`.
