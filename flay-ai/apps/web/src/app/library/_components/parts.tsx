"use client";

import { useEffect, useMemo, useState } from "react";
import * as action from "../_lib/action";
import { addToBasket, removeFromBasket } from "../_lib/basket";
import { coverUrl } from "../_lib/client";
import { dominantColors, type Rgb } from "../_lib/dominantColors";
import { formatDate, isBlank, prettySize, randomInt, toInchBody } from "../_lib/format";
import { useTags } from "../_lib/hooks";
import { playInLayer } from "../_lib/layer";
import {
  popupActress,
  popupCover,
  popupFlay,
  popupFlayJson,
  popupStudio,
  search,
} from "../_lib/popup";
import { getFlayCountOfActress, getHistories, getScore } from "../_lib/query";
import type { Actress, Flay, Tag } from "../_lib/types";
import {
  BasketIcon,
  FavoriteIcon,
  FolderIcon,
  JsonIcon,
  NewWindowIcon,
  PlayBadgeIcon,
  RankIcon,
  TorrentIcon,
} from "./icons";
import styles from "./parts.module.css";

/*
 * 작품 정보를 이루는 조각들. 작품 화면(FlayPage)·카드(FlayCard)·영상 위 정보가 함께 쓴다.
 * - `compact` 는 카드처럼 좁은 자리에서 핵심만 보이는 모양이다.
 * - 바깥 화면은 `[data-part="cover"]` 처럼 `data-part` 로 크기를 조절한다.
 * - 값을 바꾸면 서버가 알림을 보내고, 그 알림으로 작품을 다시 불러와 화면이 바뀐다.
 */

interface PartProps {
  flay: Flay;
  /** 좁은 자리에서 핵심만 보인다 */
  compact?: boolean;
}

/** 조각을 감싸는 상자 — 보관 작품은 흐리게 보인다 */
function Part({
  name,
  flay,
  className,
  ...props
}: { name: string; flay: Flay; className: string } & React.ComponentProps<"div">) {
  return (
    <div
      data-part={name}
      data-archive={flay.archive || undefined}
      className={`${styles.part} ${className}`}
      {...props}
    />
  );
}

/** 제작사 — 누르면 제작사 창 */
export function StudioPart({ flay }: PartProps) {
  return (
    <Part name="studio" flay={flay} className={styles.center}>
      <button type="button" onClick={() => popupStudio(flay.studio)}>
        {flay.studio}
      </button>
    </Part>
  );
}

/** 품번 — 누르면 바깥 사이트에서 찾는다. 마우스를 올리면 원본 데이터·바구니 버튼이 나온다 */
export function OpusPart({ flay, compact }: PartProps) {
  return (
    <Part name="opus" flay={flay} className={styles.opus}>
      {!compact && (
        <button type="button" title="원본 데이터 보기" onClick={() => popupFlayJson(flay.opus)}>
          <JsonIcon />
        </button>
      )}
      <button type="button" onClick={() => search.avdbs(flay.opus)}>
        {flay.opus}
      </button>
      {!compact && (
        <button type="button" title="바구니에 담기" onClick={() => addToBasket(flay.opus)}>
          <BasketIcon />
        </button>
      )}
    </Part>
  );
}

/** 제목 — 누르면 작품 창. `link` 가 false 면 글자만 */
export function TitlePart({ flay, link = true }: PartProps & { link?: boolean }) {
  return (
    <Part name="title" flay={flay} className={styles.title}>
      {link ? (
        <button type="button" title={flay.title} onClick={() => popupFlay(flay.opus)}>
          {flay.title}
        </button>
      ) : (
        <span title={flay.title}>{flay.title}</span>
      )}
    </Part>
  );
}

/** 메모 — 누르면 고칠 수 있고 Enter 로 저장한다. 앞의 あ 는 원제를 번역 사이트에서 연다 */
export function CommentPart({ flay, compact }: PartProps) {
  const { opus, video } = flay;
  const [editing, setEditing] = useState<string | null>(null);

  const translate = () => {
    const text = `${video.title}\n\n${video.desc}`;
    search.papago(text);
    search.deepl(text);
  };
  const save = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    action.run(action.setComment(opus, e.currentTarget.value).then(() => setEditing(null)));
  };

  return (
    <Part name="comment" flay={flay} className={styles.center}>
      {!compact && !isBlank(video.title) && (
        <button type="button" title="번역 보기" className={styles.translate} onClick={translate}>
          あ
        </button>
      )}
      <button
        type="button"
        title={video.comment}
        data-empty={isBlank(video.comment) || undefined}
        onClick={() => setEditing(editing === opus ? null : opus)}
      >
        {isBlank(video.comment) ? "Comment" : video.comment}
      </button>
      {editing === opus && (
        <input
          key={opus}
          type="text"
          autoFocus
          placeholder="Comment"
          defaultValue={video.comment}
          onKeyDown={save}
          onKeyUp={(e) => e.stopPropagation()}
        />
      )}
    </Part>
  );
}

const COLOR_COUNT = 5;

/** 커버 — 누르면 자르지 않고 전체를 보인다. 오른쪽 위 버튼은 커버 창 */
export function CoverPart({ flay, compact }: PartProps) {
  const { opus } = flay;
  const [contain, setContain] = useState(false);
  const [loaded, setLoaded] = useState<{ opus: string; colors: Rgb[]; pick: number } | null>(null);
  const ready = loaded?.opus === opus ? loaded : null;
  const tint = ready?.colors[ready.pick];

  const onLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const colors = compact ? [] : dominantColors(e.currentTarget, COLOR_COUNT);
    setLoaded({ opus, colors, pick: randomInt(0, Math.max(colors.length, 1)) });
  };

  return (
    <Part
      name="cover"
      flay={flay}
      className={styles.cover}
      data-video-anchor={compact ? undefined : ""}
      data-compact={compact || undefined}
      data-contain={contain || undefined}
      data-ready={ready ? "" : undefined}
      style={{ backgroundColor: tint && `rgba(${tint.join(",")},0.5)` }}
      onClick={() => setContain(!contain)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- 라이브러리 서버의 원본 커버를 그대로 쓴다 */}
      <img crossOrigin="anonymous" src={coverUrl(opus)} alt="" onLoad={onLoad} />
      {!compact && (
        <>
          <div className={styles.colors} aria-hidden>
            {Array.from({ length: COLOR_COUNT }, (_, i) => {
              const rgb = ready?.colors[i];
              return <span key={i} style={{ backgroundColor: rgb && `rgb(${rgb.join(",")})` }} />;
            })}
          </div>
          <button
            type="button"
            title="커버 창 열기"
            onClick={(e) => {
              e.stopPropagation();
              popupCover(opus);
            }}
          >
            <NewWindowIcon />
          </button>
        </>
      )}
    </Part>
  );
}

/** 배우의 작품 수 */
function FlayCount({ name }: { name: string }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    getFlayCountOfActress(name, abort.signal)
      .then(setCount)
      .catch((error) => {
        if (!abort.signal.aborted) console.error(error);
      });
    return () => abort.abort();
  }, [name]);
  return (
    <span className={styles.count}>
      {count !== null && (
        <>
          {count}
          <small>f</small>
        </>
      )}
    </span>
  );
}

/** 배우 한 명 — 즐겨찾기, 이름(누르면 배우 창), 작품을 찍을 때와 지금의 나이, 몸 치수 */
function ActressRow({ flay, actress, compact }: PartProps & { actress: Actress }) {
  const { name, localName, favorite, birth, body, height, debut, comment } = actress;
  const thisYear = new Date().getFullYear();
  const releaseYear = Number(flay.release.slice(0, 4));
  const birthYear = Number(birth.slice(0, 4));

  return (
    <div className={styles.actressRow}>
      <button
        type="button"
        className={styles.favorite}
        aria-pressed={favorite}
        title={favorite ? "즐겨찾기에서 빼기" : "즐겨찾기"}
        onClick={() => action.run(action.setFavorite(name, !favorite))}
      >
        <FavoriteIcon />
      </button>
      <button
        type="button"
        className={styles.name}
        title={comment ? `${name} - ${comment}` : name}
        onClick={() => popupActress(name)}
      >
        {name}
      </button>
      {!compact && (
        <>
          <button type="button" title="새 작품 찾기" onClick={() => search.nonojav(localName)}>
            {localName}
          </button>
          <FlayCount key={name} name={name} />
          <span className={styles.age} title={birth}>
            {birth && (
              <>
                {releaseYear - birthYear + 1}
                <small>{releaseYear !== thisYear && `/${thisYear - birthYear + 1}`}y</small>
              </>
            )}
          </span>
          <span className={styles.body} title={body}>
            {toInchBody(body)}
          </span>
          <span className={styles.height}>
            {height > 0 && (
              <>
                {height}
                <small>cm</small>
              </>
            )}
          </span>
          <span className={styles.debut}>
            {debut > 0 && (
              <>
                {debut}
                <small>d</small>
              </>
            )}
          </span>
        </>
      )}
    </div>
  );
}

/** 출연 배우들 */
export function ActressPart({ flay, actress, compact }: PartProps & { actress: Actress[] }) {
  return (
    <Part name="actress" flay={flay} className={styles.actress}>
      {actress
        .filter((a) => !isBlank(a.name))
        .map((a) => (
          <ActressRow key={a.name} flay={flay} actress={a} compact={compact} />
        ))}
    </Part>
  );
}

/** 발매일과 고친 날·연 날·재생한 날·최근 shot 날 */
export function ReleasePart({ flay, compact }: PartProps) {
  const { video, lastModified, release } = flay;
  const dates: [string, number][] = [
    ["mod", lastModified],
    ["access", video.lastAccess],
    ["play", video.lastPlay],
    ["shot", video.likes.at(-1) ?? -1],
  ];
  return (
    <Part name="release" flay={flay} className={styles.release}>
      <span>{release}</span>
      {!compact &&
        dates.map(([label, time]) => (
          <span key={label} className={styles.date}>
            <sub>{label}</sub> {formatDate(time, "yy/MM/dd")}
          </span>
        ))}
    </Part>
  );
}

const RANKS: [number, string][] = [
  [-1, "별로"],
  [0, "아직 안 매김"],
  [1, "아쉽다"],
  [2, "그럭저럭"],
  [3, "괜찮다"],
  [4, "좋다"],
  [5, "최고"],
];

/** 작품 점수 */
function Score({ opus }: { opus: string }) {
  const [score, setScore] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    getScore(opus, abort.signal)
      .then(setScore)
      .catch((error) => {
        if (!abort.signal.aborted) console.error(error);
      });
    return () => abort.abort();
  }, [opus]);
  return (
    <span className={styles.score} data-empty={score === 0 || undefined}>
      Score <i>{score}</i>
    </span>
  );
}

/** 등급·shot·재생 수·점수. shot 과 재생 수에 마우스를 올리면 날짜 목록이 나온다 */
export function RankPart({ flay, compact }: PartProps) {
  const { opus, video, archive } = flay;
  const [plays, setPlays] = useState<{ opus: string; text: string } | null>(null);
  const likes = video.likes.length;

  const loadPlays = () => {
    getHistories(opus)
      .then((list) => {
        const dates = list.filter((h) => h.action === "PLAY").map((h) => h.date.slice(0, 16));
        setPlays({ opus, text: dates.join("\n") });
      })
      .catch(console.error);
  };

  return (
    <Part name="rank" flay={flay} className={styles.rank}>
      {compact ? (
        <span data-empty={video.rank < 1 || undefined}>
          {video.rank}
          <small>R</small>
        </span>
      ) : (
        <div role="radiogroup" aria-label="등급" className={styles.ranks}>
          {RANKS.map(([rank, label]) => (
            <button
              key={rank}
              type="button"
              role="radio"
              title={label}
              data-rank={rank}
              aria-checked={rank === video.rank}
              onClick={() => action.run(action.setRank(opus, rank))}
            >
              <RankIcon rank={rank} />
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        data-empty={likes === 0 || undefined}
        title={video.likes
          .toReversed()
          .map((time) => formatDate(time, "yyyy-MM-dd HH:mm"))
          .join("\n")}
        onClick={() => action.run(action.setLike(opus))}
      >
        Shot <i>{likes}</i>
      </button>
      <span
        className={styles.plays}
        data-empty={video.play === 0 || undefined}
        title={plays?.opus === opus ? plays.text : undefined}
        onMouseEnter={video.play > 0 ? loadPlays : undefined}
      >
        Play <i>{video.play}</i>
      </span>
      {!compact && !archive && <Score key={opus} opus={opus} />}
    </Part>
  );
}

const NAME_FIELDS = ["studio", "opus", "title", "actress", "release"] as const;

/** 파일 이름을 이루는 값들을 고쳐 파일 이름을 바꾸는 줄 */
function RenameForm({ flay }: { flay: Flay }) {
  const values = { ...flay, actress: flay.actressList.join(", ") };
  const submit = (form: FormData) => {
    const get = (name: string) => String(form.get(name) ?? "").trim();
    const actressList = get("actress")
      .split(",")
      .map((name) => name.trim());
    const name = {
      studio: get("studio"),
      opus: get("opus"),
      title: get("title"),
      actressList,
      release: get("release"),
    };
    action.run(action.renameFlay(flay.opus, name));
  };
  return (
    <form
      className={styles.rename}
      onSubmit={(e) => {
        e.preventDefault();
        submit(new FormData(e.currentTarget));
      }}
      onKeyUp={(e) => e.stopPropagation()}
    >
      {NAME_FIELDS.map((name) => (
        <input
          key={name}
          type="text"
          name={name}
          placeholder={name}
          spellCheck={false}
          defaultValue={values[name]}
        />
      ))}
      <button type="submit" title="파일 이름 바꾸기">
        Rename
      </button>
    </form>
  );
}

/** 재생·자막·크기·파일 목록 */
export function FilesPart({ flay, compact }: PartProps) {
  const { opus, files, length, archive } = flay;
  const [open, setOpen] = useState(false);
  const [size, unit] = prettySize(length);

  const play = () => {
    if (files.movie.length === 0) return search.torrentFile(opus);
    action.run(action.playMovie(opus).then(() => removeFromBasket(opus)));
  };
  const subtitles = () => {
    if (files.subtitles.length === 0) return search.subtitlecat(opus);
    action.run(action.editSubtitles(opus));
  };

  return (
    <Part name="files" flay={flay} className={styles.files}>
      <div className={styles.fileInfo}>
        {!archive && (
          <button type="button" title="화면에서 재생" onClick={() => playInLayer(opus)}>
            <PlayBadgeIcon />
          </button>
        )}
        <button type="button" data-empty={files.movie.length === 0 || undefined} onClick={play}>
          Movie <i>{files.movie.length}</i>
        </button>
        <button
          type="button"
          data-kind="sub"
          data-empty={files.subtitles.length === 0 || undefined}
          onClick={subtitles}
        >
          Sub <i>{files.subtitles.length}</i>
        </button>
        {!compact && (
          <>
            <span className={styles.size}>
              {size}
              <small>{unit}</small>
            </span>
            <button type="button" title="파일 목록" onClick={() => setOpen(!open)}>
              <FolderIcon />
            </button>
            <button
              type="button"
              title="토렌트 찾기"
              className={styles.torrent}
              onClick={() => search.ijav(opus)}
            >
              <TorrentIcon />
            </button>
          </>
        )}
      </div>
      {open && !compact && (
        <div className={styles.fileList}>
          <ol>
            {[...files.cover, ...files.movie, ...files.subtitles].map((path) => (
              <li key={path}>
                <button
                  type="button"
                  title="폴더 열기"
                  onClick={() => action.run(action.openFolder(path))}
                >
                  {path}
                </button>
              </li>
            ))}
          </ol>
          <RenameForm key={opus} flay={flay} />
        </div>
      )}
    </Part>
  );
}

/** 태그 하나 — 누르면 붙이거나 뗀다. `candidate` 는 제목·메모에 관련 낱말이 있는 태그 */
function TagButton({
  opus,
  tag,
  on,
  candidate,
}: {
  opus: string;
  tag: Tag;
  on: boolean;
  candidate?: boolean;
}) {
  return (
    <button
      type="button"
      title={tag.description}
      aria-pressed={on}
      data-candidate={candidate || undefined}
      onClick={() => action.run(action.toggleTag(opus, tag.id, !on))}
    >
      {tag.name}
    </button>
  );
}

/** 그룹별 태그 전체에서 붙은 태그를 켜서 보인다 */
function AllTags({ flay }: { flay: Flay }) {
  const { groups, tags } = useTags();
  const text = flay.title + flay.video.comment;
  const on = new Set(flay.video.tags.map((t) => t.id));
  const byGroup = useMemo(() => {
    const known = new Set(groups.map((g) => g.id));
    return Map.groupBy(tags, (t) => (known.has(t.group) ? t.group : "etc"));
  }, [groups, tags]);
  const isCandidate = (tag: Tag) =>
    [tag.name, ...tag.description.split(",")]
      .map((word) => word.trim())
      .some((word) => word !== "" && text.includes(word));

  return groups.map((group) => (
    <div key={group.id} title={`${group.name} ${group.desc}`}>
      {byGroup.get(group.id)?.map((tag) => (
        <TagButton
          key={tag.id}
          opus={flay.opus}
          tag={tag}
          on={on.has(tag.id)}
          candidate={isCandidate(tag)}
        />
      ))}
    </div>
  ));
}

/** 태그 — `compact` 면 붙은 태그만 보인다 */
export function TagPart({ flay, compact }: PartProps) {
  return (
    <Part
      name="tag"
      flay={flay}
      className={styles.tags}
      data-compact={compact || undefined}
      data-nowheel
    >
      {compact ? (
        flay.video.tags
          .filter((tag) => tag.group !== "grade")
          .map((tag) => <TagButton key={tag.id} opus={flay.opus} tag={tag} on />)
      ) : (
        <AllTags flay={flay} />
      )}
    </Part>
  );
}
