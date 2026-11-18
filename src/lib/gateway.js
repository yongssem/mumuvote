const OWNERS = "mumuvote_owner_keys_v1",
  JOIN = "mumuvote_join_keys_v1",
  CLAIMS = "mumuvote_claim_keys_v1";
const read = (k) => {
  try {
    return JSON.parse(localStorage.getItem(k) || "{}");
  } catch {
    return {};
  }
};
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
export const secureKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
export const ownerKey = (id) => read(OWNERS)[id] || "";
export const hasOwnerKey = (id) => !!ownerKey(id);
export function saveOwner(id, key) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || !/^[a-f0-9]{64}$/.test(key))
    throw new Error("관리 복구키 형식을 확인해 주세요.");
  save(OWNERS, { ...read(OWNERS), [id]: key });
}
export function forgetOwner(id) {
  const owners = read(OWNERS);
  delete owners[id];
  save(OWNERS, owners);
}
export const ownedIds = () => Object.keys(read(OWNERS));
export function recoveryText(id) {
  return ownerKey(id) ? "mv1:" + id + ":" + ownerKey(id) : "";
}
export async function recoverOwner(raw) {
  const m = /^mv1:([A-Za-z0-9_-]{1,100}):([a-f0-9]{64})$/.exec(raw.trim());
  if (!m) throw new Error("관리 복구키 형식을 확인해 주세요.");
  const e = await request(
    "getElection",
    { electionId: m[1], ownerKey: m[2] },
    false,
  );
  saveOwner(m[1], m[2]);
  return e;
}
export function captureJoin(e, c) {
  const params = new URLSearchParams(location.hash.slice(1));
  const key = params.get("join");
  if (key && /^[a-f0-9]{64}$/.test(key))
    save(JOIN, { ...read(JOIN), [e + ":" + c]: key });
  return read(JOIN)[e + ":" + c] || "";
}
export function joinKey(e, c) {
  return read(JOIN)[e + ":" + c] || captureJoin(e, c);
}
export function claimKey(e, c, v) {
  const id = e + ":" + c + ":" + v;
  const all = read(CLAIMS);
  if (!all[id]) {
    all[id] = secureKey();
    save(CLAIMS, all);
  }
  return all[id];
}
export async function request(op, data = {}, notify = true) {
  let response;
  try {
    response = await fetch("/api/vote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      body: JSON.stringify({ op, ...data }),
    });
  } catch {
    throw new Error("연결을 확인한 뒤 다시 시도해 주세요.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = Object.assign(
      new Error(body.error || "요청을 처리할 수 없습니다."),
      { code: body.code, status: response.status },
    );
    if (notify && typeof window !== "undefined")
      window.dispatchEvent(
        new CustomEvent("mumuvote-access-error", { detail: error.message }),
      );
    throw error;
  }
  return body;
}
