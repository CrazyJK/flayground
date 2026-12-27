"use client";

import { useEffect, useId, useState } from "react";
import { api } from "../../_components/api";
import type { TalkSet } from "./api";

type PersonFields = { name: string; nickname: string; info: string };
/** 인물 한 건의 화면 상태. saved 는 서버에 저장된 값(보기 모드 표시·수정 취소용), 새 인물은 null. */
type Person = PersonFields & {
  id: number | string | null;
  key: string;
  editing: boolean;
  saved: PersonFields | null;
};
type ProfileKey = "persona" | "me" | "imagine" | "imagine_tail" | "emphasis";
type Profile = Record<ProfileKey, string> & {
  default_persona: string;
  default_imagine: string;
  default_imagine_tail: string;
  person_template: string;
  persons: { id: number | string; name: string; nickname: string; info: string }[];
};
type TabId = "persona" | "me" | "persons" | "imagine" | "emphasis";

const TABS: { id: TabId; label: string }[] = [
  { id: "persona", label: "성격·말투" },
  { id: "me", label: "내 정보" },
  { id: "persons", label: "인물" },
  { id: "imagine", label: "상상" },
  { id: "emphasis", label: "강조" },
];
const EMPTY: Record<ProfileKey, string> = {
  persona: "",
  me: "",
  imagine: "",
  imagine_tail: "",
  emphasis: "",
};

const FIELD =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-[var(--diary-accent)] focus:ring-4 focus:ring-[var(--diary-accent-soft)]";
const SUB_BTN =
  "rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground active:scale-95 transition-transform";

const NO_DRAFT: Record<ProfileKey, string | null> = {
  persona: null,
  me: null,
  imagine: null,
  imagine_tail: null,
  emphasis: null,
};
// 세트 고르기 단추(작은 pill)
const SET_PILL = "max-w-[160px] truncate rounded-full border px-3 py-1 text-xs";

/**
 * 대화 설정 모달 — 설정 세트를 고른 뒤, 탭으로 나눠 그 세트의 챗봇 성격·말투, 내 정보, 인물 목록, 상상 지시문,
 * 강조 단어를 편집한다. 새 세트는 마지막 세트의 내용을 복사해 시작한다. 닫기는 × 버튼으로만 한다.
 * @param onClose 닫기 콜백
 * @param initialSetId 처음 보여 줄 세트(열린 대화의 세트). 빼거나 없는 세트면 첫 세트
 */
export default function SettingsPanel({
  onClose,
  initialSetId,
}: {
  onClose: () => void;
  initialSetId?: number;
}) {
  const titleId = useId(); // 모달 이름(제목 요소)
  const [sets, setSets] = useState<TalkSet[]>([]);
  const [setId, setSetId] = useState<number | null>(null); // 편집 중인 세트
  const [renaming, setRenaming] = useState<string | null>(null); // 세트 이름을 고치는 중이면 초안
  const [tab, setTab] = useState<TabId>("persona");
  // 프로필 칸: saved 는 서버에 저장된 값, draft 는 수정 중인 초안(null 이면 보기 모드), defaults 는 비워 뒀을 때 쓰이는 기본값
  const [saved, setSaved] = useState<Record<ProfileKey, string>>(EMPTY);
  const [draft, setDraft] = useState<Record<ProfileKey, string | null>>(NO_DRAFT);
  const [defaults, setDefaults] = useState<Record<ProfileKey, string>>(EMPTY);
  const [personTemplate, setPersonTemplate] = useState("");
  const [persons, setPersons] = useState<Person[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // 열릴 때 세트 목록 로드 — 열린 대화의 세트를 먼저 보여 준다
  useEffect(() => {
    api<{ sets: TalkSet[] }>("/api/talk/sets")
      .then((r) => {
        setSets(r.sets);
        setSetId(
          r.sets.some((x) => x.id === initialSetId) ? initialSetId! : (r.sets[0]?.id ?? null)
        );
      })
      .catch((e: Error) => setNotice({ ok: false, text: `불러오기 실패: ${e.message}` }));
  }, [initialSetId]);

  // 세트를 고를 때마다 그 세트의 프로필·인물 로드(수정 중이던 초안은 버린다)
  useEffect(() => {
    if (setId === null) return;
    api<Profile>(`/api/talk/profile?set_id=${setId}`)
      .then((p) => {
        setDraft(NO_DRAFT);
        setSaved({
          persona: p.persona ?? "",
          me: p.me ?? "",
          imagine: p.imagine ?? "",
          imagine_tail: p.imagine_tail ?? "",
          emphasis: p.emphasis ?? "",
        });
        setDefaults({
          persona: p.default_persona ?? "",
          me: "",
          imagine: p.default_imagine ?? "",
          imagine_tail: p.default_imagine_tail ?? "",
          emphasis: "",
        });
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
  }, [setId]);

  /** 비동기 작업을 실행하고 성공·실패를 알림 줄에 표시한다. */
  async function run(label: string, job: () => Promise<void>) {
    try {
      await job();
      setNotice({ ok: true, text: `${label} 완료` });
    } catch (e) {
      setNotice({ ok: false, text: `${label} 실패: ${(e as Error).message}` });
    }
  }

  const currentSet = sets.find((x) => x.id === setId);

  /** 다른 세트로 바꾼다. 저장하지 않은 수정이 있으면 버릴지 먼저 묻는다. */
  function selectSet(id: number) {
    if (id === setId) return;
    const dirty = Object.values(draft).some((v) => v !== null) || persons.some((p) => p.editing);
    if (dirty && !window.confirm("저장하지 않은 수정이 있습니다. 버리고 다른 세트로 바꿀까요?")) {
      return;
    }
    setRenaming(null);
    setLoaded(false);
    setSetId(id);
  }

  /** 새 세트 — 서버가 마지막 세트의 내용을 복사해 만든다. 만든 세트로 바로 옮겨 간다. */
  async function addSet() {
    const last = sets[sets.length - 1];
    try {
      const s = await api<TalkSet>("/api/talk/sets", "POST", {});
      setSets((prev) => [...prev, s]);
      selectSet(s.id);
      setNotice({
        ok: true,
        text: `'${last.name}' 세트의 내용을 복사해 '${s.name}' 세트를 만들었습니다`,
      });
    } catch (e) {
      setNotice({ ok: false, text: `세트 추가 실패: ${(e as Error).message}` });
    }
  }

  /** 세트 이름 저장(비었거나 그대로면 저장하지 않는다). */
  const saveSetName = () => {
    const name = (renaming ?? "").trim();
    setRenaming(null);
    if (!currentSet || !name || name === currentSet.name) return;
    run("세트 이름 변경", async () => {
      await api(`/api/talk/sets/${currentSet.id}`, "PUT", { name });
      setSets((prev) => prev.map((x) => (x.id === currentSet.id ? { ...x, name } : x)));
    });
  };

  /** 세트 삭제(확인 후) — 이 세트를 쓰던 대화는 남은 첫 세트로 옮겨진다. */
  const deleteSet = () => {
    if (!currentSet || sets.length <= 1) return;
    const rest = sets.filter((x) => x.id !== currentSet.id);
    const moved =
      currentSet.session_count > 0
        ? `\n이 세트를 쓰는 대화 ${currentSet.session_count}개는 '${rest[0].name}' 세트로 바뀝니다.`
        : "";
    if (!window.confirm(`'${currentSet.name}' 세트를 삭제할까요?${moved}`)) return;
    run("세트 삭제", async () => {
      await api(`/api/talk/sets/${currentSet.id}`, "DELETE");
      setSets(
        rest.map((x, i) =>
          i === 0 ? { ...x, session_count: x.session_count + currentSet.session_count } : x
        )
      );
      setLoaded(false);
      setSetId(rest[0].id);
    });
  };

  /** 프로필 한 칸 저장 — 수정한 칸만 서버에 보낸다. 성공하면 보기 모드로 돌아간다. */
  const saveProfile = (key: ProfileKey) =>
    run("저장", async () => {
      const value = draft[key] ?? "";
      await api(`/api/talk/profile?set_id=${setId}`, "PUT", { [key]: value });
      setSaved((s) => ({ ...s, [key]: value }));
      setDraft((d) => ({ ...d, [key]: null }));
    });

  /**
   * 프로필 한 칸 — 보기 모드에서 내용을 클릭하면 수정 모드로 들어간다.
   * 기본값이 있는 칸은 비워 두면 기본값을 흐리게 보여 주고, 수정 모드에 '기본값 불러오기'를 둔다.
   * @param key 프로필 키
   * @param label 칸 제목
   * @param rows 수정 칸 줄 수. null 이면 수정 칸이 모달의 남은 높이를 다 채운다
   * @param hint 제목 아래에 흐리게 보일 설명
   */
  const profileField = (key: ProfileKey, label: string, rows: number | null, hint: string) => {
    const value = draft[key];
    const fallback = defaults[key];
    const fill = rows === null && value !== null;
    return (
      <div className={fill ? "flex min-h-0 flex-1 flex-col" : undefined}>
        <div className="font-semibold">{label}</div>
        <p className="mb-2 text-xs text-muted-foreground">{hint}</p>
        {value === null ? (
          <button
            type="button"
            disabled={!loaded}
            onClick={() => setDraft((d) => ({ ...d, [key]: saved[key] }))}
            className="w-full cursor-text whitespace-pre-wrap rounded-[18px] border border-border p-3 text-left hover:border-[var(--diary-accent)]"
          >
            {saved[key] || (
              <span className="text-muted-foreground">
                {fallback ? `기본값 사용 중\n${fallback}` : "클릭해서 입력"}
              </span>
            )}
          </button>
        ) : (
          <div className={`flex flex-col gap-2 ${fill ? "min-h-0 flex-1" : ""}`}>
            <textarea
              autoFocus
              aria-label={label}
              rows={rows ?? 6}
              value={value}
              onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
              placeholder={fallback || undefined}
              className={`${FIELD} ${fill ? "flex-1 resize-none" : "resize-y"}`}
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
              {fallback && (
                <button
                  type="button"
                  onClick={() => setDraft((d) => ({ ...d, [key]: fallback }))}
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
        id = (await api<{ id: number | string }>(`/api/talk/persons?set_id=${setId}`, "POST", body))
          .id;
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
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      {/* 높이를 고정해 탭을 바꿔도 모달 크기가 흔들리지 않게 한다 */}
      <div className="font-sans flex h-[min(90vh,988px)] w-full max-w-[640px] flex-col rounded-[18px] border border-border bg-card">
        <div className="flex items-center px-5 pt-3">
          <h2 id={titleId} className="text-base font-semibold tracking-tight">
            대화 설정
          </h2>
          <button
            type="button"
            aria-label="닫기"
            onClick={onClose}
            className="ml-auto text-2xl leading-none text-muted-foreground hover:text-foreground"
          >
            ×
          </button>
        </div>

        {/* 설정 세트 — 대화는 만들 때 이 중 하나를 골라 쓴다 */}
        <div className="flex flex-wrap items-center gap-1.5 px-5 pb-2 pt-2">
          {sets.map((x) =>
            x.id === setId && renaming !== null ? (
              // 세트 이름 고치기 — Enter·바깥 클릭으로 저장, Esc 로 취소
              <input
                key={x.id}
                autoFocus
                aria-label="세트 이름"
                value={renaming}
                onChange={(e) => setRenaming(e.target.value)}
                onFocus={(e) => e.target.select()}
                onBlur={saveSetName}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") e.currentTarget.blur();
                  else if (e.key === "Escape") setRenaming(null);
                }}
                className="w-[140px] rounded-full border border-[var(--diary-accent)] bg-background px-3 py-1 text-xs outline-none"
              />
            ) : (
              <button
                key={x.id}
                type="button"
                aria-pressed={x.id === setId}
                onClick={() => selectSet(x.id)}
                title={`${x.name} — 이 세트를 쓰는 대화 ${x.session_count}개`}
                className={`${SET_PILL} ${
                  x.id === setId
                    ? "border-[var(--diary-accent)] font-semibold text-[var(--diary-accent)]"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {x.name}
              </button>
            )
          )}
          <button
            type="button"
            onClick={addSet}
            disabled={sets.length === 0}
            title="마지막 세트의 내용을 복사해 새 세트를 만듭니다"
            className={`${SET_PILL} border-dashed border-border text-muted-foreground hover:text-foreground`}
          >
            + 새 세트
          </button>
          <div className="ml-auto flex gap-3 text-xs text-muted-foreground">
            <button
              type="button"
              disabled={!currentSet}
              onClick={() => setRenaming(currentSet?.name ?? "")}
              className="hover:text-foreground"
            >
              이름 바꾸기
            </button>
            <button
              type="button"
              disabled={sets.length <= 1}
              onClick={deleteSet}
              title={sets.length <= 1 ? "마지막 세트는 지울 수 없습니다" : undefined}
              className="hover:text-red-500 disabled:opacity-40 disabled:hover:text-muted-foreground"
            >
              세트 삭제
            </button>
          </div>
        </div>

        <div role="tablist" className="flex gap-1 border-b border-border px-3 text-sm">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`-mb-px border-b-2 px-3 py-2 ${
                tab === t.id
                  ? "border-[var(--diary-accent)] font-semibold text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div role="tabpanel" className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-sm">
          {notice && (
            <p className={notice.ok ? "text-xs text-[var(--diary-accent)]" : "text-xs text-red-500"}>
              {notice.text}
            </p>
          )}

          {tab === "persona" &&
            profileField(
              "persona",
              "성격·말투",
              null,
              "챗봇이 어떤 성격으로 어떻게 말할지 적습니다. 모든 대화의 맨 앞에 들어갑니다."
            )}

          {tab === "me" &&
            profileField("me", "내 정보", null, "챗봇이 알고 있어야 할 나에 대한 정보입니다.")}

          {tab === "persons" && (
            <section className="flex flex-col gap-3">
              {persons.map((p) =>
                !p.editing ? (
                  // 보기 모드: 저장된 인물은 읽기 전용으로 보여 주고 '수정'으로 편집에 들어간다
                  <div
                    key={p.key}
                    className="flex flex-col gap-2 rounded-[18px] border border-border p-3"
                  >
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
                  <div
                    key={p.key}
                    className="flex flex-col gap-2 rounded-[18px] border border-border p-3"
                  >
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
          )}

          {tab === "imagine" && (
            <section className="flex flex-1 flex-col gap-5">
              {profileField(
                "imagine",
                "상상 지시문",
                null,
                "'상상해서 답하기'를 켠 대화에서 성격·말투, 내 정보, 인물, 요약 뒤에 붙는 지시입니다."
              )}
              {profileField(
                "imagine_tail",
                "마지막 말 뒤에 붙는 지시",
                4,
                "켠 대화에서 내가 방금 한 말 바로 뒤에 붙습니다(대화에는 저장되지 않음). 답의 첫 문장을 어떻게 시작할지는 여기서 정합니다."
              )}
            </section>
          )}

          {tab === "emphasis" &&
            profileField(
              "emphasis",
              "강조 단어",
              null,
              "대화에 이 단어가 나오면(내가 한 말 포함) 강조색으로 표시합니다. 쉼표나 줄바꿈으로 구분합니다. 챗봇에게도 '내가 쓰는 말'로 알려 줘서, 다른 말로 바꾸지 않고 이 단어를 그대로 쓰게 합니다."
            )}
        </div>
      </div>
    </div>
  );
}
