// Saved addresses and address autofill for web tiles (per browser profile; no payment cards).
//
// Addresses live per profile in `app/web-stores.ts` (`ADDRESSES_STORAGE_KEY`) and are filled into
// forms only on explicit user action (a web tile's `⋯` menu → Fill address). The fill script
// matches standard HTML Living Standard `autocomplete` tokens (stripping `section-*`, `shipping`,
// and `billing` prefixes) with a conservative fallback on `name` / `id` / `placeholder`, while
// strictly skipping password, credit-card (`cc-*`), OTP, hidden, disabled, and readonly fields.
//
// Pure and client-safe.

/** Storage key for saved addresses (Default profile uses it directly; others under `profiles/<id>/`). */
export const ADDRESSES_STORAGE_KEY = "qutty.web.addresses.v1";

/** Maximum saved addresses per profile. */
export const MAX_SAVED_ADDRESSES = 50;

const MAX_FIELD_LEN = 200;

/** One saved postal / contact address (never payment card data). */
export interface SavedAddress {
  id: string;
  /** Optional nickname ("Home", "Work"). */
  label: string;
  fullName: string;
  organization: string;
  street: string;
  street2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  phone: string;
  email: string;
  updatedAt: number;
}

/** Editable fields when creating or updating a {@linkcode SavedAddress}. */
export type AddressDraft = Omit<SavedAddress, "id" | "updatedAt">;

/** Persisted per-profile address book. */
export interface SavedAddresses {
  version: 1;
  items: SavedAddress[];
}

export const EMPTY_ADDRESS_DRAFT: AddressDraft = {
  label: "",
  fullName: "",
  organization: "",
  street: "",
  street2: "",
  city: "",
  region: "",
  postalCode: "",
  country: "",
  phone: "",
  email: "",
};

export const EMPTY_ADDRESSES: SavedAddresses = { version: 1, items: [] };

function cleanStr(v: unknown, max = MAX_FIELD_LEN): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\r\n\0]+/g, " ").trim().slice(0, max);
}

/** Whether a draft has at least one non-empty field worth saving. */
export function hasAddressContent(d: AddressDraft): boolean {
  return Boolean(
    d.fullName.trim() || d.street.trim() || d.city.trim() ||
      d.postalCode.trim() || d.email.trim() || d.phone.trim() ||
      d.organization.trim(),
  );
}

/** Sanitize persisted or untrusted input into a valid {@linkcode SavedAddresses}. */
export function sanitizeAddresses(raw: unknown): SavedAddresses {
  if (!raw || typeof raw !== "object") return EMPTY_ADDRESSES;
  const r = raw as { items?: unknown };
  if (!Array.isArray(r.items)) return EMPTY_ADDRESSES;
  const seen = new Set<string>();
  const items: SavedAddress[] = [];
  for (const entry of r.items) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const id = cleanStr(e.id, 64);
    if (!id || seen.has(id)) continue;
    const draft: AddressDraft = {
      label: cleanStr(e.label, 60),
      fullName: cleanStr(e.fullName),
      organization: cleanStr(e.organization),
      street: cleanStr(e.street),
      street2: cleanStr(e.street2),
      city: cleanStr(e.city, 100),
      region: cleanStr(e.region, 100),
      postalCode: cleanStr(e.postalCode, 40),
      country: cleanStr(e.country, 100),
      phone: cleanStr(e.phone, 50),
      email: cleanStr(e.email),
    };
    if (!hasAddressContent(draft)) continue;
    seen.add(id);
    items.push({
      id,
      ...draft,
      updatedAt: typeof e.updatedAt === "number" && Number.isFinite(e.updatedAt)
        ? e.updatedAt
        : 0,
    });
    if (items.length >= MAX_SAVED_ADDRESSES) break;
  }
  return { version: 1, items };
}

function sanitizeDraft(draft: AddressDraft): AddressDraft {
  return {
    label: cleanStr(draft.label, 60),
    fullName: cleanStr(draft.fullName),
    organization: cleanStr(draft.organization),
    street: cleanStr(draft.street),
    street2: cleanStr(draft.street2),
    city: cleanStr(draft.city, 100),
    region: cleanStr(draft.region, 100),
    postalCode: cleanStr(draft.postalCode, 40),
    country: cleanStr(draft.country, 100),
    phone: cleanStr(draft.phone, 50),
    email: cleanStr(draft.email),
  };
}

/** Add a new address to `state` (ignored if empty or at capacity). */
export function addAddress(
  state: SavedAddresses,
  draft: AddressDraft,
  now = Date.now(),
  id: string = crypto.randomUUID(),
): SavedAddresses {
  const clean = sanitizeDraft(draft);
  if (!hasAddressContent(clean) || state.items.length >= MAX_SAVED_ADDRESSES) {
    return state;
  }
  return {
    version: 1,
    items: [{ id, ...clean, updatedAt: now }, ...state.items],
  };
}

/** Update an existing address by `id`. */
export function updateAddress(
  state: SavedAddresses,
  id: string,
  draft: AddressDraft,
  now = Date.now(),
): SavedAddresses {
  const clean = sanitizeDraft(draft);
  if (!hasAddressContent(clean)) return state;
  let changed = false;
  const items = state.items.map((item) => {
    if (item.id !== id) return item;
    changed = true;
    return { id, ...clean, updatedAt: now };
  });
  return changed ? { version: 1, items } : state;
}

/** Remove an address by `id`. */
export function removeAddress(
  state: SavedAddresses,
  id: string,
): SavedAddresses {
  const items = state.items.filter((a) => a.id !== id);
  return items.length === state.items.length ? state : { version: 1, items };
}

/** Split `"Jane Marie Doe"` into `{ givenName: "Jane", familyName: "Marie Doe" }`. */
export function splitFullName(
  fullName: string,
): { givenName: string; familyName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { givenName: "", familyName: "" };
  if (parts.length === 1) return { givenName: parts[0], familyName: "" };
  return { givenName: parts[0], familyName: parts.slice(1).join(" ") };
}

/** Compact one-line summary for menus and lists. */
export function addressSummary(a: SavedAddress): string {
  const head = a.label || a.fullName || a.organization || a.email || "Address";
  const tail = [a.street, a.city, a.region, a.postalCode]
    .filter(Boolean)
    .join(", ");
  if (tail && tail !== head) return `${head} — ${tail}`;
  return head;
}

/** Descriptor of a form control used to match an address field purely. */
export interface AddressFieldDescriptor {
  tag: string;
  type: string;
  autocomplete: string;
  name: string;
  id: string;
  placeholder: string;
  ariaLabel: string;
  disabled?: boolean;
  readOnly?: boolean;
}

/** Address field semantic slots supported by autofill (never passwords or payment cards). */
export type AddressSlot =
  | "name"
  | "given-name"
  | "family-name"
  | "organization"
  | "street-address"
  | "address-line1"
  | "address-line2"
  | "city"
  | "region"
  | "postal-code"
  | "country"
  | "phone"
  | "email";

const SKIP_INPUT_TYPES = new Set([
  "password",
  "hidden",
  "file",
  "checkbox",
  "radio",
  "submit",
  "button",
  "reset",
  "image",
  "range",
  "color",
  "date",
  "datetime-local",
  "month",
  "week",
  "time",
  "search",
]);

const AUTOCOMPLETE_MAP: Record<string, AddressSlot> = {
  "name": "name",
  "given-name": "given-name",
  "family-name": "family-name",
  "organization": "organization",
  "street-address": "street-address",
  "address-line1": "address-line1",
  "address-line2": "address-line2",
  "address-level2": "city",
  "address-level1": "region",
  "postal-code": "postal-code",
  "country": "country",
  "country-name": "country",
  "tel": "phone",
  "tel-national": "phone",
  "email": "email",
};

const SENSITIVE_HINT_RE =
  /\b(passw|pwd|card|cc[-_]|cvv|cvc|csc|iban|routing|ssn|social[-_]?sec|otp|totp|2fa|token|secret)\b/i;

/** Classify a form field into an {@linkcode AddressSlot}, or `null` when it must not be filled. */
export function matchAddressSlot(
  field: AddressFieldDescriptor,
): AddressSlot | null {
  if (field.disabled || field.readOnly) return null;
  const tag = field.tag.toLowerCase();
  if (tag !== "input" && tag !== "textarea" && tag !== "select") return null;
  const type = (field.type || "text").toLowerCase();
  if (tag === "input" && SKIP_INPUT_TYPES.has(type)) return null;

  // 1. Standard HTML `autocomplete` attribute (strip section-* / shipping / billing / contact prefixes).
  const acTokens = (field.autocomplete || "").toLowerCase().trim().split(/\s+/)
    .filter(Boolean);
  if (acTokens.includes("off") || acTokens.includes("one-time-code")) {
    return null;
  }
  for (const tok of acTokens) {
    if (
      tok.startsWith("cc-") || tok === "current-password" ||
      tok === "new-password" || tok === "username"
    ) {
      return null;
    }
  }
  for (let i = acTokens.length - 1; i >= 0; i--) {
    const mapped = AUTOCOMPLETE_MAP[acTokens[i]];
    if (mapped) return mapped;
  }

  // 2. Conservative fallback on `name`, `id`, `placeholder`, `aria-label`.
  const hint =
    `${field.name} ${field.id} ${field.placeholder} ${field.ariaLabel}`
      .toLowerCase()
      .replace(/[-_]+/g, " ");
  if (SENSITIVE_HINT_RE.test(hint)) return null;

  if (type === "email" || /\be-?mail\b/.test(hint)) return "email";
  if (type === "tel" || /\b(phone|telephone|mobile|cell)\b/.test(hint)) {
    return "phone";
  }
  if (/\b(first[-_\s]?name|given[-_\s]?name|fname)\b/.test(hint)) {
    return "given-name";
  }
  if (/\b(last[-_\s]?name|family[-_\s]?name|surname|lname)\b/.test(hint)) {
    return "family-name";
  }
  if (
    /\b(full[-_\s]?name|your[-_\s]?name|recipient|contact[-_\s]?name)\b/.test(
      hint,
    )
  ) {
    return "name";
  }
  if (/\b(company|organization|organisation|org[-_\s]?name)\b/.test(hint)) {
    return "organization";
  }
  if (
    /\b(address[-_\s]?2|addr[-_\s]?2|apt|suite|unit|line[-_\s]?2)\b/.test(hint)
  ) {
    return "address-line2";
  }
  if (
    /\b(street|address[-_\s]?1|addr[-_\s]?1|line[-_\s]?1|street[-_\s]?address)\b/
      .test(hint)
  ) {
    return tag === "textarea" ? "street-address" : "address-line1";
  }
  if (/\b(city|town|locality)\b/.test(hint)) return "city";
  if (/\b(state|province|region|prefecture)\b/.test(hint)) return "region";
  if (/\b(zip|postal|postcode|post[-_\s]?code)\b/.test(hint)) {
    return "postal-code";
  }
  if (/\b(country)\b/.test(hint)) return "country";
  return null;
}

/** Resolve the string value of `slot` from `addr` (empty string if unset). */
export function addressSlotValue(
  addr: SavedAddress,
  slot: AddressSlot,
): string {
  const { givenName, familyName } = splitFullName(addr.fullName);
  switch (slot) {
    case "name":
      return addr.fullName;
    case "given-name":
      return givenName;
    case "family-name":
      return familyName;
    case "organization":
      return addr.organization;
    case "street-address":
      return [addr.street, addr.street2].filter(Boolean).join("\n");
    case "address-line1":
      return addr.street;
    case "address-line2":
      return addr.street2;
    case "city":
      return addr.city;
    case "region":
      return addr.region;
    case "postal-code":
      return addr.postalCode;
    case "country":
      return addr.country;
    case "phone":
      return addr.phone;
    case "email":
      return addr.email;
  }
}

/**
 * Self-contained JS snippet to fill matching address fields in the active web view's document.
 * Uses native value setters and dispatches `input` + `change` so framework-controlled forms update.
 * Returns `{ filled: number; slots: string[] }`.
 */
export function fillAddressScript(addr: SavedAddress): string {
  const { givenName, familyName } = splitFullName(addr.fullName);
  const values: Record<AddressSlot, string> = {
    "name": addr.fullName,
    "given-name": givenName,
    "family-name": familyName,
    "organization": addr.organization,
    "street-address": [addr.street, addr.street2].filter(Boolean).join("\n"),
    "address-line1": addr.street,
    "address-line2": addr.street2,
    "city": addr.city,
    "region": addr.region,
    "postal-code": addr.postalCode,
    "country": addr.country,
    "phone": addr.phone,
    "email": addr.email,
  };
  return `(() => {
    const V = ${JSON.stringify(values)};
    const SKIP = new Set(${JSON.stringify([...SKIP_INPUT_TYPES])});
    const AC = ${JSON.stringify(AUTOCOMPLETE_MAP)};
    const SENSITIVE = ${SENSITIVE_HINT_RE.toString()};
    const slotOf = (el) => {
      if (el.disabled || el.readOnly) return null;
      const tag = (el.tagName || "").toLowerCase();
      if (tag !== "input" && tag !== "textarea" && tag !== "select") return null;
      const type = (el.type || "text").toLowerCase();
      if (tag === "input" && SKIP.has(type)) return null;
      const ac = (el.getAttribute("autocomplete") || "").toLowerCase().trim().split(/\\s+/).filter(Boolean);
      if (ac.includes("off") || ac.includes("one-time-code")) return null;
      for (const t of ac) {
        if (t.startsWith("cc-") || t === "current-password" || t === "new-password" || t === "username") return null;
      }
      for (let i = ac.length - 1; i >= 0; i--) {
        if (AC[ac[i]]) return AC[ac[i]];
      }
      const hint = [el.name, el.id, el.getAttribute("placeholder"), el.getAttribute("aria-label")].filter(Boolean).join(" ").toLowerCase().replace(/[-_]+/g, " ");
      if (SENSITIVE.test(hint)) return null;
      if (type === "email" || /\\be-?mail\\b/.test(hint)) return "email";
      if (type === "tel" || /\\b(phone|telephone|mobile|cell)\\b/.test(hint)) return "phone";
      if (/\\b(first[-_\\s]?name|given[-_\\s]?name|fname)\\b/.test(hint)) return "given-name";
      if (/\\b(last[-_\\s]?name|family[-_\\s]?name|surname|lname)\\b/.test(hint)) return "family-name";
      if (/\\b(full[-_\\s]?name|your[-_\\s]?name|recipient|contact[-_\\s]?name)\\b/.test(hint)) return "name";
      if (/\\b(company|organization|organisation|org[-_\\s]?name)\\b/.test(hint)) return "organization";
      if (/\\b(address[-_\\s]?2|addr[-_\\s]?2|apt|suite|unit|line[-_\\s]?2)\\b/.test(hint)) return "address-line2";
      if (/\\b(street|address[-_\\s]?1|addr[-_\\s]?1|line[-_\\s]?1|street[-_\\s]?address)\\b/.test(hint)) return tag === "textarea" ? "street-address" : "address-line1";
      if (/\\b(city|town|locality)\\b/.test(hint)) return "city";
      if (/\\b(state|province|region|prefecture)\\b/.test(hint)) return "region";
      if (/\\b(zip|postal|postcode|post[-_\\s]?code)\\b/.test(hint)) return "postal-code";
      if (/\\b(country)\\b/.test(hint)) return "country";
      return null;
    };
    const setVal = (el, val) => {
      const tag = el.tagName.toLowerCase();
      if (tag === "select") {
        const want = val.toLowerCase();
        const opt = [...el.options].find((o) =>
          (o.value || "").toLowerCase() === want || (o.textContent || "").trim().toLowerCase() === want
        );
        if (!opt) return false;
        el.value = opt.value;
      } else {
        const proto = tag === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, "value");
        if (desc && desc.set) desc.set.call(el, val);
        else el.value = val;
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    };
    const slots = [];
    for (const el of document.querySelectorAll("input, textarea, select")) {
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (rect && rect.width === 0 && rect.height === 0) continue;
      const slot = slotOf(el);
      if (!slot) continue;
      const val = V[slot];
      if (!val) continue;
      if (setVal(el, val)) slots.push(slot);
    }
    return { filled: slots.length, slots };
  })()`;
}
