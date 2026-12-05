import { useState, type CSSProperties } from "react";
import { REPO_NAME } from "./GithubFlow";

/** 무대의 장면: 소개 · 연동(저장소) · 꾸미기 · 완료. */
export type SceneName = "note" | "repo" | "themes" | "ready";

interface Props {
  /** 지금 장(0~3). 가지의 잎은 `at + 1`장이다. */
  at: number;
  scene: SceneName;
  /** 저장소를 준비하는 중: 저장소 장면의 점이 계속 건너간다. */
  busy: boolean;
  /** 연결에 실패했다: 저장소 장면이 들어오거나 점이 건너가지 않고 다 펼쳐진 모습으로 멈춰 있다. */
  still: boolean;
  /** 옮겨 적을 코드. 있으면 장면 대신 무대 가운데에 크게 놓이고, 누르면 `onCopy`. */
  code?: string;
  onCopy: (code: string) => void;
}

/**
 * 첫 실행 안내의 무대(design.md): 장마다 장면 하나와 오른쪽 위의 가지. 장식이라 읽히지 않고 포커스가 가는 요소가 없다.
 * 장면은 이름을 `key`로 둬서 같은 장면이 이어지면 다시 만들어지지 않는다(들어오는 움직임이 되풀이되지 않는다).
 * 멈춘 장면은 따로 만든다: 같은 요소에서 멈춤을 풀면 들어오는 움직임이 처음부터 다시 돈다.
 * 가지의 새 잎은 앞으로 넘겨 온 장에서만 펴진다. `뒤로`면 잎이 움직임 없이 한 장 준다.
 */
export function OnboardingStage({ at, scene, busy, still, code, onCopy }: Props) {
  // 직전 장과 비교해 앞으로 왔는지 기억한다. 같은 장 안에서 다시 그려져도 값이 그대로라 잎의 움직임이 처음부터 되풀이되지 않는다.
  const [shown, setShown] = useState({ at, grew: true });
  if (shown.at !== at) setShown({ at, grew: at > shown.at });
  return (
    <div className="ob-stage" aria-hidden="true">
      <Branch leaves={at + 1} grew={shown.grew} />
      {code !== undefined ? (
        <div className="ob-stage-code" key="code">
          {/* 보이는 코드다. 화면 낭독기는 글 기둥의 숨은 코드를, 키보드는 `코드 복사` 버튼을 쓴다 */}
          <p className="ob-code ob-in" title="눌러서 복사" onClick={() => onCopy(code)}>
            {code}
          </p>
        </div>
      ) : (
        <div className={still ? "ob-scene is-still" : "ob-scene"} key={still ? `${scene}/still` : scene}>
          {scene === "note" && <NoteScene />}
          {scene === "repo" && <RepoScene busy={busy} />}
          {scene === "themes" && <ThemesScene />}
          {scene === "ready" && <ReadyScene />}
        </div>
      )}
    </div>
  );
}

/** CSS 변수(`--i` 차례, `--w` 너비 등)를 style로. */
function vars(values: Record<string, string | number>): CSSProperties {
  return values as CSSProperties;
}

// 잎: 밑동 (0,0)에서 끝 (52,0)으로 누운 모양. 바깥 묶음이 자리와 돌림을, 안쪽 묶음(.ob-leaf)이 밑동에서 펴지고 흔들리는 것을 맡는다.
const LEAF = "M0 0C10-18 34-16 52 0C34 16 10 18 0 0Z";
const RIBS = "M14 0l7-8M14 0l7 8M26 0l6-7M26 0l6 7";

interface LeafProps {
  x: number;
  y: number;
  rotate: number;
  scale: number;
  className: string;
  ribClassName: string;
  isNew: boolean;
  i: number;
  /** 잎자루가 밑동 밖으로 나온 길이(음수면 나온다). */
  stem: number;
}

function Leaf({ x, y, rotate, scale, className, ribClassName, isNew, i, stem }: LeafProps) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rotate})`}>
      <g className={isNew ? "ob-leaf is-new" : "ob-leaf"} style={vars({ "--i": i })}>
        <path className={className} transform={`scale(${scale})`} d={LEAF} />
        <path
          className={ribClassName}
          transform={`scale(${scale})`}
          d={`M${stem} 0H40${RIBS}`}
          vectorEffect="non-scaling-stroke"
        />
      </g>
    </g>
  );
}

/** 가지의 잎 넉 장: [x, y, 돌림, 크기]. n번째 장에서 앞의 n장이 보인다. */
const BRANCH_LEAVES = [
  [168, 92, 132, 1.7],
  [226, 50, 96, 1.35],
  [262, 34, 214, 1.0],
  [296, 24, 74, 1.8],
] as const;

/** 무대 오른쪽 위의 가지. 지금 장의 잎(마지막 잎)만 옅은 강조 바탕이고, `grew`면 밑동에서 펴진다. */
function Branch({ leaves, grew }: { leaves: number; grew: boolean }) {
  return (
    <svg className="ob-branch" viewBox="0 0 336 232" focusable="false">
      <path className="stem" d="M340 14C300 18 222 34 168 92" />
      {BRANCH_LEAVES.slice(0, leaves).map(([x, y, rotate, scale], i) => {
        const current = i === leaves - 1;
        return (
          <g key={i} className={current ? "is-current" : undefined}>
            <Leaf
              x={x}
              y={y}
              rotate={rotate}
              scale={scale}
              className="leaf"
              ribClassName="rib"
              isNew={current && grew}
              i={current ? 2 : i}
              stem={2}
            />
          </g>
        );
      })}
    </svg>
  );
}

function Bar({ w, className }: { w: number; className?: string }) {
  return <span className={className ? `mini-bar ${className}` : "mini-bar"} style={vars({ "--w": `${w}%` })} />;
}

function Row({ w, i, className, strong }: { w: number; i: number; className?: string; strong?: boolean }) {
  return (
    <span className={className ? `mini-row ob-in ${className}` : "mini-row ob-in"} style={vars({ "--i": i })}>
      <Bar w={w} className={strong ? "mini-bar--strong" : "mini-bar--text"} />
    </span>
  );
}

/** 작은 노트 창: 왼쪽 목록, 오른쪽 글, 아래 상태 막대. `typed`면 제목이 한 글자씩 찍히고 앞의 `#`이 사라진다. */
function MiniApp({ heading, typed }: { heading: string; typed: boolean }) {
  const first = typed ? 17 : 4;
  return (
    <div className="mini mini-app ob-in" style={vars({ "--i": 0 })}>
      <div className="mini-side">
        <span className="mini-new" />
        <Row w={52} i={2} strong />
        <Row w={74} i={3} className="mini-row--sub is-selected" />
        <Row w={58} i={4} className="mini-row--sub" />
        <Row w={40} i={5} strong />
        <Row w={66} i={6} className="mini-row--sub" />
      </div>
      <div className="mini-page">
        <p className="mini-h">
          {typed ? (
            <>
              <span className="mini-mark">#</span>
              <span className="mini-type">{heading}</span>
            </>
          ) : (
            heading
          )}
        </p>
        {[96, 88, 60, 92, 46].map((w, k) => (
          <span key={k} className="ob-in" style={vars({ "--i": first + k })}>
            <Bar w={w} className="mini-bar--text" />
          </span>
        ))}
      </div>
      <div className="mini-status" />
    </div>
  );
}

/** 노트 창 오른쪽 아래 모서리의 선 그림 잎. */
function CornerLeaf() {
  return (
    <svg className="ob-scene-leaf" viewBox="0 0 72 72" focusable="false">
      <Leaf
        x={10}
        y={62}
        rotate={-48}
        scale={1.15}
        className="ob-art-line ob-art-line--thin ob-art-soft"
        ribClassName="ob-art-line ob-art-line--thin"
        isNew
        i={8}
        stem={-8}
      />
    </svg>
  );
}

function NoteScene() {
  return (
    <>
      <MiniApp heading="오늘 배운 것" typed />
      <CornerLeaf />
    </>
  );
}

function Sheet({ x, y, r, i }: { x: number; y: number; r: number; i: number }) {
  return (
    <div className="mini mini-sheet ob-in" style={vars({ "--i": i, "--r": `${r}deg`, left: `${x}px`, top: `${y}px` })}>
      <Bar w={46} className="mini-bar--strong" />
      <Bar w={100} />
      <Bar w={84} />
      <Bar w={92} />
      <Bar w={58} />
    </div>
  );
}

function LockIcon() {
  return (
    <svg viewBox="0 0 12 12" focusable="false">
      <rect x="2" y="5.25" width="8" height="5.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M4 5V3.75a2 2 0 0 1 4 0V5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** 노트 석 장 → 점선 화살표 → 비공개 저장소. 점 셋이 한 번 건너간다(`busy`면 계속). */
function RepoScene({ busy }: { busy: boolean }) {
  return (
    <>
      <Sheet x={30} y={52} r={-8} i={0} />
      <Sheet x={44} y={44} r={-2} i={1} />
      <Sheet x={58} y={36} r={5} i={2} />
      <svg
        className={busy ? "ob-flow ob-in is-busy" : "ob-flow ob-in"}
        style={vars({ "--i": 4 })}
        viewBox="0 0 76 16"
        focusable="false"
      >
        <path className="ob-art-line--dash" fill="none" d="M2 8h60" />
        <path className="ob-art-line ob-art-line--thin" d="M62 2l8 6-8 6" />
        {[0, 1, 2].map((i) => (
          <circle key={i} cx="4" cy="8" r="3" style={vars({ "--i": i })} />
        ))}
      </svg>
      <div className="mini mini-repo ob-in" style={vars({ "--i": 3 })}>
        <div className="mini-repo-head">
          <span className="mini-repo-name">
            <LockIcon />
            {REPO_NAME}
          </span>
          <span className="mini-tag">비공개</span>
        </div>
        <div className="mini-commits">
          {[78, 92, 64].map((w, k) => (
            <span key={k} className="mini-commit ob-in" style={vars({ "--i": 12 + k * 2 })}>
              <Bar w={w} className="mini-bar--text" />
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

/** 같은 글 카드가 테마마다(`data-theme`가 그 안의 토큰을 바꾼다). */
function ThemeCard({ theme, x, r, from, i, z }: { theme: string; x: number; r: number; from: number; i: number; z: number }) {
  return (
    <div
      className="mini mini-theme"
      data-theme={theme}
      style={vars({ "--i": i, "--r": `${r}deg`, "--from": `${from}px`, left: `${x}px`, zIndex: z })}
    >
      <div className="mini-chips">
        <span />
        <span />
        <span />
      </div>
      <p className="mini-theme-h">가나다 Aa</p>
      <Bar w={100} className="mini-bar--text" />
      <Bar w={84} className="mini-bar--text" />
      <span className="mini-link" />
      <Bar w={68} className="mini-bar--text" />
    </div>
  );
}

function ThemesScene() {
  return (
    <>
      <ThemeCard theme="sand" x={34} r={-9} from={106} i={1} z={0} />
      <ThemeCard theme="ink" x={246} r={9} from={-106} i={2} z={0} />
      <ThemeCard theme="light" x={140} r={0} from={0} i={0} z={1} />
    </>
  );
}

/** 노트 창 + 모서리의 체크 동그라미(설정의 `연결됨`과 같은 모양). */
function ReadyScene() {
  return (
    <>
      <MiniApp heading="시작하기" typed={false} />
      <CornerLeaf />
      <svg className="ob-check" viewBox="0 0 48 48" focusable="false">
        <circle className="ob-art-line ob-art-line--thin ob-art-soft" cx="24" cy="24" r="20" />
        <path className="ob-art-line ob-draw" pathLength={1} d="M15 25l6 6 12-13" />
      </svg>
    </>
  );
}
