import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  initializeTestEnvironment,
  assertFails,
} from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
} from "firebase/firestore";
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8789");
let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-mumuvote-security",
    firestore: {
      host: "127.0.0.1",
      port: 8789,
      rules: await readFile(
        new URL("../firestore.rules", import.meta.url),
        "utf8",
      ),
    },
  });
  await env.withSecurityRulesDisabled(async (c) => {
    await setDoc(doc(c.firestore(), "mumuvote_elections/legacy"), {
      name: "가상 이전선거",
      code: "1234",
    });
  });
});
after(async () => env?.cleanup());
test("public clients cannot read elections or list their students/ballots", async () => {
  const db = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, "mumuvote_elections/legacy")));
  await assertFails(getDocs(collection(db, "mumuvote_elections")));
});
test("a client cannot write or delete vote data through the direct SDK", async () => {
  const db = env.unauthenticatedContext().firestore();
  await assertFails(
    setDoc(doc(db, "mumuvote_elections/injected"), { name: "forged" }),
  );
  await assertFails(deleteDoc(doc(db, "mumuvote_elections/legacy")));
});
test("an arbitrary signed-in account does not gain teacher access", async () => {
  const db = env.authenticatedContext("unrelated-account").firestore();
  await assertFails(getDoc(doc(db, "mumuvote_elections/legacy")));
});
test("private ACL and code registry stay inaccessible to clients", async () => {
  const db = env.unauthenticatedContext().firestore();
  await assertFails(getDocs(collection(db, "mumuvote_access")));
  await assertFails(getDocs(collection(db, "mumuvote_codes")));
});
