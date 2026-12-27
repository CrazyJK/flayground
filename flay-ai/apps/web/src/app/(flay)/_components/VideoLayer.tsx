"use client";

import { useEffect, useRef, useState } from "react";
import { closeLayer, useLayer } from "../_lib/layer";
import { useWindowSize } from "../_lib/hooks";
import { isAborted, type VideoController } from "../_lib/videoController";
import VideoPlayer from "./VideoPlayer";
import styles from "./VideoLayer.module.css";

const VOLUME = 0.05;

/** 작품 화면의 커버 자리에 맞춰 겹쳐 재생하는 창. 영상 바깥을 누르면 닫힌다 */
export default function VideoLayer() {
  const { opus } = useLayer();
  return opus ? <Layer opus={opus} /> : null;
}

function Layer({ opus }: { opus: string }) {
  const { open } = useLayer();
  const player = useRef<VideoController>(null);
  const size = useWindowSize();
  const [place, setPlace] = useState<React.CSSProperties>();

  useEffect(() => {
    if (!open) return;
    const cover = document.querySelector("[data-video-anchor]")?.getBoundingClientRect();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 커버가 그려진 자리를 재어 맞춘다
    setPlace(
      cover && {
        position: "fixed",
        padding: 0,
        top: cover.top,
        left: cover.left,
        width: cover.width,
        height: cover.height,
      }
    );
  }, [open, size, opus]);

  useEffect(() => {
    const controller = player.current;
    if (!controller) return;
    if (!open) return controller.pause();
    const start = async () => {
      if (controller.opus === opus) return controller.play();
      await controller.load(opus);
      await controller.playFromLastOrRandom();
    };
    start().catch((error) => {
      if (!isAborted(error)) console.error(error);
    });
  }, [open, opus]);

  return (
    <div data-nowheel hidden={!open} className={styles.layer} onClick={closeLayer}>
      <div className={styles.stage} style={place}>
        <div className={styles.video} onClick={(e) => e.stopPropagation()}>
          <VideoPlayer ref={player} volume={VOLUME} />
        </div>
      </div>
    </div>
  );
}
