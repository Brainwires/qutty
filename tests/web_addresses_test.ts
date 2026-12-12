import { assertEquals } from "@std/assert";
import {
  addAddress,
  type AddressFieldDescriptor,
  addressSlotValue,
  addressSummary,
  EMPTY_ADDRESS_DRAFT,
  EMPTY_ADDRESSES,
  fillAddressScript,
  hasAddressContent,
  matchAddressSlot,
  MAX_SAVED_ADDRESSES,
  removeAddress,
  sanitizeAddresses,
  type SavedAddress,
  splitFullName,
  updateAddress,
} from "../lib/web/addresses.ts";

const SAMPLE_DRAFT = {
  ...EMPTY_ADDRESS_DRAFT,
  label: "Home",
  fullName: "Jane Marie Doe",
  organization: "Acme Labs",
  street: "123 Main St",
  street2: "Apt 4B",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
  country: "United States",
  phone: "+1 512 555 0100",
  email: "jane@example.com",
};

const SAMPLE_ADDR: SavedAddress = {
  id: "addr-1",
  ...SAMPLE_DRAFT,
  updatedAt: 1000,
};

function field(
  overrides: Partial<AddressFieldDescriptor> = {},
): AddressFieldDescriptor {
  return {
    tag: "input",
    type: "text",
    autocomplete: "",
    name: "",
    id: "",
    placeholder: "",
    ariaLabel: "",
    ...overrides,
  };
}

Deno.test("addresses: CRUD, sanitization, capacity, and summary", () => {
  assertEquals(hasAddressContent(EMPTY_ADDRESS_DRAFT), false);
  assertEquals(hasAddressContent(SAMPLE_DRAFT), true);

  let state = addAddress(EMPTY_ADDRESSES, EMPTY_ADDRESS_DRAFT, 10, "empty");
  assertEquals(state.items.length, 0);

  state = addAddress(state, SAMPLE_DRAFT, 100, "a1");
  assertEquals(state.items.length, 1);
  assertEquals(
    addressSummary(state.items[0]),
    "Home — 123 Main St, Austin, TX, 78701",
  );

  state = updateAddress(state, "a1", { ...SAMPLE_DRAFT, city: "Denver" }, 200);
  assertEquals(state.items[0].city, "Denver");
  assertEquals(state.items[0].updatedAt, 200);

  // Sanitize drops malformed, duplicate IDs, and empty rows, and enforces MAX_SAVED_ADDRESSES.
  const huge = Array.from({ length: MAX_SAVED_ADDRESSES + 5 }, (_, i) => ({
    id: `id-${i}`,
    fullName: `Person ${i}`,
  }));
  const clean = sanitizeAddresses({
    version: 1,
    items: [null, { id: "" }, { id: "empty-row" }, ...huge, huge[0]],
  });
  assertEquals(clean.items.length, MAX_SAVED_ADDRESSES);

  state = removeAddress(state, "a1");
  assertEquals(state.items.length, 0);
});

Deno.test("addresses: splitFullName handles single, two, and multi-word names", () => {
  assertEquals(splitFullName("Jane Marie Doe"), {
    givenName: "Jane",
    familyName: "Marie Doe",
  });
  assertEquals(splitFullName("Madonna"), {
    givenName: "Madonna",
    familyName: "",
  });
  assertEquals(splitFullName("   "), { givenName: "", familyName: "" });
});

Deno.test("addresses: matchAddressSlot supports HTML autocomplete tokens with prefixes", () => {
  assertEquals(
    matchAddressSlot(field({ autocomplete: "shipping street-address" })),
    "street-address",
  );
  assertEquals(
    matchAddressSlot(
      field({ autocomplete: "section-home billing address-line1" }),
    ),
    "address-line1",
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "address-line2" })),
    "address-line2",
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "shipping address-level2" })),
    "city",
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "shipping address-level1" })),
    "region",
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "postal-code" })),
    "postal-code",
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "country-name" })),
    "country",
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "given-name" })),
    "given-name",
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "family-name" })),
    "family-name",
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "organization" })),
    "organization",
  );
  assertEquals(matchAddressSlot(field({ autocomplete: "tel" })), "phone");
  assertEquals(matchAddressSlot(field({ autocomplete: "email" })), "email");
});

Deno.test("addresses: matchAddressSlot strictly skips passwords, credit cards, OTP, hidden, and readonly", () => {
  assertEquals(matchAddressSlot(field({ type: "password" })), null);
  assertEquals(
    matchAddressSlot(field({ autocomplete: "current-password" })),
    null,
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "new-password" })),
    null,
  );
  assertEquals(matchAddressSlot(field({ autocomplete: "username" })), null);
  assertEquals(matchAddressSlot(field({ autocomplete: "cc-number" })), null);
  assertEquals(matchAddressSlot(field({ autocomplete: "cc-csc" })), null);
  assertEquals(
    matchAddressSlot(field({ autocomplete: "one-time-code" })),
    null,
  );
  assertEquals(
    matchAddressSlot(field({ autocomplete: "off", name: "city" })),
    null,
  );
  assertEquals(matchAddressSlot(field({ name: "card_number" })), null);
  assertEquals(matchAddressSlot(field({ name: "cvv" })), null);
  assertEquals(matchAddressSlot(field({ name: "user_password" })), null);
  assertEquals(matchAddressSlot(field({ type: "hidden", name: "city" })), null);
  assertEquals(matchAddressSlot(field({ disabled: true, name: "city" })), null);
  assertEquals(matchAddressSlot(field({ readOnly: true, name: "city" })), null);
});

Deno.test("addresses: fallback heuristics match name/id/placeholder safely", () => {
  assertEquals(matchAddressSlot(field({ name: "first_name" })), "given-name");
  assertEquals(matchAddressSlot(field({ id: "last-name" })), "family-name");
  assertEquals(matchAddressSlot(field({ placeholder: "Full Name" })), "name");
  assertEquals(
    matchAddressSlot(field({ name: "street_address" })),
    "address-line1",
  );
  assertEquals(
    matchAddressSlot(field({ tag: "textarea", name: "street_address" })),
    "street-address",
  );
  assertEquals(matchAddressSlot(field({ name: "apt_unit" })), "address-line2");
  assertEquals(matchAddressSlot(field({ name: "city" })), "city");
  assertEquals(
    matchAddressSlot(field({ tag: "select", name: "state" })),
    "region",
  );
  assertEquals(matchAddressSlot(field({ name: "zip_code" })), "postal-code");
  assertEquals(matchAddressSlot(field({ name: "country" })), "country");
  assertEquals(matchAddressSlot(field({ type: "email" })), "email");
  assertEquals(matchAddressSlot(field({ type: "tel" })), "phone");
});

Deno.test("addresses: addressSlotValue resolves every slot", () => {
  assertEquals(addressSlotValue(SAMPLE_ADDR, "name"), "Jane Marie Doe");
  assertEquals(addressSlotValue(SAMPLE_ADDR, "given-name"), "Jane");
  assertEquals(addressSlotValue(SAMPLE_ADDR, "family-name"), "Marie Doe");
  assertEquals(
    addressSlotValue(SAMPLE_ADDR, "street-address"),
    "123 Main St\nApt 4B",
  );
  assertEquals(addressSlotValue(SAMPLE_ADDR, "address-line1"), "123 Main St");
  assertEquals(addressSlotValue(SAMPLE_ADDR, "address-line2"), "Apt 4B");
  assertEquals(addressSlotValue(SAMPLE_ADDR, "city"), "Austin");
  assertEquals(addressSlotValue(SAMPLE_ADDR, "region"), "TX");
  assertEquals(addressSlotValue(SAMPLE_ADDR, "postal-code"), "78701");
  assertEquals(addressSlotValue(SAMPLE_ADDR, "country"), "United States");
  assertEquals(addressSlotValue(SAMPLE_ADDR, "email"), "jane@example.com");
  assertEquals(addressSlotValue(SAMPLE_ADDR, "phone"), "+1 512 555 0100");
});

Deno.test("addresses: fillAddressScript fills inputs/selects and skips passwords/cc fields", () => {
  const events: string[] = [];
  const makeEl = (
    tag: string,
    attrs: Record<string, string>,
    extra: Record<string, unknown> = {},
  ) => {
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      type: attrs.type ?? "text",
      name: attrs.name ?? "",
      id: attrs.id ?? "",
      value: "",
      disabled: false,
      readOnly: false,
      getAttribute: (k: string) => attrs[k] ?? null,
      getBoundingClientRect: () => ({ width: 120, height: 24 }),
      dispatchEvent: (e: Event) => {
        events.push(`${attrs.name || attrs.id}:${e.type}`);
        return true;
      },
      ...extra,
    };
    return el;
  };

  const fname = makeEl("input", { name: "fname", autocomplete: "given-name" });
  const street = makeEl("input", {
    name: "street",
    autocomplete: "address-line1",
  });
  const stateSel = makeEl("select", {
    name: "state",
    autocomplete: "address-level1",
  }, {
    options: [
      { value: "CA", textContent: "California" },
      { value: "TX", textContent: "Texas" },
    ],
  });
  const pass = makeEl("input", { name: "pw", type: "password" });
  const cc = makeEl("input", { name: "cc", autocomplete: "cc-number" });

  const fakeDoc = {
    querySelectorAll: () => [fname, street, stateSel, pass, cc],
  };
  const script = fillAddressScript(SAMPLE_ADDR);
  const fn = new Function(
    "document",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "Event",
    `return ${script};`,
  );
  const res = fn(
    fakeDoc,
    { prototype: {} },
    { prototype: {} },
    Event,
  ) as { filled: number; slots: string[] };

  assertEquals(res.filled, 3);
  assertEquals(res.slots, ["given-name", "address-line1", "region"]);
  assertEquals(fname.value, "Jane");
  assertEquals(street.value, "123 Main St");
  assertEquals(stateSel.value, "TX");
  assertEquals(pass.value, "");
  assertEquals(cc.value, "");
  assertEquals(events.includes("fname:input"), true);
  assertEquals(events.includes("fname:change"), true);
});
