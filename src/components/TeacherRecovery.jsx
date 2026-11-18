import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { recoveryText, recoverOwner, hasOwnerKey } from "../lib/gateway";
export default function TeacherRecovery({ electionId }) {
  const [value, setValue] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  if (electionId) {
    if (!hasOwnerKey(electionId)) return null;
    return (
      <div className="card p-4 mb-4 text-sm">
        <b>이 기기에 교사 관리키가 보관되어 있습니다.</b>
        <p>
          기기 변경에 대비해 관리 복구키를 따로 보관하세요. 학생
          링크·QR·학생에게 공유하지 마세요.
        </p>
        <button
          className="btn-ghost mt-2"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(recoveryText(electionId));
              setMessage(
                "관리 복구키를 복사했습니다. 안전한 곳에 따로 보관하세요.",
              );
            } catch {
              setMessage(
                "복사하지 못했습니다. 브라우저의 클립보드 권한을 확인하세요.",
              );
            }
          }}
        >
          관리 복구키 복사
        </button>
        {message && <p role="status">{message}</p>}
      </div>
    );
  }
  return (
    <section className="card p-4 mt-5">
      <h2 className="font-bold">다른 기기에서 교사 관리 복구</h2>
      <p className="text-sm mt-1">
        따로 보관한 관리 복구키를 입력하세요. 4자리 코드나 이전 투표 목록만으로
        관리권한을 복구하지 않습니다.
      </p>
      <input
        className="input mt-3"
        aria-label="교사 관리 복구키"
        type="password"
        autoComplete="off"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button
        className="btn-ghost mt-2"
        disabled={busy || !value.trim()}
        onClick={async () => {
          setBusy(true);
          try {
            const e = await recoverOwner(value);
            setValue("");
            navigate("/elections/" + e.id + "/class");
          } catch (e) {
            setMessage(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        관리 복구
      </button>
      {message && (
        <p role="alert" className="text-red-600 mt-2">
          {message}
        </p>
      )}
    </section>
  );
}
