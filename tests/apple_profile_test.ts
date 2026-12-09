import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  apiFailure,
  normalizeSerial,
  pickProfile,
  PROFILE_NAME,
  type ProfileResource,
  renderEntitlements,
  signingEntitlements,
  WEB_BROWSER_PASSKEYS,
} from "../scripts/apple-profile.ts";

const NOW = new Date("2026-12-08T00:00:00Z");

function profile(
  id: string,
  over: Partial<ProfileResource["attributes"]> = {},
  bundle = "B1",
  certs = ["C1"],
): ProfileResource {
  return {
    id,
    attributes: {
      name: PROFILE_NAME,
      profileType: "MAC_APP_DIRECT",
      profileState: "ACTIVE",
      expirationDate: "2027-12-01T00:00:00.000+0000",
      uuid: `uuid-${id}`,
      ...over,
    },
    relationships: {
      bundleId: { data: { id: bundle } },
      certificates: { data: certs.map((c) => ({ id: c })) },
    },
  };
}

Deno.test("apple profile: serials compare as hex without leading zeros", () => {
  assertEquals(normalizeSerial("serial=0A1b2C"), "A1B2C");
  assertEquals(normalizeSerial("0a:1b:2c"), "A1B2C");
  assertEquals(normalizeSerial("A1B2C"), "A1B2C");
});

Deno.test("apple profile: keeps only an active profile of the app and certificate", () => {
  assertEquals(pickProfile([profile("1")], "B1", "C1", NOW)?.id, "1");
  assertEquals(
    pickProfile([profile("1", { profileState: "INVALID" })], "B1", "C1", NOW),
    undefined,
  );
  assertEquals(
    pickProfile([profile("1", {}, "B2")], "B1", "C1", NOW),
    undefined,
  );
  assertEquals(
    pickProfile([profile("1", {}, "B1", ["C2"])], "B1", "C1", NOW),
    undefined,
  );
  assertEquals(
    pickProfile(
      [profile("1", { profileType: "MAC_APP_STORE" })],
      "B1",
      "C1",
      NOW,
    ),
    undefined,
  );
  // Within 30 days of its expiry: remade.
  assertEquals(
    pickProfile(
      [profile("1", { expirationDate: "2026-12-20T00:00:00.000+0000" })],
      "B1",
      "C1",
      NOW,
    ),
    undefined,
  );
  // The latest-expiring one wins.
  const later = profile("2", {
    expirationDate: "2028-01-01T00:00:00.000+0000",
  });
  assertEquals(pickProfile([profile("1"), later], "B1", "C1", NOW)?.id, "2");
});

Deno.test("apple profile: the web browser passkey entitlement only when the profile grants it", () => {
  const base = { "keychain-access-groups": ["WT957SC7MJ.*"] };
  assertEquals(signingEntitlements("WT957SC7MJ", base), {
    "keychain-access-groups": ["WT957SC7MJ.org.qutty.Qutty"],
  });
  assertEquals(
    signingEntitlements("WT957SC7MJ", {
      ...base,
      [WEB_BROWSER_PASSKEYS]: true,
    }),
    {
      "keychain-access-groups": ["WT957SC7MJ.org.qutty.Qutty"],
      [WEB_BROWSER_PASSKEYS]: true,
    },
  );
  assertEquals(
    WEB_BROWSER_PASSKEYS in
      signingEntitlements("WT957SC7MJ", { [WEB_BROWSER_PASSKEYS]: false }),
    false,
  );
});

Deno.test("apple profile: the entitlements plist", () => {
  const xml = renderEntitlements({
    "keychain-access-groups": ["WT957SC7MJ.org.qutty.Qutty"],
    [WEB_BROWSER_PASSKEYS]: true,
  });
  assertStringIncludes(
    xml,
    "<key>keychain-access-groups</key>\n  <array><string>WT957SC7MJ.org.qutty.Qutty</string></array>",
  );
  assertStringIncludes(xml, `<key>${WEB_BROWSER_PASSKEYS}</key>\n  <true/>`);
});

Deno.test("apple profile: a 403 names the key's role", () => {
  const msg = apiFailure(403, "create profiles", {
    errors: [{ code: "FORBIDDEN_ERROR", detail: "not allowed" }],
  }, "KEY123");
  assertStringIncludes(msg, "KEY123 may not create profiles (403 FORBIDDEN)");
  assertStringIncludes(msg, "role");
  assertStringIncludes(msg, "FORBIDDEN_ERROR: not allowed");
});
