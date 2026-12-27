"use client";

import { useEffect, useMemo, useState } from "react";
import { TagIcon } from "../../_components/icons";
import * as action from "../../_lib/action";
import { useWindowSize } from "../../_lib/hooks";
import { notify, showConfirm } from "../../_lib/notify";
import { popupTag } from "../../_lib/popup";
import { getTagGroups, getTagsWithCount } from "../../_lib/query";
import type { Tag, TagGroup } from "../../_lib/types";
import styles from "./tags.module.css";

/** 그룹이 없거나 모르는 그룹인 태그가 들어가는 그룹 */
const ETC = "etc";
const FHD_AREA = 1080 * 1920;
const EMPTY_FORM = { id: "", group: "", name: "", description: "" };

/** 태그 관리 탭 — 만들기·고치기·지우기, 끌어서 다른 그룹으로 옮기기 */
export default function TagPanel() {
  const [groups, setGroups] = useState<TagGroup[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [version, setVersion] = useState(0);
  const [form, setForm] = useState(EMPTY_FORM);
  const [pinned, setPinned] = useState(false);
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [overGroup, setOverGroup] = useState<string | null>(null);
  const { width, height } = useWindowSize();
  const huge = width * height > FHD_AREA;

  useEffect(() => {
    let live = true;
    Promise.all([getTagGroups(), getTagsWithCount()])
      .then(([groupList, tagList]) => {
        if (!live) return;
        setGroups(groupList);
        setTags(tagList.sort((a, b) => a.name.localeCompare(b.name)));
      })
      .catch((error) => {
        console.error(error);
        if (live) notify("태그를 불러오지 못했습니다", true);
      });
    return () => {
      live = false;
    };
  }, [version]);

  const tagsByGroup = useMemo(() => {
    const known = new Set(groups.map((group) => group.id));
    return Map.groupBy(tags, (tag) => (known.has(tag.group) ? tag.group : ETC));
  }, [groups, tags]);

  const reload = () => setVersion((v) => v + 1);

  const apply = () => {
    if (form.name === "") return;
    const id = form.id === "" ? -1 : Number(form.id);
    action.run(action.putTag({ ...form, id }).then(reload));
  };

  const remove = async () => {
    const { id, name, description } = form;
    if (id === "") return;
    if (!(await showConfirm(`'${name}' 태그를 지울까요? 작품에 붙은 것도 모두 떨어집니다.`))) {
      return;
    }
    action.run(action.deleteTag({ id: Number(id), name, description }).then(reload));
  };

  /** 끌던 태그를 그룹에 놓는다. 화면을 먼저 바꾸고, 저장에 실패하면 다시 불러온다 */
  const drop = (group: string) => {
    setOverGroup(null);
    const tag = tags.find(({ id }) => id === draggedId);
    if (!tag || tag.group === group) return;
    setTags(tags.map((t) => (t === tag ? { ...t, group } : t)));
    const moved = { id: tag.id, group, name: tag.name, description: tag.description };
    action.run(
      action.patchTag(moved).catch((error) => {
        reload();
        throw error;
      })
    );
  };

  return (
    <div className={styles.manager}>
      <header>
        <div>
          <input
            type="text"
            placeholder="ID"
            title="누르면 입력란을 비웁니다"
            readOnly
            value={form.id}
            onClick={() => setForm({ ...EMPTY_FORM, group: form.group })}
          />
          <input type="text" placeholder="group" readOnly value={form.group} />
          <input
            type="text"
            placeholder="Tag name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <input
            type="text"
            placeholder="Description"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
          <button type="button" onClick={apply}>
            Apply
          </button>
          <button type="button" onClick={() => void remove()}>
            Del
          </button>
        </div>
      </header>

      {groups.map(({ id: group, name, desc }) => (
        <fieldset
          key={group}
          data-over={(draggedId !== null && overGroup === group) || undefined}
          data-pinned={(group === ETC && pinned) || undefined}
          onDragOver={(e) => {
            if (draggedId === null) return;
            e.preventDefault();
            if (overGroup !== group) setOverGroup(group);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOverGroup(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            drop(group);
          }}
        >
          <legend>{`${group}: ${name} ${desc}`}</legend>
          {group === ETC && (
            <button
              type="button"
              title="아래에 고정"
              aria-pressed={pinned}
              className={styles.pin}
              onClick={() => setPinned(!pinned)}
            >
              📌
            </button>
          )}
          <div>
            {tagsByGroup.get(group)?.map((tag) => {
              const count = tag.count ?? 0;
              return (
                <dl
                  key={tag.id}
                  draggable
                  data-dragged={tag.id === draggedId || undefined}
                  onClick={() =>
                    setForm({
                      id: String(tag.id),
                      group: tag.group ?? "",
                      name: tag.name,
                      description: tag.description,
                    })
                  }
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    setDraggedId(tag.id);
                  }}
                  onDragEnd={() => {
                    setDraggedId(null);
                    setOverGroup(null);
                  }}
                >
                  <dt>
                    <span title={String(tag.id)}>
                      <TagIcon />
                    </span>
                    <button
                      type="button"
                      onClick={() => popupTag(tag.id)}
                      style={{
                        fontSize: huge ? `calc(1rem + ${Math.floor(count / 5)}px)` : undefined,
                      }}
                    >
                      {tag.name}
                    </button>
                    <span data-zero={count === 0 || undefined}>{count}</span>
                  </dt>
                  <dd>{tag.description}</dd>
                </dl>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
