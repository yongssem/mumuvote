import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDoc } from "firebase/firestore";
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8789");
Object.assign(process.env, {
  NODE_ENV: "test",
  FIREBASE_PROJECT_ID: "demo-mumuvote-security",
  MUMUVOTE_OPERATOR_KEY: "synthetic-operator-key-000000000000000000000000",
});
delete process.env.GCP_PROJECT_ID;
let env, server, base, handler;
const owner = "a".repeat(64),
  stranger = "b".repeat(64),
  claim = "c".repeat(64);
const election = {
  name: "가상 보호투표",
  code: "5726",
  voteMode: "single",
  picks: 1,
  seats: 1,
  tieRule: { type: "none", note: "" },
  candidates: [
    {
      id: "c1",
      number: 1,
      name: "가상선택1",
      slogan: "",
      pledges: "",
      posterUrl: "",
      pledgeImageUrl: "",
    },
    {
      id: "c2",
      number: 2,
      name: "가상선택2",
      slogan: "",
      pledges: "",
      posterUrl: "",
      pledgeImageUrl: "",
    },
  ],
};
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
  try {
    handler = (await import("../api/vote.js")).default;
  } catch (e) {
    if (e.code !== "ERR_MODULE_NOT_FOUND" || !e.url?.endsWith("/api/vote.js"))
      throw e;
    handler = (_req, res) => {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end("{}");
    };
  }
  server = createServer((req, res) =>
    Promise.resolve(handler(req, res)).catch(() => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end("{}");
    }),
  );
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + server.address().port;
});
after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await env?.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled((c) =>
    setDoc(doc(c.firestore(), "mumuvote_elections/legacy"), {
      name: "가상 이전선거",
      code: "1234",
    }),
  );
});
async function call(body, extra = {}) {
  const r = await fetch(base + "/api/vote", {
    method: extra.method || "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: extra.origin || base,
      ...extra.headers,
    },
    ...(extra.method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.json(), headers: r.headers };
}
async function fixture() {
  const e = await call({
    op: "createElection",
    electionId: "new-election",
    ownerKey: owner,
    data: election,
  });
  assert.equal(e.status, 200);
  const c = await call({
    op: "createClass",
    electionId: "new-election",
    ownerKey: owner,
    data: {
      name: "가상A반",
      voters: [
        { id: "v1", name: "가상학생1", studentNo: "7101", order: 1 },
        { id: "v2", name: "가상학생2", studentNo: "", order: 2 },
      ],
    },
  });
  assert.equal(c.status, 200);
  return {
    electionId: "new-election",
    classId: c.body.id,
    joinKey: c.body.joinKey,
  };
}
test("new election owner can recover on another device using only its private recovery key", async () => {
  const f = await fixture();
  const r = await call({
    op: "getElection",
    electionId: f.electionId,
    ownerKey: owner,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, "가상 보호투표");
  assert.equal(
    (
      await call({
        op: "getElection",
        electionId: f.electionId,
        ownerKey: stranger,
      })
    ).status,
    401,
  );
  assert.equal(JSON.stringify(r.body).includes(owner), false);
  assert.match(r.headers.get("cache-control"), /no-store/);
});
test("legacy records cannot be auto-claimed by code, local IDs or a newly generated key", async () => {
  const r = await call({
    op: "getElection",
    electionId: "legacy",
    ownerKey: owner,
  });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "LEGACY_TRANSITION_REQUIRED");
  assert.equal((await call({ op: "lookup", code: "1234" })).status, 409);
  await env.withSecurityRulesDisabled(async (c) =>
    assert.equal(
      (await getDoc(doc(c.firestore(), "mumuvote_access/legacy"))).exists(),
      false,
    ),
  );
});
test("student entry contains only minimal class roster, never numbers, teacher key or full ballots", async () => {
  const f = await fixture();
  const r = await call({ op: "studentEntry", ...f });
  assert.equal(r.status, 200);
  assert.equal(r.body.klass.voters[0].name, "가상학생1");
  assert.equal(r.body.klass.voters[0].hasStudentNo, true);
  const text = JSON.stringify(r.body);
  for (const secret of ["7101", owner, "ownerHash", "joinKey", "ballots"])
    assert.equal(text.includes(secret), false);
  assert.equal(
    (await call({ op: "studentEntry", ...f, joinKey: stranger })).status,
    401,
  );
});
test("student claim uses server-side number check and denies a different claimant", async () => {
  const f = await fixture();
  assert.equal(
    (
      await call({
        op: "claim",
        ...f,
        voterId: "v1",
        claimKey: claim,
        studentNo: "wrong",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await call({
        op: "claim",
        ...f,
        voterId: "v1",
        claimKey: claim,
        studentNo: "7101",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call({
        op: "claim",
        ...f,
        voterId: "v1",
        claimKey: stranger,
        studentNo: "7101",
      })
    ).status,
    409,
  );
});
test("student submission is scoped and duplicate retries never add or overwrite a ballot", async () => {
  const f = await fixture();
  await call({
    op: "claim",
    ...f,
    voterId: "v1",
    claimKey: claim,
    studentNo: "7101",
  });
  const req = {
    op: "studentVote",
    ...f,
    voterId: "v1",
    claimKey: claim,
    ballot: { picks: ["c1"] },
  };
  assert.equal((await call(req)).status, 200);
  assert.equal((await call(req)).status, 200);
  assert.equal((await call({ ...req, ballot: { picks: ["c2"] } })).status, 409);
  assert.equal((await call({ ...req, voterId: "v2" })).status, 401);
  const rows = await call({ op: "getBallots", ...f, ownerKey: owner });
  assert.equal(rows.body.length, 1);
  assert.deepEqual(rows.body[0].picks, ["c1"]);
});
test("student role cannot open teacher shortcuts, export all results or change/delete records", async () => {
  const f = await fixture();
  for (const op of [
    "getElection",
    "getClass",
    "listClasses",
    "getBallots",
    "getAllBallots",
    "deleteClass",
    "deleteElection",
    "listElections",
  ])
    assert.equal((await call({ op, ...f })).status, 401, op);
});
test("numberless selection remains a limited claim and progress returns no selections", async () => {
  const f = await fixture();
  assert.equal(
    (
      await call({
        op: "claim",
        ...f,
        voterId: "v2",
        claimKey: claim,
        studentNo: "",
      })
    ).status,
    200,
  );
  await call({
    op: "studentVote",
    ...f,
    voterId: "v2",
    claimKey: claim,
    ballot: { choice: "c2" },
  });
  const r = await call({ op: "progress", ...f });
  assert.deepEqual(r.body, { votedIds: ["v2"] });
  assert.equal(JSON.stringify(r.body).includes("c2"), false);
});
test("kiosk vote atomically updates status, validates candidate choices and exports only to owner", async () => {
  const f = await fixture();
  const r = {
    op: "kioskVote",
    ...f,
    ownerKey: owner,
    voterId: "v1",
    ballot: { picks: ["c1"] },
  };
  assert.equal(
    (await call({ ...r, ballot: { picks: ["unknown"] } })).status,
    400,
  );
  assert.equal((await call(r)).status, 200);
  const cls = await call({ op: "getClass", ...f, ownerKey: owner });
  assert.equal(cls.body.voters[0].hasVoted, true);
  const all = await call({
    op: "getAllBallots",
    electionId: f.electionId,
    ownerKey: owner,
  });
  assert.equal(all.body[0].ballots.length, 1);
  assert.equal(
    (await call({ ...r, ballot: { picks: ["c1", "c1"] } })).status,
    400,
  );
});
test("wrong class/owner and client voter fields cannot alter another election", async () => {
  const f = await fixture();
  assert.equal(
    (await call({ op: "deleteClass", ...f, ownerKey: stranger })).status,
    401,
  );
  assert.equal(
    (
      await call({
        op: "claim",
        ...f,
        classId: "other",
        voterId: "v1",
        claimKey: claim,
        studentNo: "7101",
      })
    ).status,
    401,
  );
  assert.equal(
    (await call({ op: "updateVoters", ...f, ownerKey: owner, data: [] }))
      .status,
    400,
  );
});
test("only owner can delete a class/election and its claim/ballot subtree", async () => {
  const f = await fixture();
  await call({
    op: "claim",
    ...f,
    voterId: "v2",
    claimKey: claim,
    studentNo: "",
  });
  await call({
    op: "studentVote",
    ...f,
    voterId: "v2",
    claimKey: claim,
    ballot: { choice: "c2" },
  });
  assert.equal(
    (
      await call({
        op: "deleteElection",
        electionId: f.electionId,
        ownerKey: owner,
      })
    ).status,
    200,
  );
  assert.equal((await call({ op: "studentEntry", ...f })).status, 409);
  await env.withSecurityRulesDisabled(async (c) => {
    assert.equal(
      (
        await getDoc(
          doc(
            c.firestore(),
            "mumuvote_elections/new-election/classes/" +
              f.classId +
              "/ballots/v2",
          ),
        )
      ).exists(),
      false,
    );
  });
});
test("operator server authentication is separate from browser session flags", async () => {
  await fixture();
  assert.equal(
    (
      await call(
        { op: "listElections" },
        { headers: { Cookie: "mumuvote_admin=1" } },
      )
    ).status,
    401,
  );
  const login = await call({
    op: "operatorLogin",
    operatorKey: process.env.MUMUVOTE_OPERATOR_KEY,
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const r = await call(
    { op: "listElections" },
    { headers: { Cookie: cookie } },
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 1);
  assert.equal(r.body[0].id, "new-election");
});
test("GET, cross-origin, unknown fields and oversized invalid requests fail without leaking data", async () => {
  assert.equal(
    (await call({ op: "lookup", code: "5726" }, { method: "GET" })).status,
    405,
  );
  assert.equal(
    (
      await call(
        { op: "lookup", code: "5726" },
        { origin: "https://evil.invalid" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await call({ op: "lookup", code: "5726", unexpected: owner })).status,
    400,
  );
});

test("a student can undo a mistaken pre-vote selection only with its own claim", async () => {
  const f = await fixture();
  await call({
    op: "claim",
    ...f,
    voterId: "v2",
    claimKey: claim,
    studentNo: "",
  });
  assert.equal(
    (
      await call({
        op: "releaseClaim",
        ...f,
        voterId: "v2",
        claimKey: stranger,
      })
    ).status,
    401,
  );
  assert.equal(
    (await call({ op: "releaseClaim", ...f, voterId: "v2", claimKey: claim }))
      .status,
    200,
  );
  assert.equal(
    (
      await call({
        op: "claim",
        ...f,
        voterId: "v2",
        claimKey: stranger,
        studentNo: "",
      })
    ).status,
    200,
  );
});

test("database/path injection is rejected and unrelated shared-project records survive deletion", async () => {
  const f = await fixture();
  await env.withSecurityRulesDisabled((c) =>
    setDoc(doc(c.firestore(), "unrelated_app/keep"), {
      value: "synthetic untouched",
    }),
  );
  assert.equal(
    (
      await call({
        op: "getClass",
        ...f,
        ownerKey: owner,
        classId: "../../other",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call({
        op: "getElection",
        ...f,
        ownerKey: owner,
        collection: "unrelated_app",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call({
        op: "deleteElection",
        electionId: f.electionId,
        ownerKey: owner,
      })
    ).status,
    200,
  );
  await env.withSecurityRulesDisabled(async (c) =>
    assert.equal(
      (await getDoc(doc(c.firestore(), "unrelated_app/keep"))).data().value,
      "synthetic untouched",
    ),
  );
});
test("deleting status allows owner retry after a partially removed election", async () => {
  const f = await fixture();
  await env.withSecurityRulesDisabled(async (c) => {
    await setDoc(
      doc(c.firestore(), "mumuvote_access/new-election"),
      { deleting: true },
      { merge: true },
    );
    const { deleteDoc } = await import("firebase/firestore");
    await deleteDoc(doc(c.firestore(), "mumuvote_elections/new-election"));
  });
  assert.equal(
    (
      await call({
        op: "deleteElection",
        electionId: f.electionId,
        ownerKey: owner,
      })
    ).status,
    200,
  );
  await env.withSecurityRulesDisabled(async (c) => {
    assert.equal(
      (
        await getDoc(doc(c.firestore(), "mumuvote_access/new-election"))
      ).exists(),
      false,
    );
    assert.equal(
      (await getDoc(doc(c.firestore(), "mumuvote_codes/5726"))).exists(),
      false,
    );
  });
});

test("the existing one-option activity remains creatable", async () => {
  const r = await call({
    op: "createElection",
    electionId: "one-choice",
    ownerKey: owner,
    data: { ...election, candidates: [election.candidates[0]] },
  });
  assert.equal(r.status, 200);
});
test("a database failure returns a generic 503 without response or console leakage", async () => {
  const { createVoteHandler } = await import("../api/vote.js");
  assert.equal(typeof createVoteHandler, "function");
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args);
  const fault = createServer(
    createVoteHandler({
      getDatabase: () => {
        throw new Error("synthetic-do-not-disclose-secret");
      },
    }),
  );
  await new Promise((r) => fault.listen(0, "127.0.0.1", r));
  try {
    const r = await fetch(
      "http://127.0.0.1:" + fault.address().port + "/api/vote",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "lookup", code: "5726" }),
      },
    );
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), {
      error: "요청을 처리할 수 없습니다.",
      code: "UNAVAILABLE",
    });
    assert.deepEqual(logs, []);
  } finally {
    console.error = original;
    await new Promise((r) => fault.close(r));
  }
});

test("simultaneous student submissions create only one ballot and never cross class tokens", async () => {
  const f = await fixture();
  const second = await call({
    op: "createClass",
    electionId: f.electionId,
    ownerKey: owner,
    data: {
      name: "가상B반",
      voters: [{ id: "v1", name: "가상 다른학생", studentNo: "7101" }],
    },
  });
  assert.equal(
    (await call({ op: "studentEntry", ...f, classId: second.body.id })).status,
    401,
  );
  await call({
    op: "claim",
    ...f,
    voterId: "v1",
    claimKey: claim,
    studentNo: "7101",
  });
  const b = {
    op: "studentVote",
    ...f,
    voterId: "v1",
    claimKey: claim,
    ballot: { picks: ["c1"] },
  };
  const both = await Promise.all([call(b), call(b)]);
  assert.deepEqual(
    both.map((x) => x.status),
    [200, 200],
  );
  assert.equal(both.filter((x) => x.body.duplicate).length, 1);
  assert.equal(
    (await call({ op: "getBallots", ...f, ownerKey: owner })).body.length,
    1,
  );
});
test("oversized bodies and malformed JSON are rejected before data access", async () => {
  const big = await call({
    op: "lookup",
    code: "5726",
    padding: "x".repeat(1100001),
  });
  assert.equal(big.status, 413);
  const bad = await fetch(base + "/api/vote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
  });
  assert.equal(bad.status, 400);
});

test("class deletion retries remove orphan children when its parent document is already missing", async () => {
  const f = await fixture();
  await call({
    op: "claim",
    ...f,
    voterId: "v2",
    claimKey: claim,
    studentNo: "",
  });
  await call({
    op: "studentVote",
    ...f,
    voterId: "v2",
    claimKey: claim,
    ballot: { picks: ["c1"] },
  });
  await env.withSecurityRulesDisabled(async (c) => {
    const { deleteDoc } = await import("firebase/firestore");
    await deleteDoc(
      doc(
        c.firestore(),
        "mumuvote_elections/new-election/classes/" + f.classId,
      ),
    );
  });
  assert.equal(
    (await call({ op: "deleteClass", ...f, ownerKey: owner })).status,
    200,
  );
  await env.withSecurityRulesDisabled(async (c) => {
    assert.equal(
      (
        await getDoc(
          doc(
            c.firestore(),
            "mumuvote_elections/new-election/classes/" +
              f.classId +
              "/ballots/v2",
          ),
        )
      ).exists(),
      false,
    );
    assert.equal(
      (
        await getDoc(
          doc(
            c.firestore(),
            "mumuvote_elections/new-election/classes/" +
              f.classId +
              "/claims/v2",
          ),
        )
      ).exists(),
      false,
    );
  });
});
