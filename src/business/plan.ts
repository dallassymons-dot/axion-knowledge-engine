import { understand, type Query } from "../query.ts";
import { unsafeEvidence } from "../product-evidence.ts";

export const fields = [
  "specification", "compatibility", "procedure", "list_price", "item_description", "item_status", "item_variant",
  "available_stock", "on_hand", "committed", "on_order", "backordered", "in_transit", "replenishment", "selling_price",
  "account_owner", "lead_status", "deal_status", "last_contact", "next_action", "delivery_promise", "correspondence",
] as const;
export type Field = typeof fields[number];
export const sources = ["indexed", "approved", "erp", "crm", "email", "synced"] as const;
export type SourceKind = typeof sources[number];
export type Subject = { kind: "item" | "company" | "contact" | "policy"; id?: string; exactName?: string };
export type Filters = { warehouse?: string; subsidiary?: string; customerId?: string; currency?: string; region?: string;
  quantity?: number; pricing?: "standard" | "customer" | "tier"; provider?: "outlook" | "gmail" | "sharepoint" | "onedrive" | "google-drive" };
export type Read = { id: string; source: SourceKind; field: Field; subject: Subject; filters: Filters;
  freshness: "current" | "historical" | "observed"; limit: 3 };
export type Plan = { requests: Read[]; blocked?: "restricted" | "external_action" | "unsafe_input"; clarification?: boolean };

const fresh = /\b(?:current(?:ly)?|live|today|now|aktuell\w*|heute|jetzt)\b/iu;
const past = /\b(?:historical|former|previous|historisch\w*|damalig\w*|was war)\b/iu;
const price = /\b(?:price|pricing|cost|preis|verkaufspreis|listenpreis|stückpreis|kostet)\b/iu;
const mail = /\b(?:e-?mail|outlook|gmail|correspondence|korrespondenz|supplier confirm\w*|lieferant\b[^.?!]{0,100}\bbestätig\w*)\b/iu;
const mailProviders = { outlook: /\boutlook\b/iu, gmail: /\bgmail\b/iu } as const;
const policy = /\b(?:procedure|richtlinie|verfahren|policy|richtlinien)\b/iu;
const document = /\b(?:manual|documentation|datenblatt|handbuch|specification)\b/iu;
const syncProviders = { sharepoint: /\bsharepoint\b/iu, onedrive: /\bonedrive\b/iu, "google-drive": /\bgoogle drive\b/iu } as const;
const erpRules: ReadonlyArray<readonly [Field, RegExp]> = [
  ["on_hand", /\b(?:on hand|physisch\w* bestand)\b/iu],
  ["committed", /\b(?:committed|allocated|reserviert\w*)\b/iu],
  ["on_order", /\b(?:on order|incoming purchase|bestellt\w*)\b/iu],
  ["backordered", /\b(?:backordered|backorder|rückstand)\b/iu],
  ["in_transit", /\b(?:in transit|unterwegs)\b/iu],
  ["replenishment", /\b(?:replenishment|nachschub)\b/iu],
  ["item_status", /\b(?:item status|artikelstatus)\b/iu],
  ["item_variant", /\b(?:item variants?|artikelvarianten?)\b/iu],
  ["item_description", /\b(?:item description|artikelbeschreibung|item lookup|which product is .* in erp)\b/iu],
];
const crmRules: ReadonlyArray<readonly [Field, RegExp]> = [
  ["account_owner", /\b(?:account owner|who manages|wer betreut|kundenbetreuer)\b/iu],
  ["lead_status", /\b(?:lead status|lead-status)\b/iu],
  ["deal_status", /\b(?:deal status|deal-status)\b/iu],
  ["last_contact", /\b(?:last contact|last activity|letzte[rn] kontakt)\b/iu],
  ["next_action", /\b(?:next action|nächste[rn] schritt)\b/iu],
];

function capture(question: string, keyword: string) {
  return new RegExp(`\\b(?:${keyword})\\s+([A-Za-z0-9]+(?:[-_./][A-Za-z0-9]+)*)`, "iu").exec(question)?.[1];
}

export function needsClarification({ subject, filters }: Read) {
  return (!subject.id && !subject.exactName) || (filters.pricing === "customer" && !filters.customerId) ||
    (filters.pricing === "tier" && !filters.quantity);
}

export function planBusiness(question: string, query?: Query): Plan {
  if (question.length > 4000 || unsafeEvidence(question)) return { requests: [], blocked: "unsafe_input" };
  if (/^\s*(?:please\s+)?(?:send|forward|reply|delete|create|update|place|sende|antworte|lösche|erstelle|ändere)\b/iu.test(question))
    return { requests: [], blocked: "external_action" };
  if (/\b(?:purchase cost|purchase price|gross margin|margin|einkaufspreis|marge)\b/iu.test(question))
    return { requests: [], blocked: "restricted" };
  const warehouse = capture(question, "warehouse|lagerort|lager");
  const subsidiary = capture(question, "subsidiary|tochtergesellschaft");
  const accountId = capture(question, "customer id|company id|kundennummer|firmen-id");
  const contactId = capture(question, "contact id|kontakt-id");
  const accountName = /\b(?:company|customer|firma|kunde)\s+"([^"\r\n]{1,120})"/iu.exec(question)?.[1];
  query ??= understand(question);
  const products = query.products.filter((code) => ![warehouse, subsidiary, accountId, contactId].includes(code));
  const item: Subject = { kind: "item", ...(products.length === 1 ? { id: products[0] } : {}) };
  const account: Subject = contactId ? { kind: "contact", id: contactId } : accountId ? { kind: "company", id: accountId } :
    { kind: "company", ...(accountName ? { exactName: accountName } : {}) };
  const generalFilters: Filters = { ...(warehouse ? { warehouse } : {}), ...(subsidiary ? { subsidiary } : {}) };
  const requests: Read[] = [];
  function add(source: SourceKind, field: Field, subject: Subject, filters: Filters = {}, freshness: Read["freshness"] = "observed") {
    requests.push({ id: `read-${requests.length + 1}`, source, field, subject, filters, freshness, limit: 3 });
  }
  const isMail = mail.test(question);
  const namedMail = (Object.keys(mailProviders) as Array<keyof typeof mailProviders>)
    .filter((provider) => mailProviders[provider].test(question));
  const docProviders = (Object.keys(syncProviders) as Array<keyof typeof syncProviders>)
    .filter((provider) => syncProviders[provider].test(question));
  const erp = erpRules.filter(([, pattern]) => pattern.test(question));
  for (const [field] of erp) add("erp", field, item, generalFilters, "current");
  if (!erp.some(([field]) => ["on_hand","committed","on_order","backordered","in_transit"].includes(field)) &&
    (query.wanted.includes("availability") || /\b(?:available|verfügbar\w*|bestand)\b/iu.test(question)) && !isMail) {
    if (past.test(question)) add("indexed", "available_stock", item, generalFilters, "historical");
    else add("erp", "available_stock", item, generalFilters, "current");
  }
  if (price.test(question) && !isMail) {
    const customer = /\b(?:customer-specific|kundenspezifisch\w*|customer id)\b/iu.test(question);
    const tier = /\b(?:quantity-based|tier price|mengenpreis)\b/iu.test(question);
    const region = /\b(?:swiss|switzerland|schweiz)\b/iu.test(question) ? "CH" :
      /\b(?:germany|deutschland)\b/iu.test(question) ? "DE" : undefined;
    const filters: Filters = { ...generalFilters, ...(accountId ? { customerId: accountId } : {}),
      ...(query.currency ? { currency: query.currency } : {}), ...(region ? { region } : {}),
      ...(query.quantity !== undefined && query.quantity > 0 ? { quantity: query.quantity } : {}),
      pricing: customer ? "customer" : tier ? "tier" : "standard" };
    if (past.test(question) || (!fresh.test(question) && /\b(?:list price|listenpreis)\b/iu.test(question)))
      add("indexed", "list_price", item, filters, "historical");
    else add("erp", "selling_price", item, filters, "current");
  } else if (!isMail && query.wanted.includes("price") && query.quantity && requests.some(({ source }) => source === "erp")) {
    add("erp", "selling_price", item, { ...generalFilters, quantity: query.quantity, pricing: "standard" }, "current");
  }
  if (!isMail) for (const [field, pattern] of crmRules) if (pattern.test(question)) add("crm", field, account, {}, "current");
  if (isMail) {
    const subject = item.id ? item : account;
    add("email", /\b(?:delivery|supplier confirm|lieferung|liefertermin)\b/iu.test(question) ? "delivery_promise" : "correspondence",
      subject, { ...(accountId && item.id ? { customerId: accountId } : {}),
        ...(namedMail.length === 1 ? { provider: namedMail[0] } : {}) });
  }
  if (policy.test(question)) add("approved", "procedure", { kind: "policy", id: /\b(?:warranty|garantie)\b/iu.test(question) ? "warranty" : "procedure" });
  if (!isMail && query.wanted.includes("accessory")) {
    add(docProviders.length ? "synced" : "indexed", "compatibility", item,
      docProviders.length === 1 ? { provider: docProviders[0] } : {});
    if (/\b(?:approved|expert|freigegeben\w*|expertenwissen)\b/iu.test(question)) add("approved", "compatibility", item);
  }
  if (document.test(question) || /\b(?:luftmenge|wie schwer)\b/iu.test(question) ||
    query.wanted.some((field) => ["inlet","weight","voltage","power","capacity","airflow","pressure","temperature","maintenance"].includes(field))) {
    add(docProviders.length ? "synced" : "indexed", "specification", item,
      docProviders.length === 1 ? { provider: docProviders[0] } : {});
  }
  if (requests.length > 6) return { requests: [], clarification: true };
  return { requests, ...(requests.some(needsClarification) ? { clarification: true } : {}) };
}

/** The public v1 path preserves labelled catalogue prices. Explicit live prices and live-only fields require the Hub. */
export function liveRequirements(question: string, plan = planBusiness(question)): Read[] {
  const businessQuantity = plan.requests.some(({ source, field }) => source === "erp" && field !== "selling_price");
  return plan.requests.filter(({ source, field }) =>
    source === "crm" || source === "email" || (source === "erp" && (field !== "selling_price" ||
      businessQuantity || fresh.test(question) || /\b(?:customer-specific|kundenspezifisch\w*|customer id|selling price|verkaufspreis)\b/iu.test(question))));
}
