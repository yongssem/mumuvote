import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
export default function AccessNotice() {
  const [message, setMessage] = useState("");
  const location = useLocation();
  useEffect(() => {
    const listener = (e) => setMessage(e.detail);
    window.addEventListener("mumuvote-access-error", listener);
    return () => window.removeEventListener("mumuvote-access-error", listener);
  }, []);
  useEffect(() => setMessage(""), [location.pathname]);
  if (!message) return null;
  return (
    <aside role="alert" className="card m-4 p-5 border-red-300">
      <p>{message}</p>
      <p className="text-sm mt-2">
        교사 관리에는 이 기기의 관리키 또는 별도로 보관한 관리 복구키가
        필요합니다. 4자리 코드는 관리 복구키가 아닙니다.
      </p>
      <div className="flex gap-3 mt-3">
        <Link className="btn-ghost" to="/elections">
          내 투표 · 관리 복구
        </Link>
        <Link className="btn-primary" to="/elections/new">
          새 투표 만들기
        </Link>
        <button className="btn-ghost" onClick={() => setMessage("")}>
          닫기
        </button>
      </div>
    </aside>
  );
}
