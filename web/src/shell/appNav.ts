import type { IconName } from "../ui/Icon";

/** One entry in an app's left rail. `hint` is the one small line shown
 * above the page (UI standard, plan 17: hints small, where needed). */
export interface NavItem {
  label: string;
  to: string;
  icon: IconName;
  hint?: string;
  /** A separate HTML entry (the till, the staff app): a full navigation. */
  external?: boolean;
  /** A queue someone must act on: the rail shows how many are waiting.
   * Kept to the few that need a person (UI standard: badges everywhere
   * stop being seen). */
  waiting?: { path: string; statuses: string[] };
}

/** The badge's request: only the waiting statuses (R3). */
export function waitingUrl(path: string, statuses: string[]): string {
  return path + "?" + statuses.map((s) => "status=" + encodeURIComponent(s)).join("&");
}

/** Counted here as well: an older API ignores `status=` and sends every row. */
export function countWaiting(rows: unknown, statuses: string[]): number {
  return Array.isArray(rows) ? rows.filter((r) => statuses.includes(String(r?.status))).length : 0;
}
export interface AppNav {
  /** The registry app whose API the resources live in. */
  app: string;
  label: string;
  sections: [string, NavItem[]][];
}

/** Each app's rail, grouped the way people in that trade work (owner,
 * 2026-11-22: the Apps & integrations layout is the foundation; each app
 * builds on its profession's patterns):
 * - CRM: Pipedrive/HubSpot (pipeline first, deals, activities);
 * - Invoicing: Xero/QuickBooks sales (receivables overview, invoices,
 *   quotes, customers; the till; tax);
 * - Inventory: Shopify/Zoho (stock, then purchasing, then setup);
 * - Accounting: Xero/QuickBooks (reports, books, banking, close & tax);
 * - Projects: Linear/Jira/Zendesk (work, support, time);
 * - Fleets: Fleetio/Samsara (fleet, deliveries, running costs);
 * - Properties: landlord words, three screens (units, rent, requests);
 * - Hospitality: Odoo's restaurant floor and a hotel front desk (tables,
 *   kitchen, menu, rooms); payment is the till's;
 * - People: BambooHR/Gusto (team, pay, work), Minions' admin side;
 * - Web3: treasury first, then the market. */
export const APP_NAV: Record<string, AppNav> = {
  crm: {
    app: "crm",
    label: "CRM & Sales",
    sections: [
      ["Sell", [
        { label: "Pipeline", to: "/crm", icon: "funnel", hint: "Drag a deal to its next stage; the column totals show what each stage is worth." },
        { label: "Deals", to: "/crm/opportunity", icon: "target" },
        { label: "Activities", to: "/crm/activity", icon: "calendar", hint: "Calls, meetings and follow-ups. Overdue ones show on the deal in red." },
      ]],
      ["Contacts", [{ label: "Customers", to: "/invoicing/customer", icon: "users" }]],
    ],
  },
  invoicing: {
    app: "invoicing",
    label: "Invoicing",
    sections: [
      ["Overview", [{ label: "Receivables", to: "/invoicing", icon: "trend-up", hint: "Who owes you, and for how long." }]],
      ["Sales", [
        { label: "Invoices", to: "/invoicing/invoice", icon: "invoice" },
        { label: "Quotes", to: "/invoicing/quote", icon: "receipt", hint: "A quote becomes an invoice when the customer accepts it." },
        { label: "Customers", to: "/invoicing/customer", icon: "users" },
      ]],
      ["Point of sale", [
        { label: "Open the till", to: "/pos.html", icon: "storefront", external: true },
        { label: "Till shifts", to: "/invoicing/pos_shift", icon: "clock" },
      ]],
      ["Tax", [{ label: "eTIMS filing", to: "/etims", icon: "shield-check" }]],
    ],
  },
  inventory: {
    app: "inventory",
    label: "Inventory",
    sections: [
      ["Stock", [
        { label: "Products", to: "/inventory/product", icon: "box" },
        { label: "Stock count", to: "/inventory/stock-take", icon: "calculator", hint: "Count the shelf, review what's different and what it's worth, then post it." },
        { label: "Stock moves", to: "/inventory/stock_move", icon: "history", hint: "Every unit in or out, and why: sales, receipts, transfers, counts." },
        { label: "Warehouses", to: "/inventory/warehouse", icon: "storefront" },
        { label: "Online orders", to: "/inventory/online-orders", icon: "receipt", hint: "Orders from your online shop: get them ready, hand them over.", waiting: { path: "/api/inventory/shop_orders", statuses: ["paid", "ready"] } },
      ]],
      ["Purchasing", [
        { label: "Purchase orders", to: "/inventory/purchase_order", icon: "receipt" },
        { label: "Suppliers", to: "/inventory/supplier", icon: "truck" },
      ]],
      ["Setup", [{ label: "Units of measure", to: "/inventory/unit_of_measure", icon: "percent" }]],
    ],
  },
  accounting: {
    app: "accounting",
    label: "Accounting",
    sections: [
      ["Reports", [
        { label: "Overview", to: "/accounting", icon: "calculator", hint: "The money you have, who owes you, what you owe, and this month so far." },
        { label: "Reports", to: "/accounting/reports", icon: "trend-up", hint: "Profit & loss, balance sheet and trial balance, from the same books." },
      ]],
      ["Money", [
        { label: "Money", to: "/accounting/money", icon: "wallet", hint: "What's in each account; pay for something, money in, move money, the owner's own money." },
        { label: "Bills", to: "/accounting/bills", icon: "invoice", hint: "Suppliers' bills to pay later (rent, power, a repair), and paying them." },
      ]],
      ["Books", [
        { label: "Journal entries", to: "/accounting/journal_entry", icon: "ledger", hint: "Sales, payments and payouts post here by themselves; add manual entries for the rest.", waiting: { path: "/api/accounting/journal_entries", statuses: ["pending"] } },
        { label: "Chart of accounts", to: "/accounting/account", icon: "database" },
      ]],
      ["Banking", [
        { label: "Bank accounts", to: "/accounting/bank_account", icon: "wallet" },
        { label: "Bank transactions", to: "/accounting/bank_transaction", icon: "credit-card", hint: "Match each line to an entry to reconcile." },
      ]],
      ["Close & tax", [
        { label: "Fiscal periods", to: "/accounting/fiscal_period", icon: "calendar", hint: "Close a period to lock its entries." },
        { label: "eTIMS filing", to: "/etims", icon: "shield-check" },
      ]],
    ],
  },
  projects: {
    app: "projects",
    label: "Projects & Helpdesk",
    sections: [
      ["Work", [
        { label: "Projects", to: "/projects/project", icon: "kanban" },
        { label: "Tasks", to: "/projects/task", icon: "kanban" },
      ]],
      ["Support", [{ label: "Helpdesk tickets", to: "/projects/ticket", icon: "ticket" }]],
      ["Time", [{ label: "Time entries", to: "/projects/time_entry", icon: "clock" }]],
    ],
  },
  fleets: {
    app: "fleets",
    label: "Fleets",
    sections: [
      ["Fleet", [
        { label: "Vehicles", to: "/fleets/vehicle", icon: "truck" },
        { label: "Drivers", to: "/fleets/driver", icon: "user" },
      ]],
      ["Deliveries", [{ label: "Parcels", to: "/fleets/parcel", icon: "box", hint: "Scan a parcel in, out, delivered or returned; its history follows it." }]],
      ["Running costs", [
        { label: "Fuel logs", to: "/fleets/fuel_log", icon: "receipt" },
        { label: "Maintenance", to: "/fleets/maintenance_log", icon: "calculator" },
      ]],
    ],
  },
  properties: {
    app: "properties",
    label: "Properties",
    sections: [
      ["Letting", [
        { label: "Units", to: "/properties", icon: "home", hint: "Tap a unit to see it, add photos, or let it." },
        { label: "Rent", to: "/properties/rent", icon: "wallet", hint: "Who has paid and who owes, from the rent bills Invoicing sends." },
        { label: "Requests", to: "/properties/requests", icon: "calendar", hint: "Viewings and repairs from your website, a call or a tenant.", waiting: { path: "/api/properties/requests", statuses: ["new"] } },
      ]],
    ],
  },
  hospitality: {
    app: "hospitality",
    label: "Hospitality",
    sections: [
      ["Service", [
        { label: "Tables", to: "/hospitality", icon: "utensils", hint: "Tap a table to open its bill, send dishes to the kitchen and take payment." },
        { label: "Kitchen", to: "/hospitality/kitchen", icon: "flame", hint: "What's been ordered and not made yet, oldest first. Leave it open in the kitchen or at the bar." },
        { label: "Menu", to: "/hospitality/menu", icon: "receipt", hint: "Dishes and drinks, their price, and what each one uses from Inventory." },
      ]],
      ["Stays", [
        { label: "Rooms", to: "/hospitality/rooms", icon: "bed", hint: "Who's staying and arriving, bookings from your website, the guest's bill and check-out." },
      ]],
    ],
  },
  people: {
    app: "minions",
    label: "People",
    sections: [
      ["Team", [
        { label: "Everyone", to: "/people", icon: "users", hint: "Click a person to change their role, jobs, locations or who they report to." },
        { label: "Invites", to: "/people?tab=invites", icon: "mail" },
        { label: "Locations", to: "/people?tab=locations", icon: "storefront" },
        { label: "Roles & access", to: "/people?tab=roles", icon: "shield-check" },
      ]],
      ["Pay", [
        { label: "Approvals", to: "/people/approvals", icon: "shield-check", hint: "Claims, spend and trip requests, advances and time off waiting for you, in one place." },
        { label: "Payroll", to: "/people/payroll_run", icon: "wallet" },
        { label: "Pay details", to: "/people/employee", icon: "user", hint: "Pay rate, payout details and start date for each person." },
        { label: "Expense claims", to: "/people/expense_claim", icon: "receipt", waiting: { path: "/api/minions/expense_claims", statuses: ["submitted"] } },
        { label: "Salary advances", to: "/people/salary_advance", icon: "wallet", hint: "Approve, pay out, and see what has come back from pay.", waiting: { path: "/api/minions/salary_advances", statuses: ["submitted"] } },
        { label: "Time off", to: "/people/time_off", icon: "calendar", waiting: { path: "/api/minions/time_off", statuses: ["submitted"] } },
      ]],
      ["Work", [
        { label: "Staff sales", to: "/people/employee_sale", icon: "trend-up" },
        { label: "Meetings", to: "/people/meeting", icon: "calendar" },
        { label: "Open the staff app", to: "/minions/", icon: "arrow-up-right", external: true },
      ]],
    ],
  },
  web3: {
    app: "web3",
    label: "Web3",
    sections: [
      ["Money", [
        { label: "Treasury", to: "/web3/treasury", icon: "wallet" },
        { label: "Wallets", to: "/web3/wallet", icon: "key" },
        { label: "Transactions", to: "/web3/transaction", icon: "history" },
      ]],
      ["Markets", [{ label: "Market", to: "/web3/market", icon: "trend-up" }]],
    ],
  },
};

/** Which rail a URL belongs to (/etims sits under Accounting's tax). */
export function navForPath(pathname: string): AppNav | null {
  const seg = pathname.split("/")[1] ?? "";
  return APP_NAV[seg === "etims" ? "accounting" : seg] ?? null;
}

/** Where an app's screens live in the URL: Minions' admin side is People. */
export const appPath = (app: string) => (app === "minions" ? "/people" : `/${app}`);

/** The rule a rail entry needs (least privilege, owner 2026-12-16): someone
 * sees only the screens their role and jobs can use; "a|b" is either. An
 * entry not listed is for everyone who can open the app. */
export const NAV_RULES: Record<string, string> = {
  "/crm": "crm.read",
  "/crm/opportunity": "crm.read",
  "/crm/activity": "crm.read",
  "/invoicing": "invoices.read",
  "/invoicing/invoice": "invoices.read",
  "/invoicing/quote": "invoices.read",
  "/invoicing/customer": "customers.read",
  "/pos.html": "pos.sell",
  "/invoicing/pos_shift": "sales.read",
  "/etims": "books.read",
  "/inventory/product": "stock.read",
  "/inventory/stock-take": "stock.write",
  "/inventory/stock_move": "stock.read",
  "/inventory/warehouse": "stock.read",
  "/inventory/online-orders": "stock.read",
  "/inventory/purchase_order": "purchasing.read",
  "/inventory/supplier": "purchasing.read",
  "/inventory/unit_of_measure": "stock.write",
  "/accounting": "books.read",
  "/accounting/reports": "books.read",
  "/accounting/money": "books.read",
  "/accounting/bills": "books.read",
  "/accounting/journal_entry": "books.read",
  "/accounting/account": "books.read",
  "/accounting/bank_account": "books.read",
  "/accounting/bank_transaction": "books.read",
  "/accounting/fiscal_period": "books.write",
  "/fleets/vehicle": "deliveries.read",
  "/fleets/driver": "deliveries.read",
  "/fleets/parcel": "deliveries.read",
  "/fleets/fuel_log": "deliveries.read",
  "/fleets/maintenance_log": "deliveries.read",
  "/people": "people.read",
  "/people?tab=invites": "people.write",
  "/people?tab=locations": "settings.write",
  "/people?tab=roles": "people.read",
  "/people/approvals": "claims.approve",
  "/people/payroll_run": "pay.write",
  "/people/employee": "pay.write|staff.read",
  "/people/expense_claim": "claims.read",
  "/people/salary_advance": "claims.read",
  "/people/time_off": "claims.read",
  "/people/employee_sale": "sales.read",
  "/web3/treasury": "books.read",
  "/web3/wallet": "books.read",
  "/web3/transaction": "books.read",
};

/** The app's rail for someone holding `rules` (rule -> scope); null rules
 * (an older kernel that can't say) shows everything. */
export function navFor(nav: AppNav, rules: Record<string, string> | null): AppNav {
  if (!rules) return nav;
  const ok = (item: NavItem) => {
    const need = NAV_RULES[item.to];
    return !need || need.split("|").some((r) => !!rules[r]);
  };
  return {
    ...nav,
    sections: nav.sections
      .map(([title, items]) => [title, items.filter(ok)] as [string, NavItem[]])
      .filter(([, items]) => items.length > 0),
  };
}
