"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { NextIcon, PauseIcon, VolumeIcon } from "../../_components/controlIcons";
import FlayArticle from "../../_components/FlayArticle";
import { BasketIcon } from "../../_components/icons";
import VideoPlayer from "../../_components/VideoPlayer";
import { addToBasket } from "../../_lib/basket";
import { randomInt, toTime } from "../../_lib/format";
import { useFullyFlay } from "../../_lib/hooks";
import { notify } from "../../_lib/notify";
import { getOpusList } from "../../_lib/query";
import { readStored, writeStored } from "../../_lib/storage";
import { isAborted, type VideoController } from "../../_lib/videoController";
import styles from "./flay-play.module.css";

/** 한 작품을 재생하는 시간(초) */
const MIN_SECONDS = 2 * 60;
const MAX_SECONDS = 5 * 60;
/** 재생하지 못했을 때 다음 작품으로 넘어가기까지(초) */
const RETRY_SECONDS = 10;
const DEFAULT_VOLUME = 10;

/** 기억해 두는 켬·끔 */
function useStoredFlag(key: string) {
  const [on, setOn] = useState(() => readStored(key, false));
  const change = (value: boolean) => {
    setOn(value);
    writeStored(key, value);
  };
  return [on, change] as const;
}

/** 켜고 끄는 글자·아이콘 */
function Toggle({
  id,
  title,
  checked,
  onChange,
  children,
}: {
  id: string;
  title: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <div>
      <input
        type="checkbox"
        id={id}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <label htmlFor={id} title={title}>
        {children}
      </label>
    </div>
  );
}

/** 아무 작품이나 2~5분씩 이어서 재생하는 화면 */
export default function FlayPlayView() {
  const player = useRef<VideoController>(null);
  /** 아직 재생하지 않은 품번. 다 재생하면 다시 불러온다 */
  const rest = useRef<string[]>([]);
  /** 값이 바뀔 때마다 다음 작품을 재생한다 */
  const [turn, setTurn] = useState(0);
  const [opus, setOpus] = useState<string | null>(null);
  const { data } = useFullyFlay(opus);

  const [seconds, setSeconds] = useState(MAX_SECONDS);
  const [counting, setCounting] = useState(true);
  const [paused, setPaused] = useState(false);
  const [controls, setControls] = useStoredFlag("flay-play-video-control");
  const [info, setInfo] = useStoredFlag("flay-play-video-info");
  const [poster, setPoster] = useStoredFlag("flay-play-video-poster");
  const [volume, setVolume] = useState(() => readStored("flay-play-video-volume", DEFAULT_VOLUME));

  const changeVolume = (percent: number) => {
    const next = Math.min(Math.max(Math.round(percent), 0), 100);
    setVolume(next);
    writeStored("flay-play-video-volume", next);
  };
  const playNext = () => {
    // 불러오는 동안 남은 시간이 다 되어 또 넘어가지 않게 가장 긴 시간에서 시작한다
    setSeconds(MAX_SECONDS);
    setTurn(turn + 1);
  };

  useEffect(() => {
    const controller = player.current;
    if (!controller) return;
    let live = true;
    const start = async () => {
      if (rest.current.length === 0) {
        const list = await getOpusList({});
        if (!live) return;
        rest.current = list;
      }
      const [picked] = rest.current.splice(randomInt(0, rest.current.length), 1);
      if (!picked) throw new Error("재생할 작품이 없습니다");
      setOpus(picked);
      await controller.load(picked);
      const from = await controller.playFromLastOrRandom(MAX_SECONDS);
      if (!live) return;
      const left = Math.min(controller.video.duration - from, MAX_SECONDS);
      setSeconds(randomInt(MIN_SECONDS, left));
      setCounting(true);
    };
    start().catch((error) => {
      if (!live || isAborted(error)) return;
      console.error(error);
      setSeconds(RETRY_SECONDS);
      notify(`재생 실패: ${error.message}. ${RETRY_SECONDS}초 뒤 다른 작품을 재생합니다`, true);
    });
    return () => {
      live = false;
    };
  }, [turn]);

  const tick = useEffectEvent(() => {
    if (!counting) return;
    if (seconds <= 1) playNext();
    else setSeconds(seconds - 1);
  });
  useEffect(() => {
    const timer = setInterval(() => tick(), 1000);
    return () => clearInterval(timer);
  }, []);

  const togglePause = (pause: boolean) => {
    if (pause) player.current?.pause();
    else player.current?.play().catch(console.error);
  };

  return (
    <main>
      <header className={styles.header}>
        {data && <FlayArticle flay={data.flay} mode="card" />}
      </header>
      <section className={styles.stage}>
        <VideoPlayer
          ref={player}
          data={info ? data : null}
          poster={poster}
          controls={controls}
          volume={volume / 100}
          onVolumeChange={(value) => changeVolume(value * 100)}
          onPlayChange={(playing) => setPaused(!playing)}
          className={styles.player}
        />
      </section>
      <footer className={styles.footer}>
        <div className={styles.panel}>
          <Toggle id="controls" title="재생 막대 보이기" checked={controls} onChange={setControls}>
            controls
          </Toggle>
          <Toggle id="info" title="작품 정보 보이기" checked={info} onChange={setInfo}>
            info
          </Toggle>
          <Toggle id="poster" title="정보와 함께 커버 보이기" checked={poster} onChange={setPoster}>
            poster
          </Toggle>
          <Toggle
            id="counting"
            title="시간이 다 되면 다음 작품으로"
            checked={counting}
            onChange={setCounting}
          >
            {toTime(seconds)}
          </Toggle>
          <div>
            <button type="button" title="다음 작품" onClick={playNext}>
              <NextIcon />
            </button>
          </div>
          <Toggle id="paused" title="일시정지" checked={paused} onChange={togglePause}>
            <PauseIcon />
          </Toggle>
          <div>
            <label htmlFor="volume" title="소리 크기">
              <VolumeIcon />
            </label>
            <input
              type="number"
              id="volume"
              min={0}
              max={100}
              step={5}
              value={volume}
              onChange={(e) => changeVolume(Number(e.target.value))}
            />
          </div>
          <div>
            <button
              type="button"
              title="바구니에 담기"
              disabled={!opus}
              onClick={() => opus && addToBasket(opus)}
            >
              <BasketIcon />
            </button>
          </div>
        </div>
        <div className={styles.progress}>
          <div style={{ width: `${(seconds / MAX_SECONDS) * 100}%` }} />
        </div>
      </footer>
    </main>
  );
}
