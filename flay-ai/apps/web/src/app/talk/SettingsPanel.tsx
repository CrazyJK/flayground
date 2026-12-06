"use client";

import { useEffect, useState } from "react";
import { api } from "./api";

type PersonFields = { name: string; nickname: string; info: string };
/** 인물 한 건의 화면 상태. saved 는 서버에 저장된 값(보기 모드 표시·수정 취소용), 새 인물은 null. */
type Person = PersonFields & {
  id: number | string | null;
  key: string;
  editing: boolean;
  saved: PersonFields | null;
};
type ProfileKey = "persona" | "me";
type Profile = {
  persona: string;
  me: string;
  default_persona: string;
  person_template: string;
  persons: { id: number | string; name: string; nickname: string; info: string }[];
};

const FIELD =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-[var(--diary-accent)] focus:ring-4 focus:ring-[var(--diary-accent-soft)]";
const SUB_BTN =
  "rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground active:scale-95 transition-transform";

/**
 * 대화 설정 모달 — 챗봇 성격·말투, 내 정보, 인물 목록을 편집한다. 닫기는 × 버튼으로만 한다.
 * @param onClose 닫기 콜백
 */
export default function SettingsPanel({ onClose }: { onClose: () => void }) {
  // 성격·말투와 내 정보: saved 는 서버에 저장된 값, draft 는 수정 중인 초안(null 이면 보기 모드)
  const [saved, setSaved] = useState<Record<ProfileKey, string>>({ persona: "", me: "" });
  const [draft, setDraft] = useState<Record<ProfileKey, string | null>>({
    persona: null,
    me: null,
  });
  const [defaultPersona, setDefaultPersona] = useState("");
  const [personTemplate, setPersonTemplate] = useState("");
  const [persons, setPersons] = useState<Person[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // 열릴 때 프로필 로드
  useEffect(() => {
    api<Profile>("/api/talk/profile")
      .then((p) => {
        setSaved({ persona: p.persona ?? "", me: p.me ?? "" });
        setDefaultPersona(p.default_persona ?? "");
        setPersonTemplate(p.person_template ?? "");
        setPersons(
          p.persons.map((x) => ({
            ...x,
            key: `p-${x.id}`,
            editing: false,
            saved: { name: x.name, nickname: x.nickname, info: x.info },
          }))
        );
        setLoaded(true);
      })
      .catch((e: Error) => setNotice({ ok: false, text: `불러오기 실패: ${e.message}` }));
  }, []);

  /** 비동기 작업을 실행하고 성공·실패를 알림 줄에 표시한다. */
  async function run(label: string, job: () => Promise<void>) {
    try {
      await job();
      setNotice({ ok: true, text: `${label} 완료` });
    } catch (e) {
      setNotice({ ok: false, text: `${label} 실패: ${(e as Error).message}` });
    }
  }

  /** 성격·말투 또는 내 정보 저장 — 수정한 칸만 바꾸고 다른 칸은 저장된 값을 그대로 보낸다. 성공하면 보기 모드로 돌아간다. */
  const saveProfile = (key: ProfileKey) =>
    run("저장", async () => {
      const next = { ...saved, [key]: draft[key] ?? "" };
      await api("/api/talk/profile", "PUT", next);
      setSaved(next);
      setDraft((d) => ({ ...d, [key]: null }));
    });

  /**
   * 성격·말투·내 정보 한 칸 — 보기 모드에서 내용을 클릭하면 수정 모드로 들어간다.
   * @param key 프로필 키
   * @param label 칸 제목
   * @param rows 수정 칸 줄 수
   * @param emptyText 저장된 값이 없을 때 보기 모드에 흐리게 보일 글
   */
  const profileField = (key: ProfileKey, label: string, rows: number, emptyText: string) => {
    const value = draft[key];
    return (
      <div>
        <div className="mb-1 font-semibold">{label}</div>
        {value === null ? (
          <button
            type="button"
            disabled={!loaded}
            onClick={() => setDraft((d) => ({ ...d, [key]: saved[key] }))}
            className="w-full cursor-text whitespace-pre-wrap rounded-[18px] border border-border p-3 text-left hover:border-[var(--diary-accent)]"
          >
            {saved[key] || <span className="text-muted-foreground">{emptyText}</span>}
          </button>
        ) : (
          <div className="flex flex-col gap-2">
            <textarea
              autoFocus
              aria-label={label}
              rows={rows}
              value={value}
              onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
              placeholder={key === "persona" ? defaultPersona : undefined}
              className={`${FIELD} resize-y`}
            />
            <div className="flex gap-2">
              <button type="button" onClick={() => saveProfile(key)} className={SUB_BTN}>
                저장
              </button>
              <button
                type="button"
                onClick={() => setDraft((d) => ({ ...d, [key]: null }))}
                className={SUB_BTN}
              >
                취소
              </button>
              {key === "persona" && (
                <button
                  type="button"
                  onClick={() => setDraft((d) => ({ ...d, persona: defaultPersona }))}
                  className={`ml-auto ${SUB_BTN}`}
                >
                  기본값 불러오기
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const patchPerson = (key: string, patch: Partial<Person>) =>
    setPersons((prev) => prev.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  /** 인물 저장 — id 가 없으면 새로 만들고, 있으면 수정한다. 성공하면 보기 모드로 돌아간다. */
  const savePerson = (p: Person) =>
    run("인물 저장", async () => {
      const body = { name: p.name, nickname: p.nickname, info: p.info };
      let id = p.id;
      if (id === null) {
        id = (await api<{ id: number | string }>("/api/talk/persons", "POST", body)).id;
      } else {
        await api(`/api/talk/persons/${id}`, "PUT", body);
      }
      patchPerson(p.key, { id, editing: false, saved: body });
    });

  /** 수정 취소 — 저장된 인물은 저장된 값으로 되돌리고, 아직 저장 전인 항목은 목록에서 뺀다. */
  const cancelEdit = (p: Person) => {
    if (p.saved) patchPerson(p.key, { ...p.saved, editing: false });
    else setPersons((prev) => prev.filter((x) => x.key !== p.key));
  };

  /** 저장된 인물 삭제(확인 후). */
  const deletePerson = (p: Person) => {
    if (!window.confirm(`'${p.name || "이름 없음"}' 인물을 삭제할까요?`)) return;
    run("인물 삭제", async () => {
      await api(`/api/talk/persons/${p.id}`, "DELETE");
      setPersons((prev) => prev.filter((x) => x.key !== p.key));
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="font-sans flex max-h-[90vh] w-full max-w-[640px] flex-col rounded-[18px] border border-border bg-card">
        <div className="flex items-center border-b border-border px-5 py-3">
          <h2 className="text-base font-semibold tracking-tight">대화 설정</h2>
          <button
            type="button"
            aria-label="닫기"
            onClick={onClose}
            className="ml-auto text-2xl leading-none text-muted-foreground hover:text-foreground"
          >
            ×
          </button>
        </div>

        <div className="flex flex-col gap-5 overflow-y-auto px-5 py-4 text-sm">
          {notice && (
            <p className={notice.ok ? "text-xs text-[var(--diary-accent)]" : "text-xs text-red-500"}>
              {notice.text}
            </p>
          )}

          <section className="flex flex-col gap-3">
            {profileField(
              "persona",
              "성격·말투",
              8,
              defaultPersona ? `기본값 사용 중
${defaultPersona}` : ""
            )}
            {profileField("me", "내 정보", 6, "클릭해서 입력")}
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="font-semibold">인물</h3>
            {persons.map((p) =>
              !p.editing ? (
                // 보기 모드: 저장된 인물은 읽기 전용으로 보여 주고 '수정'으로 편집에 들어간다
                <div key={p.key} className="flex flex-col gap-2 rounded-[18px] border border-border p-3">
                  <div className="flex items-baseline gap-2">
                    <span className="font-semibold">{p.name || "이름 없음"}</span>
                    {p.nickname && (
                      <span className="text-xs text-muted-foreground">{p.nickname}</span>
                    )}
                    <div className="ml-auto flex shrink-0 gap-2">
                      <button
                        type="button"
                        onClick={() => patchPerson(p.key, { editing: true })}
                        className={SUB_BTN}
                      >
                        수정
                      </button>
                      <button type="button" onClick={() => deletePerson(p)} className={SUB_BTN}>
                        삭제
                      </button>
                    </div>
                  </div>
                  {p.info && (
                    <p className="whitespace-pre-wrap text-muted-foreground">{p.info}</p>
                  )}
                </div>
              ) : (
                <div key={p.key} className="flex flex-col gap-2 rounded-[18px] border border-border p-3">
                  <div className="flex gap-2">
                    <input
                      value={p.name}
                      onChange={(e) => patchPerson(p.key, { name: e.target.value })}
                      placeholder="이름"
                      className={FIELD}
                    />
                    <input
                      value={p.nickname}
                      onChange={(e) => patchPerson(p.key, { nickname: e.target.value })}
                      placeholder="별명·호칭 (여러 개면 쉼표로)"
                      className={FIELD}
                    />
                  </div>
                  <textarea
                    rows={Math.min(12, Math.max(3, p.info.split("\n").length))}
                    value={p.info}
                    onChange={(e) => patchPerson(p.key, { info: e.target.value })}
                    placeholder="정보"
                    className={`${FIELD} resize-y`}
                  />
                  <div className="flex gap-2">
                    <button type="button" onClick={() => savePerson(p)} className={SUB_BTN}>
                      저장
                    </button>
                    <button type="button" onClick={() => cancelEdit(p)} className={SUB_BTN}>
                      취소
                    </button>
                  </div>
                </div>
              )
            )}
            <button
              type="button"
              onClick={() =>
                setPersons((prev) => [
                  ...prev,
                  {
                    id: null,
                    key: `new-${Date.now()}`,
                    name: "",
                    nickname: "",
                    info: personTemplate,
                    editing: true,
                    saved: null,
                  },
                ])
              }
              className={`self-start ${SUB_BTN}`}
            >
              인물 추가
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
