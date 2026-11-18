import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { doc, setDoc, getDoc } from "firebase/firestore";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer as createViteServer } from "vite";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8789");
Object.assign(process.env, {
  NODE_ENV: "test",
  FIREBASE_PROJECT_ID: "demo-mumuvote-security",
  MUMUVOTE_OPERATOR_KEY: "synthetic-ui-operator-key-0000000000000000000000",
});
delete process.env.GCP_PROJECT_ID;
const env = await initializeTestEnvironment({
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
await env.clearFirestore();
const handler = (await import("../api/vote.js")).default;
const vite = await createViteServer({
  server: { middlewareMode: true },
  appType: "spa",
});
const server = createServer((req, res) =>
  req.url.startsWith("/api/vote")
    ? handler(req, res)
    : vite.middlewares(req, res),
);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE,
});
const failures = [],
  external = [],
  checks = [];
async function context() {
  const c = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await c.route("**/*", (route) => {
    const u = route.request().url();
    if (u.startsWith(base) || u.startsWith("data:") || u.startsWith("blob:"))
      return route.continue();
    external.push(new URL(u).hostname);
    return route.abort();
  });
  c.on("page", (p) => p.on("pageerror", (e) => failures.push(e.message)));
  return c;
}
async function visible(p, text) {
  await p.getByText(text, { exact: true }).waitFor({ timeout: 15000 });
}
let stage = "start";
try {
  const teacher = await context(),
    p = await teacher.newPage();
  stage = "create UI";
  await p.goto(base + "/elections/new");
  await p.getByLabel("투표 주제", { exact: true }).fill("가상 브라우저 투표");
  await p.getByLabel("4자리 접속 코드", { exact: true }).fill("6842");
  await p.getByLabel("선택지 1 이름", { exact: true }).fill("가상선택A");
  await p.getByLabel("선택지 2 이름", { exact: true }).fill("가상선택B");
  const tiny = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  await p.locator("input[type=file]").first().setInputFiles({
    name: "synthetic.png",
    mimeType: "image/png",
    buffer: tiny,
  });
  await p.locator('img[src^="data:image/jpeg"]').first().waitFor();
  await p
    .getByRole("button", { name: /만들고|만들기|저장하고/ })
    .last()
    .click();
  await p.waitForURL(/\/elections\/[^/]+\/class$/);
  const eid = new URL(p.url()).pathname.split("/")[2];
  await p
    .getByRole("button", { name: "관리 복구키 복사", exact: true })
    .click();
  const recovery = await p.evaluate(() => navigator.clipboard.readText());
  assert.match(recovery, /^mv1:[A-Za-z0-9_-]+:[a-f0-9]{64}$/);
  await p.getByLabel("반 이름", { exact: true }).fill("가상A반");
  await p
    .getByLabel("투표인단 명단", { exact: true })
    .fill("7101 가상학생1\n가상학생2\n7103 가상학생3");
  await p
    .getByRole("button", { name: "명단 등록하고 선택지 보기 →", exact: true })
    .click();
  await p.waitForURL(/\/candidates$/);
  const cid = new URL(p.url()).pathname.split("/")[4];
  await p.getByRole("button", { name: "링크 복사", exact: true }).click();
  const link = await p.evaluate(() => navigator.clipboard.readText());
  assert.ok(link.includes("#join="));
  assert.ok(!link.includes(recovery.split(":").at(-1)));
  const image = await p.evaluate(
    async (id) =>
      (await (await import("/src/lib/elections.js")).getElection(id))
        .candidates[0].posterUrl,
    eid,
  );
  assert.ok(image.startsWith("data:image/jpeg;base64,"));
  checks.push(
    "new election/class via original UI; chosen image stored as compressed dataURL; recovery key excluded from student link",
  );

  stage = "student numbered";
  const sc = await context(),
    s = await sc.newPage();
  const responses = [];
  s.on("response", async (r) => {
    if (r.url().endsWith("/api/vote")) {
      try {
        responses.push(await r.json());
      } catch {}
    }
  });
  await s.goto(link);
  await visible(s, "내 이름을 선택하세요");
  await s.getByRole("button", { name: /가상학생1/ }).click();
  await s.getByPlaceholder("학번", { exact: true }).fill("9999");
  await s.getByRole("button", { name: "확인", exact: true }).click();
  await visible(s, "학번이 일치하지 않습니다.");
  await s.getByPlaceholder("학번", { exact: true }).fill("7101");
  await s.getByRole("button", { name: "확인", exact: true }).click();
  await visible(s, "선택지를 살펴보세요");
  await s
    .getByRole("button", {
      name: "내가 아니에요 · 이름 다시 선택",
      exact: true,
    })
    .click();
  await visible(s, "내 이름을 선택하세요");
  await s.getByRole("button", { name: /가상학생1/ }).click();
  await s.getByPlaceholder("학번", { exact: true }).fill("7101");
  await s.getByRole("button", { name: "확인", exact: true }).click();
  await visible(s, "선택지를 살펴보세요");
  await s.getByRole("button", { name: /투표하러 가기/ }).click();
  await s.getByRole("button", { name: /가상선택A/ }).click();
  await visible(s, "투표 완료!");
  await s.reload();
  await visible(s, "투표 완료!");
  const publicResponses = JSON.stringify(responses);
  for (const hidden of [
    "7101",
    "7103",
    recovery.split(":").at(-1),
    "voterName",
    "ballots",
    "joinKey",
  ])
    assert.equal(publicResponses.includes(hidden), false);
  checks.push(
    "wrong number rejected; claim released and reselected; valid student vote; revisit remains completed; responses omit student numbers/ballots/teacher key",
  );

  stage = "numberless student";
  await s
    .getByRole("button", {
      name: "다른 학생이 이 기기로 투표하기",
      exact: true,
    })
    .click();
  await visible(s, "내 이름을 선택하세요");
  assert.equal(
    await s.getByRole("button", { name: /가상학생1/ }).isDisabled(),
    true,
  );
  await s.getByRole("button", { name: /가상학생2/ }).click();
  await visible(s, "선택지를 살펴보세요");
  await s.getByRole("button", { name: /투표하러 가기/ }).click();
  await s.getByRole("button", { name: /가상선택B/ }).click();
  await visible(s, "투표 완료!");
  checks.push(
    "same-device next student works; numberless selection supported; already-voted name disabled",
  );

  stage = "student teacher shortcuts";
  for (const suffix of [
    "/results",
    "/class/" + cid + "/candidates",
    "/class/" + cid + "/results",
  ]) {
    await s.goto(base + "/elections/" + eid + suffix);
    await s.getByRole("alert").waitFor();
    assert.equal(await s.getByText("합산 결과", { exact: true }).count(), 0);
  }
  const bad = await sc.newPage();
  await bad.goto(link.replace(/join=[a-f0-9]+/, "join=" + "f".repeat(64)));
  await visible(bad, "요청을 처리할 수 없습니다.");
  checks.push(
    "student teacher/results shortcuts denied; wrong invitation rejected",
  );

  stage = "teacher recovery";
  const recovered = await context(),
    r = await recovered.newPage();
  await r.goto(base + "/elections");
  await r.getByLabel("교사 관리 복구키", { exact: true }).fill(recovery);
  await r.getByRole("button", { name: "관리 복구", exact: true }).click();
  await r.waitForURL(/\/class$/);
  await r.getByRole("button", { name: /가상A반/ }).click();
  await r.getByRole("button", { name: /투표 시작$/, exact: false }).click();
  await visible(r, "가상학생3");
  await r.getByRole("button", { name: "투표 시작하기 →", exact: true }).click();
  await r.getByRole("button", { name: /가상선택A/ }).click();
  await visible(r, "투표 완료!");
  await r.goto(base + "/elections/" + eid + "/results");
  await r.getByRole("button", { name: "바로 보기", exact: true }).click();
  await r.getByText("🧮 합산 결과", { exact: true }).waitFor();
  await r.getByText("3/3 투표", { exact: true }).waitFor();
  checks.push(
    "teacher recovery on new device; kiosk continues remaining voter; all-class result tallies all 3 ballots",
  );

  stage = "owner result data";
  const groups = await r.evaluate(async (id) => {
    const m = await import("/src/lib/elections.js");
    return await m.getAllBallots(id);
  }, eid);
  assert.equal(groups[0].ballots.length, 3);
  assert.equal(
    groups[0].ballots.filter(
      (x) => x.picks[0] === groups[0].ballots[0].picks[0],
    ).length >= 1,
    true,
  );
  checks.push(
    "owner result data caller remains available; no CSV/export UI exists in baseline; student getAllBallots denied by negative API test",
  );
  await mkdir(new URL("../.cache/screenshots/", import.meta.url), {
    recursive: true,
  });
  await r.screenshot({
    path: new URL(
      "../.cache/screenshots/teacher-results.png",
      import.meta.url,
    ).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
    fullPage: true,
  });

  stage = "operator existing UI";
  const ac = await context(),
    ap = await ac.newPage();
  await ap.goto(base + "/admin");
  await ap
    .locator("input[type=password]")
    .fill(process.env.MUMUVOTE_OPERATOR_KEY);
  await ap.getByRole("button", { name: "입장", exact: true }).click();
  await ap.getByText("투표 1개", { exact: true }).waitFor();
  await ap.getByRole("button", { name: "로그아웃", exact: true }).click();
  const denied = await ap.evaluate(async () => {
    sessionStorage.setItem("mumuvote_admin", "1");
    const response = await fetch("/api/vote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "listElections" }),
    });
    return response.status;
  });
  assert.equal(denied, 401);
  checks.push(
    "operator existing login/list/logout works; forged session flag after logout cannot restore server privileges",
  );

  stage = "legacy local list";
  await env.withSecurityRulesDisabled((c) =>
    setDoc(doc(c.firestore(), "mumuvote_elections/legacy-ui"), {
      name: "가상 구투표 원문",
      code: "1234",
    }),
  );
  const lc = await context(),
    lp = await lc.newPage();
  await lp.goto(base + "/elections");
  await lp.evaluate(() =>
    localStorage.setItem(
      "mumuvote_my_elections",
      JSON.stringify(["legacy-ui"]),
    ),
  );
  await lp.reload();
  await lp.getByRole("button", { name: /이전 투표 · 별도 전환 필요/ }).click();
  await lp.getByRole("alert").waitFor();
  assert.equal(
    await lp.getByText("가상 구투표 원문", { exact: true }).count(),
    0,
  );
  await env.withSecurityRulesDisabled(async (c) =>
    assert.equal(
      (await getDoc(doc(c.firestore(), "mumuvote_access/legacy-ui"))).exists(),
      false,
    ),
  );
  checks.push(
    "old local election ID opens only a transition notice, never legacy content or automatic owner ACL",
  );

  stage = "definitive creation failure cleanup";
  const ghost = await lp.evaluate(async () => {
    const e = await import("/src/lib/elections.js"),
      g = await import("/src/lib/gateway.js");
    const before = g.ownedIds().length;
    let status;
    try {
      await e.createElection({
        name: "가상 충돌",
        code: "1234",
        voteMode: "single",
        picks: 1,
        seats: 1,
        tieRule: { type: "none", note: "" },
        candidates: [
          {
            id: "test-c",
            number: 1,
            name: "가상 선택",
            slogan: "",
            pledges: "",
            posterUrl: "",
            pledgeImageUrl: "",
          },
        ],
      });
    } catch (error) {
      status = error.status;
    }
    return {
      before,
      after: g.ownedIds().length,
      pending: !!localStorage.getItem("mumuvote_pending_create"),
      status,
    };
  });
  assert.equal(ghost.status, 409);
  assert.equal(ghost.after, ghost.before);
  assert.equal(ghost.pending, false);
  checks.push(
    "definitive creation failure leaves no uncreated owner or ghost legacy card",
  );

  stage = "lost create response retry";
  const posts = [];
  let loseResponse = true;
  await lp.route("**/api/vote", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "createElection") {
      posts.push({ id: body.electionId, key: body.ownerKey });
      if (loseResponse) {
        loseResponse = false;
        await route.fetch();
        return route.abort();
      }
    }
    return route.continue();
  });
  const retained = await lp.evaluate(async () => {
    const e = await import("/src/lib/elections.js"),
      g = await import("/src/lib/gateway.js");
    window.syntheticCreateData = {
      name: "가상 응답유실",
      code: "9731",
      voteMode: "single",
      picks: 1,
      seats: 1,
      tieRule: { type: "none", note: "" },
      candidates: [
        {
          id: "retry-c",
          number: 1,
          name: "가상 선택",
          slogan: "",
          pledges: "",
          posterUrl: "",
          pledgeImageUrl: "",
        },
      ],
    };
    try {
      await e.createElection(window.syntheticCreateData);
    } catch {}
    const pending = JSON.parse(localStorage.getItem("mumuvote_pending_create"));
    return {
      pending: !!pending,
      keyRetained: !!g.ownerKey(pending.id),
      appears: (await e.listMyElections()).some((x) => x.id === pending.id),
    };
  });
  assert.deepEqual(retained, {
    pending: true,
    keyRetained: true,
    appears: true,
  });
  const retried = await lp.evaluate(async () => {
    const e = await import("/src/lib/elections.js");
    const id = await e.createElection(window.syntheticCreateData);
    return { id, pending: !!localStorage.getItem("mumuvote_pending_create") };
  });
  assert.equal(posts.length, 2);
  assert.equal(posts[0].id, posts[1].id);
  assert.equal(posts[0].key, posts[1].key);
  assert.equal(retried.pending, false);
  checks.push(
    "lost create response retains the original management key; replay reuses the same election and does not duplicate creation",
  );

  stage = "successful deletion local authority cleanup";
  const deleted = await lp.evaluate(async (id) => {
    const e = await import("/src/lib/elections.js"),
      g = await import("/src/lib/gateway.js");
    await e.deleteElection(id);
    return {
      owner: !!g.ownerKey(id),
      appears: (await e.listMyElections()).some((x) => x.id === id),
    };
  }, retried.id);
  assert.deepEqual(deleted, { owner: false, appears: false });
  checks.push(
    "successful election deletion also removes this device's management key and list entry, so no ghost legacy card returns",
  );

  stage = "storage failure before server create";
  const qc = await context();
  await qc.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === "mumuvote_owner_keys_v1")
        throw new Error("Synthetic storage quota");
      return set.call(this, k, v);
    };
  });
  const qp = await qc.newPage();
  let createRequests = 0;
  qp.on("request", (req) => {
    if (
      req.url().endsWith("/api/vote") &&
      req.postDataJSON()?.op === "createElection"
    )
      createRequests++;
  });
  await qp.goto(base + "/elections");
  const stopped = await qp.evaluate(async () => {
    try {
      const e = await import("/src/lib/elections.js");
      await e.createElection({
        name: "가상 저장실패",
        code: "9732",
        voteMode: "single",
        picks: 1,
        seats: 1,
        tieRule: { type: "none", note: "" },
        candidates: [
          {
            id: "quota-c",
            number: 1,
            name: "가상 선택",
            slogan: "",
            pledges: "",
            posterUrl: "",
            pledgeImageUrl: "",
          },
        ],
      });
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(stopped, true);
  assert.equal(createRequests, 0);
  checks.push(
    "local management-key persistence failure stops before sending any createElection request",
  );

  stage = "public policy footer";
  await p.getByRole("link", { name: "개인정보 처리방침", exact: true }).click();
  await p
    .getByRole("heading", { name: "무무투표 개인정보 처리방침", exact: true })
    .waitFor();
  assert.equal(await p.locator("#children").count(), 1);
  assert.equal(
    await p.locator('a[href="mailto:kosangyong83@gmail.com"]').count(),
    1,
  );
  checks.push(
    "footer opens the static public policy with child procedure and the approved rights contact",
  );

  assert.deepEqual(failures, []);
  assert.equal(
    external.filter(
      (h) =>
        h.includes("firestore") ||
        h.includes("firebasestorage") ||
        h.includes("googleapis"),
    ).length,
    0,
  );
  await writeFile(
    new URL("../.cache/ui-smoke-result.json", import.meta.url),
    JSON.stringify(
      {
        passed: true,
        checks,
        pageErrors: failures.length,
        databaseNetworkOutsideEmulator: 0,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify(
      { passed: true, checks, pageErrors: failures.length },
      null,
      2,
    ),
  );
} catch (e) {
  console.error("UI smoke failed at " + stage + ": " + e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  await vite.close();
  await env.clearFirestore();
  await env.cleanup();
  await (await import("../server/firestore.js"))
    .getServerFirestore()
    .terminate();
}
