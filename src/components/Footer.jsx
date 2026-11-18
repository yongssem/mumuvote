// 공통 푸터 (필수)
export default function Footer() {
  return (
    <footer className="text-center pb-6 pt-10">
      <p style={{ color: "#706857", fontSize: 12 }}>
        © 2026 무궁무진클래스 · 바이브용샘 ·{" "}
        <a href="https://mumuclass.kr" className="underline hover:text-primary">
          mumuclass.kr
        </a>
        {" · "}
        <a href="/privacy.html" className="underline hover:text-primary">
          개인정보 처리방침
        </a>
      </p>
    </footer>
  );
}
