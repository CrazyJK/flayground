"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { coverUrl } from "../_lib/client";
import type { FullyFlay } from "../_lib/types";
import { VideoController } from "../_lib/videoController";
import {
  ActressPart,
  OpusPart,
  RankPart,
  ReleasePart,
  StudioPart,
  TagPart,
  TitlePart,
} from "./parts";
import styles from "./VideoPlayer.module.css";

/** 화면 위 작품 정보 — 마우스를 올리면 보인다 */
function Info({ data: { flay, actress }, poster }: { data: FullyFlay; poster: boolean }) {
  return (
    <>
      <div className={styles.info}>
        <TitlePart flay={flay} />
        <div>
          <StudioPart flay={flay} />
          <OpusPart flay={flay} compact />
          <ActressPart flay={flay} actress={actress} compact />
          <ReleasePart flay={flay} compact />
          <RankPart flay={flay} compact />
          <TagPart flay={flay} compact />
        </div>
      </div>
      {poster && (
        <div
          className={styles.poster}
          style={{ backgroundImage: `url("${coverUrl(flay.opus)}")` }}
          aria-hidden
        />
      )}
    </>
  );
}

/**
 * 작품 영상 재생기. 불러오기·재생은 `ref` 로 받은 VideoController 로 한다.
 * @param ref 재생 도구를 받을 ref
 * @param data 영상 위에 겹쳐 보일 작품 정보(선택)
 * @param poster 작품 정보에 마우스를 올렸을 때 커버도 보일지
 * @param volume 처음 소리 크기(0~1)
 * @param controls 재생 막대를 보일지
 * @param onPlayChange 재생을 시작하거나 멈출 때 부를 함수
 * @param onVolumeChange 소리 크기가 바뀔 때 부를 함수
 */
export default function VideoPlayer({
  ref,
  data,
  poster = true,
  volume = 1,
  controls = true,
  onPlayChange,
  onVolumeChange,
  className = "",
}: {
  ref?: React.Ref<VideoController>;
  data?: FullyFlay | null;
  poster?: boolean;
  volume?: number;
  controls?: boolean;
  onPlayChange?: (playing: boolean) => void;
  onVolumeChange?: (volume: number) => void;
  className?: string;
}) {
  const controller = useRef<VideoController | null>(null);
  const [state, setState] = useState<"empty" | "loaded" | "error">("empty");
  const playListener = useRef(onPlayChange);
  useEffect(() => {
    playListener.current = onPlayChange;
  });

  const attach = useCallback((video: HTMLVideoElement) => {
    controller.current = new VideoController(video, (playing) => playListener.current?.(playing));
    return controller.current.attach();
  }, []);
  // 안쪽 video 가 붙은 뒤에 실행되므로 재생 도구가 이미 만들어져 있다
  useImperativeHandle(ref, () => controller.current!, []);
  useEffect(() => {
    if (controller.current) controller.current.video.volume = volume;
  }, [volume]);

  return (
    <div className={`${styles.player} ${className}`} data-state={state}>
      <video
        ref={attach}
        preload="auto"
        controls={controls}
        onEmptied={() => setState("empty")}
        onLoadedData={() => setState("loaded")}
        onError={() => setState("error")}
        onVolumeChange={(e) => onVolumeChange?.(e.currentTarget.volume)}
      />
      {data && <Info data={data} poster={poster} />}
    </div>
  );
}
