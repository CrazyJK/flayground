import { coverUrl } from "../../_lib/client";
import { popupFlay } from "../../_lib/popup";
import type { Flay } from "../../_lib/types";
import styles from "./statistics.module.css";

interface Choice {
  key: string;
  name: string;
  /** 좋아요 수 합계 */
  likes: number;
  /** 작품 수 */
  count: number;
  /** 지금 보이는 작품에 없어 고를 수 없는지 */
  disabled: boolean;
}

interface ShotData {
  /** 고른 것에 모두 맞는 작품. 좋아요가 많은 순 */
  shown: Flay[];
  studios: Choice[];
  actresses: Choice[];
  years: Choice[];
}

/** 작품에 붙는 고를 거리의 이름표 */
const keysOf = ({ studio, actressList, release }: Flay) => [
  `studio:${studio}`,
  ...actressList.map((name) => `actress:${name}`),
  `year:${release.slice(0, 4)}`,
];

/**
 * 좋아요가 있는 보유 작품과, 그 작품을 거를 제작사·배우·발매한 해를 모은다.
 * @param list 발매일 순 작품들
 * @param checked 고른 이름표들
 */
export function shotFilter(list: Flay[], checked: string[]): ShotData {
  const shots = list.filter((flay) => !flay.archive && flay.video.likes.length > 0);
  const shown = shots
    .filter((flay) => {
      const keys = keysOf(flay);
      return checked.every((key) => keys.includes(key));
    })
    .sort((a, b) => b.video.likes.length - a.video.likes.length);
  const available = new Set(shown.flatMap(keysOf));

  const choices = new Map<string, Choice>();
  for (const flay of shots) {
    for (const key of keysOf(flay)) {
      const name = key.slice(key.indexOf(":") + 1);
      const choice = choices.get(key) ?? {
        key,
        name,
        likes: 0,
        count: 0,
        disabled: !available.has(key),
      };
      choice.likes += flay.video.likes.length;
      choice.count += 1;
      choices.set(key, choice);
    }
  }
  const pick = (kind: string) => [...choices.values()].filter(({ key }) => key.startsWith(kind));
  const byCount = (a: Choice, b: Choice) => b.count - a.count;
  return {
    shown,
    studios: pick("studio:").sort(byCount),
    actresses: pick("actress:").sort(byCount),
    years: pick("year:"),
  };
}

/**
 * 좋아요가 있는 작품의 커버. 양옆의 이름을 고르면 모두 맞는 작품만 남는다.
 * @param checked 고른 이름표들
 * @param onCheck 고른 것이 바뀔 때
 */
export default function ShotFlay({
  shown,
  studios,
  actresses,
  years,
  checked,
  onCheck,
}: ShotData & { checked: string[]; onCheck: (checked: string[]) => void }) {
  const renderChoices = (items: Choice[]) => (
    <ul className={styles.choices}>
      {items.map(({ key, name, likes, count, disabled }) => (
        <li key={key}>
          <input
            type="checkbox"
            id={key}
            checked={checked.includes(key)}
            disabled={disabled}
            onChange={(e) =>
              onCheck(e.target.checked ? [...checked, key] : checked.filter((k) => k !== key))
            }
          />
          <label htmlFor={key}>
            <span>{name}</span>
            <span>{likes}</span>
            <span>{count}</span>
          </label>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="grid grid-cols-[13rem_1fr_13rem]">
      <div>
        {renderChoices(studios)}
        {renderChoices(years)}
      </div>
      <ol className={styles.shots}>
        {shown.map(({ opus, title, actressList, video }) => (
          <li key={opus}>
            {/* eslint-disable-next-line @next/next/no-img-element -- 라이브러리 서버의 원본 그림 */}
            <img src={coverUrl(opus)} alt="" loading="lazy" />
            <span>{video.likes.length}</span>
            <span>{actressList.join(", ")}</span>
            <button type="button" onClick={() => popupFlay(opus)}>
              {title}
            </button>
          </li>
        ))}
      </ol>
      <div>{renderChoices(actresses)}</div>
    </div>
  );
}
