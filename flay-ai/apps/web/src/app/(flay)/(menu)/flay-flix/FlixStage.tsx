"use client";

import { useEffect, useRef, useState } from "react";
import { BasketIcon } from "../../_components/icons";
import VideoPlayer from "../../_components/VideoPlayer";
import { addToBasket } from "../../_lib/basket";
import { coverUrl } from "../../_lib/client";
import { toTime } from "../../_lib/format";
import { useFullyFlay } from "../../_lib/hooks";
import { loadPlayTime } from "../../_lib/playTime";
import { popupFlay } from "../../_lib/popup";
import { isAborted, type VideoController } from "../../_lib/videoController";
import { NextIcon, PauseIcon, ResumeIcon, VolumeIcon } from "../../_components/controlIcons";
import styles from "./flay-flix.module.css";

/** 끝에서 이만큼(초)은 다 본 것으로 치고 처음부터 재생한다 */
const TAIL_SECONDS = 5;

/**
 * 화면 위쪽의 영상. 소리를 끈 채 전에 보던 자리부터 되풀이해 재생한다.
 * 영상을 누르면 멈추거나 이어지고, 작품 정보에 마우스를 올리면 조작 줄이 나온다.
 * @param current 재생할 작품. 같은 작품이라도 새 객체를 주면 다시 불러온다
 * @param onNext 다음 작품 버튼을 눌렀을 때 부를 함수
 */
export default function FlixStage({
  current,
  onNext,
}: {
  current: { opus: string } | null;
  onNext: () => void;
}) {
  const player = useRef<VideoController>(null);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState(1);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const flay = useFullyFlay(current?.opus).data?.flay;
  const silent = muted || volume === 0;

  useEffect(() => {
    const video = player.current?.video;
    if (!video) return;
    video.loop = true;
    const abort = new AbortController();
    const { signal } = abort;
    video.addEventListener("play", () => setPaused(false), { signal });
    video.addEventListener("pause", () => setPaused(true), { signal });
    video.addEventListener("durationchange", () => setDuration(video.duration || 0), { signal });
    // 초가 바뀔 때만 다시 그린다
    video.addEventListener("timeupdate", () => setTime(Math.floor(video.currentTime)), { signal });
    return () => abort.abort();
  }, []);

  useEffect(() => {
    if (player.current) player.current.video.muted = muted;
  }, [muted]);

  useEffect(() => {
    const controller = player.current;
    if (!current || !controller) return;
    let live = true;
    Promise.all([controller.load(current.opus), loadPlayTime(current.opus)])
      .then(([, record]) => {
        if (!live) return;
        const resume = record && record.time < record.duration - TAIL_SECONDS;
        return controller.seek(resume ? record.time : 0);
      })
      .catch((error) => {
        if (live && !isAborted(error)) console.error(error);
      });
    return () => {
      live = false;
    };
  }, [current]);

  const toggle = () => {
    const controller = player.current;
    if (!controller?.opus) return;
    if (controller.video.paused) controller.play().catch(console.error);
    else controller.pause();
  };

  return (
    <section className={styles.stage}>
      <div
        className={styles.screen}
        style={current ? { backgroundImage: `url("${coverUrl(current.opus)}")` } : undefined}
        onClick={toggle}
      >
        <VideoPlayer ref={player} controls={false} volume={volume} className={styles.player} />
      </div>
      {flay && (
        <div className={styles.info}>
          <button
            type="button"
            className={styles.title}
            title={flay.title}
            onClick={() => {
              player.current?.pause();
              popupFlay(flay.opus);
            }}
          >
            {flay.title}
          </button>
          <div className={styles.desc}>
            <span>{flay.opus}</span>
            <button type="button" title="바구니에 담기" onClick={() => addToBasket(flay.opus)}>
              <BasketIcon />
            </button>
            <span>{flay.actressList.join(", ")}</span>
            <span>{flay.release}</span>
            <span>{flay.video.tags.map((tag) => tag.name).join(", ")}</span>
          </div>
          <div className={styles.controls}>
            <input
              type="range"
              title="재생 위치"
              min={0}
              max={Math.floor(duration)}
              value={time}
              onChange={(e) => {
                const seconds = Number(e.target.value);
                setTime(seconds);
                if (player.current) player.current.video.currentTime = seconds;
              }}
            />
            <div>
              <button type="button" title={paused ? "재생" : "일시정지"} onClick={toggle}>
                {paused ? <ResumeIcon /> : <PauseIcon />}
              </button>
              <button type="button" title="다른 작품 재생" onClick={onNext}>
                <NextIcon />
              </button>
              <div className={styles.volume}>
                <button
                  type="button"
                  title={muted ? "소리 켜기" : "소리 끄기"}
                  onClick={() => setMuted(!muted)}
                >
                  <VolumeIcon muted={silent} />
                </button>
                <input
                  type="range"
                  title="소리 크기"
                  min={0}
                  max={100}
                  value={muted ? 0 : Math.round(volume * 100)}
                  onChange={(e) => {
                    setVolume(Number(e.target.value) / 100);
                    setMuted(false);
                  }}
                />
              </div>
              <span>
                {toTime(time)} / {toTime(duration)}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
