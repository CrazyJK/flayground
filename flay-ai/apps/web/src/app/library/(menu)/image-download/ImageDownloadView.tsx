"use client";

import { useEffect, useRef, useState } from "react";
import { openFolder, run } from "../../_lib/action";
import { downloadPageImages, type PageDownload } from "./api";
import styles from "./ImageDownloadView.module.css";

const FIELDS = ["downloadDir", "folderName", "titlePrefix", "titleCssQuery"];

/** 페이지 주소를 넣고 Enter 를 치거나 칸을 벗어나면 내려받는다 */
export default function ImageDownloadView() {
  const form = useRef<HTMLElement>(null);
  const [done, setDone] = useState<PageDownload | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const header = form.current;
    const pageUrl = header?.querySelector<HTMLInputElement>("[name=pageUrl]");
    if (!header || !pageUrl) return;
    let sequence = 0;
    const download = async () => {
      const mine = ++sequence;
      const values = Array.from(header.querySelectorAll("input"), (i) => [i.name, i.value]);
      try {
        const reply = await downloadPageImages(new URLSearchParams(values));
        if (!reply) throw new Error("응답이 없습니다");
        if (mine !== sequence) return;
        if (!reply.result) throw new Error(reply.message);
        setDone(reply);
        setError("");
      } catch (e) {
        console.error(e);
        if (mine === sequence) setError(e instanceof Error ? e.message : String(e));
      }
    };
    // React 의 onChange 는 글자마다 오므로, 값을 확정할 때 오는 change 를 직접 듣는다
    const onChange = () => void download();
    pageUrl.addEventListener("change", onChange);
    return () => {
      sequence++;
      pageUrl.removeEventListener("change", onChange);
    };
  }, []);

  return (
    <main className={styles.download}>
      <header ref={form}>
        <div>
          <input type="url" name="pageUrl" placeholder="pageUrl" />
        </div>
        <div>
          {FIELDS.map((name) => (
            <input key={name} type="text" name={name} placeholder={name} />
          ))}
          <input
            type="number"
            name="minimumKbSize"
            placeholder="minimumKbSize"
            defaultValue={10}
            min={0}
            step={10}
            title="minimum Size(KB)"
          />
        </div>
      </header>
      <article>
        <div>
          {done && (
            <button
              type="button"
              title="Open folder"
              onClick={() => run(openFolder(done.localPath))}
            >
              {done.localPath}
            </button>
          )}
        </div>
        <ol>
          {done?.imageFiles.map((file, i) => (
            <li key={i}>{file.split("\\").pop()}</li>
          ))}
        </ol>
        <ol>
          {done?.imageUrls.map((url, i) => (
            <li key={i}>
              {/* eslint-disable-next-line @next/next/no-img-element -- 바깥 페이지의 그림이다 */}
              <img src={url} alt="" title={url.split("/").pop()} />
            </li>
          ))}
        </ol>
      </article>
      <footer>
        {error ? (
          <p className="text-destructive">{error}</p>
        ) : (
          done && (
            <p>
              {done.imageFiles.length} downloaded. {done.imageUrls.length} images
            </p>
          )
        )}
      </footer>
    </main>
  );
}
