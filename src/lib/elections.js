import {
  request,
  ownerKey,
  ownedIds,
  saveOwner,
  forgetOwner,
  secureKey,
  captureJoin,
  joinKey,
  claimKey,
} from "./gateway";
export {
  picksOf,
  ballotPicks,
  weightAt,
  tally,
  TIE_RULES,
  decideWinners,
  modeLabel,
} from "./tally";
const MINE = "mumuvote_my_elections";
const ids = () => {
  try {
    return JSON.parse(localStorage.getItem(MINE) || "[]");
  } catch {
    return [];
  }
};
export const uid = () => crypto.randomUUID();
export const randomCode = () => String(Math.floor(1000 + Math.random() * 9000));
export const isCodeTaken = (code) => request("codeTaken", { code }, false);
export async function randomUnusedCode(tries = 12) {
  for (let i = 0; i < tries; i++) {
    const c = randomCode();
    if (!(await isCodeTaken(c))) return c;
  }
  throw new Error("다른 접속 코드를 골라 주세요.");
}
export const findElectionsByCode = (code) => request("lookup", { code });
export function rememberMyElection(id) {
  localStorage.setItem(MINE, JSON.stringify([...new Set([id, ...ids()])]));
}
export function forgetMyElection(id) {
  localStorage.setItem(MINE, JSON.stringify(ids().filter((x) => x !== id)));
}
export async function listMyElections() {
  const all = [...new Set([...ownedIds(), ...ids()])];
  return (
    await Promise.all(
      all.map(async (id) => {
        if (!ownerKey(id))
          return {
            id,
            name: "이전 투표 · 별도 전환 필요",
            candidates: [],
            code: "별도",
            legacy: true,
          };
        try {
          return await request(
            "getElection",
            { electionId: id, ownerKey: ownerKey(id) },
            false,
          );
        } catch (error) {
          let pending;
          try {
            pending = JSON.parse(
              localStorage.getItem("mumuvote_pending_create") || "null",
            );
          } catch {}
          if (error.status === 409 && pending?.id === id) return null;
          if (error.status === 409)
            return {
              id,
              name: "이전 투표 · 별도 전환 필요",
              candidates: [],
              code: "별도",
              legacy: true,
            };
          return null;
        }
      }),
    )
  ).filter(Boolean);
}
export async function createElection(data) {
  const fingerprint = Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(data)),
      ),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  let pending;
  try {
    pending = JSON.parse(
      localStorage.getItem("mumuvote_pending_create") || "null",
    );
  } catch {}
  if (!pending || pending.fingerprint !== fingerprint)
    pending = { id: uid(), key: secureKey(), fingerprint };
  saveOwner(pending.id, pending.key);
  localStorage.setItem("mumuvote_pending_create", JSON.stringify(pending));
  let result;
  try {
    result = await request("createElection", {
      electionId: pending.id,
      ownerKey: pending.key,
      data,
    });
  } catch (error) {
    // A definitive rejection created nothing; uncertain network/503 replies retain retry authority.
    if ([400, 401, 403, 409, 413, 415].includes(error.status)) {
      forgetOwner(pending.id);
      localStorage.removeItem("mumuvote_pending_create");
    }
    throw error;
  }
  rememberMyElection(result.id);
  localStorage.removeItem("mumuvote_pending_create");
  return result.id;
}
const teacher = (op, electionId, data = {}) =>
  request(op, { electionId, ownerKey: ownerKey(electionId), ...data });
export const getElection = (id) => teacher("getElection", id);
export const createClass = async (e, data) =>
  (await teacher("createClass", e, { data })).id;
export const getClass = (e, c) => teacher("getClass", e, { classId: c });
export const listClasses = (e) => teacher("listClasses", e);
export const getBallots = (e, c) => teacher("getBallots", e, { classId: c });
export const getAllBallots = (e) => teacher("getAllBallots", e);
export const listElections = () => request("listElections");
export async function deleteClass(e, c) {
  return teacher("deleteClass", e, { classId: c });
}
export async function deleteElection(e) {
  const r = await teacher("deleteElection", e);
  forgetMyElection(e);
  forgetOwner(e);
  let pending;
  try {
    pending = JSON.parse(
      localStorage.getItem("mumuvote_pending_create") || "null",
    );
  } catch {}
  if (pending?.id === e) localStorage.removeItem("mumuvote_pending_create");
  return r;
}
export async function getElectionStats(e) {
  const groups = await getAllBallots(e);
  return {
    classCount: groups.length,
    voterCount: groups.reduce((s, g) => s + g.klass.voters.length, 0),
    voteCount: groups.reduce((s, g) => s + g.ballots.length, 0),
    groups,
  };
}
export const submitBallot = (e, c, b) =>
  teacher("kioskVote", e, {
    classId: c,
    voterId: b.voterId,
    ballot: {
      picks: b.picks,
      ...(b.choice ? { choice: b.choice } : {}),
      ...(b.first ? { first: b.first, second: b.second, third: b.third } : {}),
    },
  });
export async function updateVoters() {
  /* Vote status is committed atomically by the server. */
}
export async function studentEntry(e, c) {
  captureJoin(e, c);
  return request(
    "studentEntry",
    { electionId: e, classId: c, joinKey: joinKey(e, c) },
    false,
  );
}
export const claimVoter = (e, c, v, number = "") =>
  request(
    "claim",
    {
      electionId: e,
      classId: c,
      joinKey: joinKey(e, c),
      voterId: v.id,
      claimKey: claimKey(e, c, v.id),
      studentNo: number,
    },
    false,
  );
export const submitSelfBallot = (e, c, v, ballot) =>
  request(
    "studentVote",
    {
      electionId: e,
      classId: c,
      joinKey: joinKey(e, c),
      voterId: v.id,
      claimKey: claimKey(e, c, v.id),
      ballot,
    },
    false,
  );
export function subscribeVotedIds(e, c, cb) {
  let stopped = false,
    timer;
  const poll = async () => {
    try {
      const r = await request(
        "progress",
        { electionId: e, classId: c, joinKey: joinKey(e, c) },
        false,
      );
      if (!stopped) cb(new Set(r.votedIds));
    } catch {}
    if (!stopped) timer = setTimeout(poll, 3000);
  };
  poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export const releaseClaim = (e, c, v) =>
  request(
    "releaseClaim",
    {
      electionId: e,
      classId: c,
      joinKey: joinKey(e, c),
      voterId: v.id,
      claimKey: claimKey(e, c, v.id),
    },
    false,
  );
