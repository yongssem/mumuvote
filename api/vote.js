import { createHmac, timingSafeEqual } from "node:crypto";
import { getServerFirestore } from "../server/firestore.js";
import { invokeVote, reject } from "../server/vote-service.js";
const key = () => process.env.MUMUVOTE_OPERATOR_KEY;
const hmac = (s) => createHmac("sha256", key()).update(s).digest("hex");
function operator(req) {
  if (!key() || key().length < 32) return false;
  const raw = (req.headers.cookie || "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith("mv_operator="))
    ?.slice(12);
  if (!raw) return false;
  const [expires, sig] = raw.split(".");
  if (
    !/^\d+$/.test(expires) ||
    Number(expires) < Date.now() ||
    !/^[a-f0-9]{64}$/.test(sig || "")
  )
    return false;
  return timingSafeEqual(Buffer.from(sig), Buffer.from(hmac(expires)));
}
async function body(req) {
  if (req.body !== undefined) {
    const raw =
      typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > 1100000) reject(413, "TOO_LARGE");
    try {
      return JSON.parse(raw);
    } catch {
      reject(400, "INVALID_INPUT");
    }
  }
  let raw = "",
    bytes = 0;
  for await (const c of req) {
    bytes += Buffer.byteLength(c);
    if (bytes > 1100000) reject(413, "TOO_LARGE");
    raw += c;
  }
  try {
    return JSON.parse(raw);
  } catch {
    reject(400, "INVALID_INPUT");
  }
}
export function createVoteHandler({ getDatabase = getServerFirestore } = {}) {
  return async function handler(req, res) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("CDN-Cache-Control", "no-store");
    res.setHeader("Vercel-CDN-Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        reject(405);
      }
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || ""))
        reject(415);
      if (req.headers.origin) {
        let o;
        try {
          o = new URL(req.headers.origin);
        } catch {
          reject(403);
        }
        if (
          !["http:", "https:"].includes(o.protocol) ||
          o.host !== req.headers.host
        )
          reject(403);
      }
      if (req.headers["sec-fetch-site"] === "cross-site") reject(403);
      const b = await body(req);
      let result;
      if (b?.op === "operatorLogin") {
        if (Object.keys(b).some((x) => !["op", "operatorKey"].includes(x)))
          reject(400, "INVALID_INPUT");
        const secret = key();
        if (
          !secret ||
          secret.length < 32 ||
          typeof b.operatorKey !== "string" ||
          b.operatorKey.length > 256 ||
          !timingSafeEqual(
            Buffer.from(hmac(secret)),
            Buffer.from(hmac(b.operatorKey)),
          )
        )
          reject();
        const expires = String(Date.now() + 3600000);
        res.setHeader(
          "Set-Cookie",
          "mv_operator=" +
            expires +
            "." +
            hmac(expires) +
            "; HttpOnly; SameSite=Strict; Path=/api/vote; Max-Age=3600" +
            (process.env.NODE_ENV === "test" ? "" : "; Secure"),
        );
        result = { authenticated: true };
      } else if (b?.op === "operatorLogout") {
        res.setHeader(
          "Set-Cookie",
          "mv_operator=; HttpOnly; SameSite=Strict; Path=/api/vote; Max-Age=0; Secure",
        );
        result = { authenticated: false };
      } else
        result = await invokeVote(getDatabase(), b, {
          operator: operator(req),
        });
      res.statusCode = 200;
      res.end(JSON.stringify(result));
    } catch (e) {
      const status = [400, 401, 403, 404, 405, 409, 413, 415].includes(e.status)
        ? e.status
        : 503;
      const code = status === 503 ? "UNAVAILABLE" : e.code || "ACCESS_DENIED";
      res.statusCode = status;
      res.end(
        JSON.stringify({
          error:
            code === "LEGACY_TRANSITION_REQUIRED"
              ? "이전 투표는 별도 전환이 필요합니다. 새 투표를 만들거나 담당자에게 교사 확인 후 전환을 요청해 주세요."
              : code === "ALREADY_CLAIMED"
                ? "다른 기기에서 선택된 이름입니다. 선생님께 확인해 주세요."
                : code === "ALREADY_VOTED"
                  ? "이미 투표한 이름입니다."
                  : "요청을 처리할 수 없습니다.",
          code,
        }),
      );
    }
  };
}
export default createVoteHandler();
