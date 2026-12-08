// lib/passkeys/store.ts: the private keys stay in the (in-memory, test) secure store and are
// only ever used to sign; the records' file holds nothing secret; create, sign, delete and the
// offer setting keep the two in step, across a restart and through failures.

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  fromBase64,
  fromBase64Url,
  toBase64,
  toBase64Url,
} from "../lib/passkeys/bytes.ts";
import { memorySecretStore } from "../lib/secrets/api-keys.ts";
import {
  memoryPasskeyIo,
  PasskeyStore,
  secretStoreVault,
} from "../lib/passkeys/store.ts";
import { createCredential, getAssertion } from "../lib/passkeys/webauthn.ts";
import {
  creationOptions,
  derToP1363,
  engineOrigin,
  fixedVerifier,
  memoryStore,
  scriptedUi,
} from "./passkeys_helpers.ts";

const NEW = {
  id: "Y3JlZC0x",
  rpId: "example.com",
  userHandle: "AQID",
  userName: "ada@example.com",
  displayName: "Ada",
};

/** Whether `needle` occurs in `hay`. */
function contains(hay: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

/** The private scalar `d` of a stored PKCS#8 key (the test reads the test store directly). */
async function privateScalar(pkcs8Base64: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    fromBase64(pkcs8Base64),
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", key);
  return fromBase64Url(jwk.d!);
}

async function verifies(
  publicKey: { x: Uint8Array; y: Uint8Array },
  signature: Uint8Array,
  data: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: toBase64Url(publicKey.x),
      y: toBase64Url(publicKey.y),
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  return await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    derToP1363(signature),
    data,
  );
}

Deno.test("store: the private key is in the secure store only, and no method hands it out", async () => {
  const { store, secrets, io } = memoryStore();
  const made = await store.create(NEW);

  // One secret, under the credential's name: the PKCS#8 key, base64.
  assertEquals([...secrets.items.keys()], ["passkey.Y3JlZC0x"]);
  const secret = secrets.items.get("passkey.Y3JlZC0x")!;
  const d = await privateScalar(secret);
  assertEquals(d.length, 32);

  // What create returns: the record and the public point. Nothing else.
  assertEquals(Object.keys(made).sort(), ["publicKey", "record"]);
  assertEquals(Object.keys(made.publicKey).sort(), ["x", "y"]);
  assertEquals([made.publicKey.x.length, made.publicKey.y.length], [32, 32]);
  assertEquals(made.record, {
    ...NEW,
    createdAt: 1_000,
    lastUsedAt: null,
    alg: -7 as const,
  });

  // The file and the list hold nothing secret.
  const listed = JSON.stringify(await store.list());
  for (const where of [io.text!, listed, JSON.stringify(made.record)]) {
    assert(!where.includes(secret), "no PKCS#8");
    assert(!where.includes(toBase64(d)), "no private scalar");
    assert(!where.includes(toBase64Url(d)), "no private scalar");
  }
  assertEquals(Object.keys(JSON.parse(io.text!)).sort(), [
    "credentials",
    "offer",
    "version",
  ]);

  // The whole surface: nothing that returns a key. A vault makes, signs and deletes.
  assertEquals(Object.getOwnPropertyNames(PasskeyStore.prototype).sort(), [
    "constructor",
    "create",
    "delete",
    "list",
    "offer",
    "setOffer",
    "sign",
  ]);
  assertEquals(Object.keys(secretStoreVault(() => secrets)).sort(), [
    "delete",
    "generate",
    "sign",
  ]);
  for (const value of Object.values(store)) {
    assert(!(value instanceof CryptoKey), "no key on the instance");
  }
});

Deno.test("store: a whole ceremony's output never contains the private key", async () => {
  const { store, secrets } = memoryStore();
  const deps = { store, ui: scriptedUi(), uv: fixedVerifier("verified") };
  const origin = engineOrigin("https://example.com");
  const created = await createCredential(deps, {
    origin,
    options: creationOptions(),
  });
  const assertion = await getAssertion(deps, {
    origin,
    options: { challenge: Uint8Array.of(1, 2, 3) },
  });
  assert(created.kind === "credential" && assertion.kind === "credential");
  const d = await privateScalar([...secrets.items.values()][0]);
  const outputs: Uint8Array[] = [
    ...Object.values(created),
    ...Object.values(assertion),
  ].filter((v): v is Uint8Array<ArrayBuffer> => v instanceof Uint8Array);
  assertEquals(outputs.length, 5 + 5, "every byte field is looked at");
  for (const bytes of outputs) {
    assert(!contains(bytes, d), "the private scalar is in no output");
  }
});

Deno.test("store: in memory a key is a non-extractable CryptoKey, good only for signing", async () => {
  const imports: { format: string; extractable: boolean; usages: string[] }[] =
    [];
  const proto = SubtleCrypto.prototype;
  const real = proto.importKey;
  proto.importKey = function (
    this: SubtleCrypto,
    ...args: Parameters<SubtleCrypto["importKey"]>
  ) {
    imports.push({
      format: args[0],
      extractable: args[3],
      usages: [...args[4]],
    });
    return real.apply(this, args);
  } as SubtleCrypto["importKey"];
  try {
    const secrets = memorySecretStore();
    const first = secretStoreVault(() => secrets);
    const publicKey = await first.generate("a2V5");
    await first.sign("a2V5", Uint8Array.of(1));
    // After a restart the key is read from the store, again not extractable.
    const second = secretStoreVault(() => secrets);
    const data = Uint8Array.of(4, 5, 6);
    assert(await verifies(publicKey, await second.sign("a2V5", data), data));
    await second.sign("a2V5", data);
  } finally {
    proto.importKey = real;
  }
  const keys = imports.filter((i) => i.format === "pkcs8");
  assertEquals(keys.length, 2, "once when made, once when read back");
  for (const k of keys) {
    assertEquals([k.extractable, k.usages], [false, ["sign"]]);
  }
});

Deno.test("store: records and keys survive a restart; signing notes the use", async () => {
  let clock = 5_000;
  const secrets = memorySecretStore();
  const io = memoryPasskeyIo();
  const open = () =>
    new PasskeyStore({
      vault: secretStoreVault(() => secrets),
      io,
      now: () => clock,
    });
  const { publicKey } = await open().create(NEW);

  clock = 6_000;
  const again = open();
  assertEquals(await again.list(), [{
    ...NEW,
    createdAt: 5_000,
    lastUsedAt: null,
    alg: -7 as const,
  }]);
  const data = Uint8Array.of(1, 2, 3);
  assert(await verifies(publicKey, await again.sign(NEW.id, data), data));
  assertEquals((await again.list())[0].lastUsedAt, 6_000);
  assertEquals(
    (await open().list())[0].lastUsedAt,
    6_000,
    "written to the file",
  );
  assertEquals(await again.list("example.com").then((l) => l.length), 1);
  assertEquals(await again.list("other.example"), []);
  // A copy: changing what list returned changes nothing.
  (await again.list())[0].rpId = "evil.example";
  assertEquals((await again.list())[0].rpId, "example.com");
});

Deno.test("store: delete removes the record and the key", async () => {
  const { store, secrets, io } = memoryStore();
  await store.create(NEW);
  await store.create({ ...NEW, id: "Y3JlZC0y", userHandle: "BAUG" });
  assertEquals(await store.delete("bm9wZQ"), false);
  assertEquals(await store.delete(NEW.id), true);
  assertEquals((await store.list()).map((r) => r.id), ["Y3JlZC0y"]);
  assertEquals([...secrets.items.keys()], ["passkey.Y3JlZC0y"]);
  assert(!io.text!.includes(NEW.id));
  await assertRejects(() => store.sign(NEW.id, Uint8Array.of(1)));
  assertEquals(await store.delete(NEW.id), false);
});

Deno.test("store: a key that cannot be deleted keeps its row", async () => {
  const secrets = memorySecretStore();
  const inner = secretStoreVault(() => secrets);
  let failing = true;
  const store = new PasskeyStore({
    vault: {
      generate: (id) => inner.generate(id),
      sign: (id, data) => inner.sign(id, data),
      delete: (id) =>
        failing
          ? Promise.reject(new Error("the keychain is locked"))
          : inner.delete(id),
    },
    io: memoryPasskeyIo(),
  });
  await store.create(NEW);
  await assertRejects(() => store.delete(NEW.id), Error, "locked");
  assertEquals((await store.list()).length, 1);
  failing = false;
  assertEquals(await store.delete(NEW.id), true);
  assertEquals(await store.list(), []);
  assertEquals(secrets.items.size, 0);
});

Deno.test("store: a file that cannot be written leaves no key behind", async () => {
  const secrets = memorySecretStore();
  let failing = true;
  const io = memoryPasskeyIo();
  const store = new PasskeyStore({
    vault: secretStoreVault(() => secrets),
    io: {
      read: () => io.read(),
      write(text) {
        if (failing) throw new Error("the disk is full");
        io.write(text);
      },
    },
  });
  await assertRejects(() => store.create(NEW), Error, "disk is full");
  assertEquals(secrets.items.size, 0, "the new key is removed again");
  assertEquals(await store.list(), []);
  await assertRejects(() => store.setOffer(false), Error, "disk is full");
  assertEquals(await store.offer(), true);
  // The next change is not stuck behind the failed ones.
  failing = false;
  await store.create(NEW);
  assertEquals((await store.list()).length, 1);
  assertEquals(secrets.items.size, 1);
});

Deno.test("store: a file that is not the list is never replaced by an empty one", async () => {
  for (const broken of ["{ not json", "[]", '"text"', "null"]) {
    const secrets = memorySecretStore();
    const io = memoryPasskeyIo(broken);
    const store = new PasskeyStore({
      vault: secretStoreVault(() => secrets),
      io,
    });
    await assertRejects(() => store.list(), Error, "could not be read");
    await assertRejects(() => store.create(NEW), Error, "could not be read");
    await assertRejects(() => store.setOffer(false));
    assertEquals(io.text, broken, "left as it was");
    assertEquals(secrets.items.size, 0, "no key without a list to name it");
  }
});

Deno.test("store: the file is read leniently, record by record", async () => {
  const good = {
    id: "Z29vZA",
    rpId: "example.com",
    userHandle: "AQ",
    userName: "ada",
    displayName: "Ada",
    createdAt: 1,
    lastUsedAt: 2,
    alg: -7 as const,
  };
  const io = memoryPasskeyIo(JSON.stringify({
    version: 1,
    credentials: [
      good,
      { ...good, lastUsedAt: 9 }, // the same id again
      { ...good, id: "not base64url!" },
      { ...good, id: "cnNh", alg: -257 },
      { ...good, id: "bm9ycA", rpId: "" },
      {
        ...good,
        id: "bm9uYW1l",
        userName: 5,
        displayName: null,
        createdAt: "x",
      },
      "nonsense",
      null,
    ],
  }));
  const store = new PasskeyStore({
    vault: secretStoreVault(() => memorySecretStore()),
    io,
  });
  assertEquals(await store.list(), [good, {
    ...good,
    id: "bm9uYW1l",
    userName: "",
    displayName: "",
    createdAt: 0,
    lastUsedAt: 2,
  }]);
  assertEquals(await store.offer(), true, "on unless turned off");
});

Deno.test("store: the offer is on by default and kept across a restart", async () => {
  const { store, io, secrets } = memoryStore();
  assertEquals(await store.offer(), true);
  await store.setOffer(false);
  assertEquals(await store.offer(), false);
  const again = new PasskeyStore({
    vault: secretStoreVault(() => secrets),
    io,
  });
  assertEquals(await again.offer(), false);
  await again.setOffer(true);
  assertEquals(JSON.parse(io.text!).offer, true);
});

Deno.test("store: without a secure store nothing is made, and the list still reads", async () => {
  const io = memoryPasskeyIo();
  const store = new PasskeyStore({
    vault: secretStoreVault(() => undefined),
    io,
  });
  await assertRejects(() => store.create(NEW), Error, "not available");
  assertEquals(await store.list(), []);
  assertEquals(io.text, null, "nothing was written");
});

Deno.test("store: changes made at once are applied one after the other", async () => {
  const { store, io, secrets } = memoryStore();
  await Promise.all(
    [1, 2, 3, 4, 5].map((n) =>
      store.create({
        ...NEW,
        id: toBase64Url(Uint8Array.of(n, n, n)),
        userHandle: toBase64Url(Uint8Array.of(n)),
      })
    ),
  );
  assertEquals((await store.list()).length, 5);
  assertEquals(JSON.parse(io.text!).credentials.length, 5);
  assertEquals(secrets.items.size, 5);
  await assertRejects(() => store.create(NEW).then(() => store.create(NEW)));
  assertEquals((await store.list()).length, 6, "an id is never used twice");
});
