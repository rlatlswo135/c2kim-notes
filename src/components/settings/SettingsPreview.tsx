import { BlockIcon } from "../Icons";

/**
 * 설정 창 오른쪽의 예시 글. 편집기를 하나 더 띄우지 않고 편집 영역과 같은 변수로 그린 정적인 글이다(design.md).
 * 열린 노트에 없는 서식(코드블록, 인용 등)도 보면서 맞출 수 있게 늘 같은 내용이고, 누를 수 없다.
 */
export function SettingsPreview() {
  return (
    <section className="pv" aria-label="예시 글">
      <div className="pv-doc">
        <p className="pv-h1">주간 회고</p>
        <p className="pv-h2">이번 주에 한 일</p>
        <p>
          목록 너비 조절과 <strong>끌어서 옮기기</strong>를 마쳤다. 자세한 기록은 <span className="pv-link">작업 일지</span>에 있고,
          저장은 <span className="pv-icode">saver.flush()</span>가 맡는다. <span className="pv-strike">휴지통은 다음 주로 미룬다.</span>
        </p>
        <div className="pv-code">{"const next = rows[index + 1];\nif (next) focusRow(next.path);"}</div>
        <blockquote className="pv-quote">급할수록 돌아가라.</blockquote>
        <div className="pv-table-scroll">
          <table className="pv-table">
            <thead>
              <tr>
                <th>한 일</th>
                <th className="r">걸린 날</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>목록 너비 조절</td>
                <td className="r">2</td>
              </tr>
              <tr>
                <td>끌어서 옮기기</td>
                <td className="r">3</td>
              </tr>
            </tbody>
          </table>
        </div>
        {/* 편집 영역은 줄마다 꾸미지만 예시 글은 정적인 글이라 상자 하나다. */}
        <div className="pv-callout">
          <p className="pv-callout-label">
            <BlockIcon name="warning" />
            주의
          </p>
          <p>휴지통 비우기는 되돌릴 수 없다.</p>
        </div>
        <p className="pv-h3">남은 일</p>
        <p>
          <span className="pv-box is-on" aria-hidden="true" />
          휴지통 비우기 확인
        </p>
        <p>
          <span className="pv-box" aria-hidden="true" />
          설정 창 시안 고르기
        </p>
      </div>
    </section>
  );
}
