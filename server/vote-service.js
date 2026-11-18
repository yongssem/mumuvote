import { createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { FieldValue } from "@google-cloud/firestore";
import { ballotPicks } from "../src/lib/tally.js";
const ROOT = "mumuvote_elections",
  ACL = "mumuvote_access",
  CODES = "mumuvote_codes";
const token = /^[a-f0-9]{64}$/,
  id = /^[A-Za-z0-9_-]{1,100}$/;
export function reject(status = 401, code = "ACCESS_DENIED") {
  throw Object.assign(new Error("Request rejected"), { status, code });
}
const hash = (value) => createHash("sha256").update(value).digest("hex");
const same = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.length === b.length &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
function text(value, max, empty = false) {
  if (
    typeof value !== "string" ||
    value.length > max ||
    (!empty && !value.trim())
  )
    reject(400, "INVALID_INPUT");
  return value.trim();
}
function object(value, keys) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    reject(400, "INVALID_INPUT");
}
function validElection(d) {
  object(d, [
    "name",
    "code",
    "voteMode",
    "candidates",
    "picks",
    "seats",
    "tieRule",
  ]);
  text(d.name, 100);
  if (
    !/^\d{4}$/.test(d.code) ||
    !["single", "ranked"].includes(d.voteMode) ||
    !Array.isArray(d.candidates) ||
    d.candidates.length < 1 ||
    d.candidates.length > 20
  )
    reject(400, "INVALID_INPUT");
  const used = new Set();
  for (const c of d.candidates) {
    object(c, [
      "id",
      "number",
      "name",
      "slogan",
      "pledges",
      "posterUrl",
      "pledgeImageUrl",
    ]);
    if (!id.test(c.id) || used.has(c.id)) reject(400, "INVALID_INPUT");
    used.add(c.id);
    text(c.name, 100);
    text(c.slogan || "", 1000, true);
    text(c.pledges || "", 20000, true);
    for (const field of ["posterUrl", "pledgeImageUrl"]) {
      const v = c[field] || "";
      if (
        typeof v !== "string" ||
        v.length > 300000 ||
        (v &&
          !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v) &&
          !/^https?:\/\/[^\s]{1,2048}$/.test(v))
      )
        reject(400, "INVALID_INPUT");
    }
  }
  if (
    !Number.isInteger(d.picks) ||
    d.picks < 1 ||
    d.picks > d.candidates.length ||
    !Number.isInteger(d.seats) ||
    d.seats < 1 ||
    d.seats > d.candidates.length
  )
    reject(400, "INVALID_INPUT");
  object(d.tieRule || {}, ["type", "note"]);
  if (
    !["none", "firstVotes", "runoff", "lottery", "elder", "custom"].includes(
      d.tieRule?.type || "none",
    )
  )
    reject(400, "INVALID_INPUT");
  text(d.tieRule?.note || "", 5000, true);
  if (Buffer.byteLength(JSON.stringify(d)) > 950000) reject(413, "TOO_LARGE");
  return d;
}
const electionView = (s) => {
  const d = s.data();
  return {
    id: s.id,
    name: d.name,
    code: d.code,
    voteMode: d.voteMode,
    candidates: d.candidates,
    picks: d.picks,
    seats: d.seats,
    tieRule: d.tieRule,
    createdAt: d.createdAt
      ? { seconds: d.createdAt.seconds, nanoseconds: d.createdAt.nanoseconds }
      : null,
    accessVersion: 1,
  };
};
async function access(db, b, operator) {
  if (!id.test(b.electionId || "")) reject(400, "INVALID_INPUT");
  const a = await db.collection(ACL).doc(b.electionId).get();
  if (!a.exists) reject(409, "LEGACY_TRANSITION_REQUIRED");
  if (a.data().deleting && b.op !== "deleteElection") reject(409, "DELETING");
  if (
    !operator &&
    (!token.test(b.ownerKey || "") ||
      !same(a.data().ownerHash, hash(b.ownerKey)))
  )
    reject();
  return a;
}
async function protectedClass(db, b) {
  if (!id.test(b.electionId || "") || !id.test(b.classId || ""))
    reject(400, "INVALID_INPUT");
  const a = await db.collection(ACL).doc(b.electionId).get();
  if (!a.exists) reject(409, "LEGACY_TRANSITION_REQUIRED");
  if (a.data().deleting) reject(409, "DELETING");
  const r = db
    .collection(ROOT)
    .doc(b.electionId)
    .collection("classes")
    .doc(b.classId);
  const c = await r.get();
  if (
    !c.exists ||
    c.data().deleting ||
    !token.test(b.joinKey || "") ||
    !same(c.data().joinKey, b.joinKey)
  )
    reject();
  return c;
}
function picksFor(e, ballot) {
  object(ballot, ["picks", "choice", "first", "second", "third"]);
  const p = ballotPicks(ballot);
  if (
    p.length !== e.picks ||
    new Set(p).size !== p.length ||
    p.some((x) => !e.candidates.some((c) => c.id === x))
  )
    reject(400, "INVALID_BALLOT");
  return p;
}
export async function invokeVote(db, b, { operator = false } = {}) {
  object(b, [
    "op",
    "electionId",
    "classId",
    "ownerKey",
    "joinKey",
    "voterId",
    "claimKey",
    "studentNo",
    "ballot",
    "data",
    "code",
    "operatorKey",
  ]);
  const ownerOps = [
    "getElection",
    "createClass",
    "getClass",
    "listClasses",
    "getBallots",
    "getAllBallots",
    "kioskVote",
    "deleteClass",
    "deleteElection",
  ];
  if (ownerOps.includes(b.op) && !operator && !token.test(b.ownerKey || ""))
    reject();
  if (b.op === "codeTaken" || b.op === "lookup") {
    if (!/^\d{4}$/.test(b.code || "")) reject(400, "INVALID_INPUT");
    const code = await db.collection(CODES).doc(b.code).get();
    if (code.exists)
      return b.op === "codeTaken"
        ? true
        : [{ id: code.data().electionId, accessVersion: 1 }];
    const old = await db
      .collection(ROOT)
      .where("code", "==", b.code)
      .limit(1)
      .get();
    if (b.op === "codeTaken") return !old.empty;
    if (!old.empty) reject(409, "LEGACY_TRANSITION_REQUIRED");
    return [];
  }
  if (b.op === "createElection") {
    if (!id.test(b.electionId || "") || !token.test(b.ownerKey || ""))
      reject(400, "INVALID_INPUT");
    const data = validElection(b.data),
      ref = db.collection(ROOT).doc(b.electionId),
      acl = db.collection(ACL).doc(b.electionId),
      code = db.collection(CODES).doc(data.code);
    return db.runTransaction(async (tx) => {
      const a = await tx.get(acl);
      if (a.exists) {
        if (!same(a.data().ownerHash, hash(b.ownerKey))) reject();
        return { id: b.electionId };
      }
      const existing = await tx.get(ref),
        reserved = await tx.get(code),
        legacy = await tx.get(
          db.collection(ROOT).where("code", "==", data.code).limit(1),
        );
      if (existing.exists || reserved.exists || !legacy.empty)
        reject(409, "CODE_TAKEN");
      tx.create(acl, {
        ownerHash: hash(b.ownerKey),
        electionCode: data.code,
        version: 1,
        createdAt: FieldValue.serverTimestamp(),
      });
      tx.create(ref, {
        ...data,
        accessVersion: 1,
        createdAt: FieldValue.serverTimestamp(),
      });
      tx.create(code, { electionId: b.electionId });
      return { id: b.electionId };
    });
  }
  if (b.op === "listElections") {
    if (!operator) reject();
    const rows = await db
      .collection(ROOT)
      .where("accessVersion", "==", 1)
      .get();
    return rows.docs.map(electionView);
  }
  if (
    [
      "studentEntry",
      "claim",
      "studentVote",
      "releaseClaim",
      "progress",
    ].includes(b.op)
  ) {
    const c = await protectedClass(db, b),
      d = c.data();
    const e = await db.collection(ROOT).doc(b.electionId).get();
    if (!e.exists) reject();
    if (b.op === "studentEntry")
      return {
        election: electionView(e),
        klass: {
          id: c.id,
          name: d.name,
          voters: d.voters.map((v) => ({
            id: v.id,
            name: v.name,
            order: v.order,
            hasVoted: !!v.hasVoted,
            hasStudentNo: !!v.studentNo,
          })),
        },
      };
    if (b.op === "progress")
      return { votedIds: d.voters.filter((v) => v.hasVoted).map((v) => v.id) };
    if (!id.test(b.voterId || "") || !token.test(b.claimKey || ""))
      reject(400, "INVALID_INPUT");
    const voter = d.voters.find((v) => v.id === b.voterId);
    if (!voter) reject();
    const claimRef = c.ref.collection("claims").doc(voter.id);
    if (b.op === "releaseClaim") {
      return db.runTransaction(async (tx) => {
        const current = await tx.get(c.ref),
          a = await tx.get(db.collection(ACL).doc(b.electionId)),
          q = await tx.get(claimRef);
        if (
          !a.exists ||
          a.data().deleting ||
          !current.exists ||
          current.data().deleting ||
          !same(current.data().joinKey, b.joinKey) ||
          !q.exists ||
          !same(q.data().claimHash, hash(b.claimKey))
        )
          reject();
        if (current.data().voters.find((v) => v.id === b.voterId)?.hasVoted)
          reject(409, "ALREADY_VOTED");
        tx.delete(claimRef);
        return { released: true };
      });
    }
    if (b.op === "claim") {
      return db.runTransaction(async (tx) => {
        const current = await tx.get(c.ref),
          a = await tx.get(db.collection(ACL).doc(b.electionId)),
          q = await tx.get(claimRef);
        if (
          !a.exists ||
          a.data().deleting ||
          !current.exists ||
          current.data().deleting ||
          !same(current.data().joinKey, b.joinKey)
        )
          reject();
        const v = current.data().voters.find((v) => v.id === b.voterId);
        if (!v || text(b.studentNo || "", 8, true) !== (v.studentNo || ""))
          reject();
        if (v.hasVoted) reject(409, "ALREADY_VOTED");
        if (q.exists && !same(q.data().claimHash, hash(b.claimKey)))
          reject(409, "ALREADY_CLAIMED");
        if (!q.exists)
          tx.create(claimRef, {
            claimHash: hash(b.claimKey),
            createdAt: FieldValue.serverTimestamp(),
          });
        return { id: v.id, name: v.name };
      });
    }
    return writeBallot(db, b, e.data(), false);
  }
  if (!ownerOps.includes(b.op)) reject(400, "INVALID_OPERATION");
  const authorized = await access(db, b, operator);
  const ref = db.collection(ROOT).doc(b.electionId),
    e = await ref.get();
  if (!e.exists && b.op !== "deleteElection") reject(404, "NOT_FOUND");
  if (b.op === "getElection") return electionView(e);
  if (b.op === "createClass") {
    object(b.data, ["name", "voters"]);
    const name = text(b.data.name, 100);
    if (
      !Array.isArray(b.data.voters) ||
      !b.data.voters.length ||
      b.data.voters.length > 500
    )
      reject(400, "INVALID_INPUT");
    const used = new Set();
    const voters = b.data.voters.map((v, i) => {
      object(v, ["id", "name", "studentNo", "order", "hasVoted"]);
      if (!id.test(v.id) || used.has(v.id)) reject(400, "INVALID_INPUT");
      used.add(v.id);
      const n = text(v.studentNo || "", 8, true);
      if (n && !/^\d+$/.test(n)) reject(400, "INVALID_INPUT");
      return {
        id: v.id,
        name: text(v.name, 100),
        studentNo: n,
        order: i + 1,
        hasVoted: false,
      };
    });
    const c = ref.collection("classes").doc(),
      joinKey = randomBytes(32).toString("hex");
    await db.runTransaction(async (tx) => {
      const a = await tx.get(db.collection(ACL).doc(b.electionId)),
        parent = await tx.get(ref);
      if (!a.exists || a.data().deleting || !parent.exists) reject();
      if (!operator && !same(a.data().ownerHash, hash(b.ownerKey))) reject();
      tx.create(c, {
        name,
        voters,
        joinKey,
        createdAt: FieldValue.serverTimestamp(),
      });
    });
    return { id: c.id, joinKey };
  }
  if (b.op === "listClasses") {
    const rows = await ref.collection("classes").get();
    return rows.docs.map((c) => ({ id: c.id, ...c.data() }));
  }
  if (b.op === "getAllBallots") {
    const cs = await ref.collection("classes").get();
    return Promise.all(
      cs.docs.map(async (c) => ({
        klass: { id: c.id, ...c.data() },
        ballots: (await c.ref.collection("ballots").get()).docs.map((x) => ({
          id: x.id,
          ...x.data(),
        })),
      })),
    );
  }
  if (b.op === "deleteElection") {
    await db.collection(ACL).doc(b.electionId).update({ deleting: true });
    await db.recursiveDelete(ref);
    const code = db
      .collection(CODES)
      .doc(e.exists ? e.data().code : authorized.data().electionCode);
    await db.runTransaction(async (tx) => {
      const c = await tx.get(code);
      if (c.exists && c.data().electionId === b.electionId) tx.delete(code);
      tx.delete(db.collection(ACL).doc(b.electionId));
    });
    return { deleted: true };
  }
  if (!id.test(b.classId || "")) reject(400, "INVALID_INPUT");
  const cls = ref.collection("classes").doc(b.classId),
    c = await cls.get();
  if (!c.exists) {
    if (b.op === "deleteClass") {
      // recursiveDelete also clears surviving descendants after a partial deletion.
      await db.recursiveDelete(cls);
      return { deleted: true };
    }
    reject(404, "NOT_FOUND");
  }
  if (b.op === "getClass") return { id: c.id, ...c.data() };
  if (b.op === "getBallots")
    return (await cls.collection("ballots").get()).docs.map((x) => ({
      id: x.id,
      ...x.data(),
    }));
  if (b.op === "deleteClass") {
    await cls.update({ deleting: true });
    await db.recursiveDelete(cls);
    return { deleted: true };
  }
  if (b.op === "kioskVote") return writeBallot(db, b, e.data(), true, operator);
  reject(400, "INVALID_OPERATION");
}
async function writeBallot(db, b, e, kiosk, operator = false) {
  if (
    !id.test(b.electionId || "") ||
    !id.test(b.classId || "") ||
    !id.test(b.voterId || "")
  )
    reject(400, "INVALID_INPUT");
  const picks = picksFor(e, b.ballot);
  const root = db.collection(ROOT).doc(b.electionId),
    cls = root.collection("classes").doc(b.classId),
    ballot = cls.collection("ballots").doc(b.voterId);
  return db.runTransaction(async (tx) => {
    const a = await tx.get(db.collection(ACL).doc(b.electionId)),
      c = await tx.get(cls),
      old = await tx.get(ballot);
    if (!a.exists || a.data().deleting || !c.exists || c.data().deleting)
      reject();
    const d = c.data(),
      v = d.voters.find((v) => v.id === b.voterId);
    if (!v) reject();
    if (kiosk) {
      if (
        !operator &&
        (!token.test(b.ownerKey || "") ||
          !same(a.data().ownerHash, hash(b.ownerKey)))
      )
        reject();
    } else {
      if (!same(d.joinKey, b.joinKey)) reject();
      const q = await tx.get(cls.collection("claims").doc(v.id));
      if (!q.exists || !same(q.data().claimHash, hash(b.claimKey))) reject();
    }
    if (old.exists) {
      if (JSON.stringify(old.data().picks) === JSON.stringify(picks))
        return { accepted: true, duplicate: true };
      reject(409, "ALREADY_VOTED");
    }
    tx.create(ballot, {
      voterId: v.id,
      voterName: v.name,
      picks,
      createdAt: FieldValue.serverTimestamp(),
    });
    tx.update(cls, {
      voters: d.voters.map((x) =>
        x.id === v.id ? { ...x, hasVoted: true } : x,
      ),
    });
    return { accepted: true };
  });
}
