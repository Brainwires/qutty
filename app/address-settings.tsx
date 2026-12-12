// Settings → Passwords & passkeys → Addresses: per-profile saved addresses for form autofill.
// No payment cards are stored.

import { useState } from "denext";
import {
  addAddress,
  type AddressDraft,
  addressSummary,
  EMPTY_ADDRESS_DRAFT,
  hasAddressContent,
  removeAddress,
  type SavedAddress,
  updateAddress,
} from "../lib/web/addresses.ts";
import { addressesStore, useAddresses } from "./web-stores.ts";

function draftFrom(a: SavedAddress): AddressDraft {
  return {
    label: a.label,
    fullName: a.fullName,
    organization: a.organization,
    street: a.street,
    street2: a.street2,
    city: a.city,
    region: a.region,
    postalCode: a.postalCode,
    country: a.country,
    phone: a.phone,
    email: a.email,
  };
}

function AddressEditor(props: {
  initial: AddressDraft;
  submitLabel: string;
  onSave(draft: AddressDraft): void;
  onCancel(): void;
}) {
  const [d, setD] = useState<AddressDraft>(props.initial);
  const set =
    (k: keyof AddressDraft) => (e: { currentTarget: HTMLInputElement }) => {
      const v = e.currentTarget.value;
      setD((cur) => ({ ...cur, [k]: v }));
    };
  const canSave = hasAddressContent(d);
  return (
    <form
      class="address-form"
      data-testid="address-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) props.onSave(d);
      }}
    >
      <div class="address-grid">
        <label class="address-field">
          <span>Label</span>
          <input
            type="text"
            placeholder="Home, Work…"
            value={d.label}
            data-testid="address-label"
            onInput={set("label")}
          />
        </label>
        <label class="address-field">
          <span>Full name</span>
          <input
            type="text"
            placeholder="Jane Doe"
            value={d.fullName}
            data-testid="address-full-name"
            onInput={set("fullName")}
          />
        </label>
        <label class="address-field">
          <span>Organization</span>
          <input
            type="text"
            placeholder="Optional"
            value={d.organization}
            data-testid="address-organization"
            onInput={set("organization")}
          />
        </label>
        <label class="address-field">
          <span>Street address</span>
          <input
            type="text"
            placeholder="123 Main St"
            value={d.street}
            data-testid="address-street"
            onInput={set("street")}
          />
        </label>
        <label class="address-field">
          <span>Apt / Suite</span>
          <input
            type="text"
            placeholder="Optional"
            value={d.street2}
            data-testid="address-street2"
            onInput={set("street2")}
          />
        </label>
        <label class="address-field">
          <span>City</span>
          <input
            type="text"
            value={d.city}
            data-testid="address-city"
            onInput={set("city")}
          />
        </label>
        <label class="address-field">
          <span>State / Region</span>
          <input
            type="text"
            value={d.region}
            data-testid="address-region"
            onInput={set("region")}
          />
        </label>
        <label class="address-field">
          <span>Postal code</span>
          <input
            type="text"
            value={d.postalCode}
            data-testid="address-postal-code"
            onInput={set("postalCode")}
          />
        </label>
        <label class="address-field">
          <span>Country</span>
          <input
            type="text"
            value={d.country}
            data-testid="address-country"
            onInput={set("country")}
          />
        </label>
        <label class="address-field">
          <span>Email</span>
          <input
            type="email"
            value={d.email}
            data-testid="address-email"
            onInput={set("email")}
          />
        </label>
        <label class="address-field">
          <span>Phone</span>
          <input
            type="tel"
            value={d.phone}
            data-testid="address-phone"
            onInput={set("phone")}
          />
        </label>
      </div>
      <div class="address-form-actions">
        <button
          type="submit"
          class="btn-primary"
          disabled={!canSave}
          data-testid="address-save"
        >
          {props.submitLabel}
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="address-cancel"
          onClick={props.onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

export function AddressSettingsSection() {
  const addresses = useAddresses();
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  return (
    <div class="address-settings" data-testid="address-settings">
      <p class="settings-hint">
        Saved per profile. Fill checkout or contact forms from any web tile's ⋯
        menu → Fill address. Payment cards are not stored.
      </p>
      {!adding && editingId === null && (
        <div class="address-toolbar">
          <button
            type="button"
            class="btn-quiet"
            data-testid="address-add"
            onClick={() => setAdding(true)}
          >
            Add address…
          </button>
        </div>
      )}
      {adding && (
        <AddressEditor
          initial={EMPTY_ADDRESS_DRAFT}
          submitLabel="Save address"
          onSave={(draft) => {
            addressesStore.set(addAddress(addressesStore.get(), draft));
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      )}
      {addresses.items.length === 0 && !adding && (
        <p class="settings-empty" data-testid="addresses-empty">
          No saved addresses yet.
        </p>
      )}
      {addresses.items.length > 0 && (
        <ul class="address-list" data-testid="address-list">
          {addresses.items.map((a) => (
            <li
              key={a.id}
              class="address-row"
              data-testid="address-row"
              data-id={a.id}
            >
              {editingId === a.id
                ? (
                  <AddressEditor
                    initial={draftFrom(a)}
                    submitLabel="Update address"
                    onSave={(draft) => {
                      addressesStore.set(
                        updateAddress(addressesStore.get(), a.id, draft),
                      );
                      setEditingId(null);
                    }}
                    onCancel={() => setEditingId(null)}
                  />
                )
                : (
                  <>
                    <span class="address-summary">
                      <span class="address-title">{addressSummary(a)}</span>
                      {(a.email || a.phone) && (
                        <span class="address-meta">
                          {[a.email, a.phone].filter(Boolean).join(" · ")}
                        </span>
                      )}
                    </span>
                    <span class="address-actions">
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid="address-edit"
                        onClick={() => {
                          setAdding(false);
                          setEditingId(a.id);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid="address-delete"
                        onClick={() =>
                          addressesStore.set(
                            removeAddress(addressesStore.get(), a.id),
                          )}
                      >
                        Delete
                      </button>
                    </span>
                  </>
                )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
