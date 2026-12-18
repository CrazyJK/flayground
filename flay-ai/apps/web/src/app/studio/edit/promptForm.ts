// 지시문의 틀 — 자주 쓰는 문장을 항목으로 두고 켠 것만 모아 지시문을 만든다.
// 서버와 저장 파일에는 완성된 지시문(한 줄에 한 문장)이 오가고, 화면에서만 항목으로 나눠 다룬다.
// 마지막에 쓴 입력은 끈 항목과 끈 자유 문장까지 그대로 브라우저에 둔다(storeForm · restoreChange · restoreKeep).

/** 바꿀 것의 항목 — "Change {target} to {적은 내용}." 이 된다. pattern 은 비슷하게 적은 문장에서
 * 대상을 알아보는 식, note 는 마우스를 올리면 나오는 주의사항 */
export const CHANGE_ITEMS = [
  {
    label: "배경",
    target: "the background",
    pattern: "(?:the )?background",
    note: "켜고 끄면 지킬 것의 조명 항목도 함께 켜지고 꺼집니다. 크게 바꾸면 인물이 오려 붙인 것처럼 보일 수 있어서입니다.",
  },
  {
    label: "상의",
    target: "the woman's top",
    pattern: "(?:(?:the )?wom[ae]n's|her|the) tops?",
    note: "색 + 소재 + 종류 + 핏으로 적습니다. 원피스는 상의·하의를 끄고 자유 칸에 한 문장으로 적으세요. 뒷모습이면 단추·넥라인처럼 앞에서만 보이는 특징은 빼세요.",
  },
  {
    label: "하의",
    target: "the woman's bottoms",
    pattern: "(?:(?:the )?wom[ae]n's|her|the) bottoms?",
    note: "사진에 하의가 보일 때만 켜세요. 안 보이는데 켜면 화면을 넓혀 다리를 그려 넣을 수 있습니다.",
  },
  {
    label: "신발",
    target: "the woman's shoes",
    pattern: "(?:(?:the )?wom[ae]n's|her|the) shoes",
    note: "발이 보이는 전신 사진에서만 켜세요. 안 보이는데 켜면 화면을 넓혀 다리를 그려 넣을 수 있습니다.",
  },
];

/** 지킬 것의 항목 — 화면에는 label 이 나오고, 지시문에는 text 를 그대로 보낸다. note 는 마우스를 올리면 나오는 주의사항 */
export const KEEP_ITEMS = [
  {
    label: "구도 · 카메라 각도 · 원근",
    text: "Keep the same framing, crop, camera angle, and perspective as the original.",
    note: "카메라 각도를 바꾸거나 화면을 넓히는 편집에서는 끄세요.",
  },
  {
    label: "화면이 몸을 자르는 위치",
    text: "The edges of the frame cut the body at exactly the same points as in the original.",
    note: "상반신 사진에 없던 다리를 그려 넣는 일을 줄입니다. 화면을 넓히는 편집에서는 끄세요.",
  },
  {
    label: "몸이 향한 방향",
    text: "Keep the woman turned in exactly the same direction as in the original.",
    note: "앞·옆·뒷모습 어디에나 켜 두어도 됩니다. 몸을 돌리는 편집에서만 끄세요.",
  },
  {
    label: "자세 · 위치 · 체형 · 비율 · 손",
    text: "Keep her pose, position, body shape, proportions, and hands exactly as they are.",
    note: "자세를 바꾸는 편집에서는 끄세요.",
  },
  {
    label: "얼굴 · 표정 · 시선 · 머리 모양 · 피부색",
    text: "Keep her face, expression, gaze, hairstyle, and skin tone unchanged.",
    note: "얼굴이 안 보이는 뒷모습 사진에서는 끄세요. 켜면 얼굴을 보이려고 돌려세울 수 있습니다. 머리 모양이나 표정을 바꿀 때도 끄세요.",
  },
  {
    label: "인물 조명을 새 배경에 맞추기",
    text: "Match the lighting on the woman to the new background.",
    note: "배경을 켜고 끄면 함께 켜지고 꺼집니다. 배경을 그대로 둘 때 켜면 배경이 바뀔 수 있습니다. 피부색을 지키라는 항목과 조금 부딪힙니다.",
  },
  // "above" 가 앞의 문장을 모두 가리키게 마지막에 둔다
  {
    label: "위에서 말하지 않은 나머지 전부",
    text: "Keep everything not mentioned above unchanged.",
    note: "늘 켜 두어도 됩니다. 테두리가 남은 누끼 사진에서는 테두리까지 지킬 수 있으니, 바꿀 것의 자유 칸에 테두리를 지우라고 적으세요.",
  },
];

// 배경을 켜고 끄면 조명 항목도 함께 켜고 끈다 — 각 목록에서의 자리
export const BACKGROUND = CHANGE_ITEMS.findIndex((item) => item.target === "the background");
export const LIGHTING = KEEP_ITEMS.findIndex((item) => item.text.includes("new background"));

/** 자유롭게 적은 문장 — 꺼도 적은 내용은 남아 있다 */
export type Extra = { on: boolean; value: string };

/** 바꿀 것 — items 는 CHANGE_ITEMS 순서(끈 항목도 적은 내용은 남아 있다), extra 는 자유롭게 적은 문장들 */
export type ChangeForm = { items: { on: boolean; value: string }[]; extra: Extra[] };

/** 지킬 것 — on 은 KEEP_ITEMS 순서 */
export type KeepForm = { on: boolean[] };

/** 자유 문장들에서 지시문에 넣을 글 — 켠 것만. */
const extraText = (extra: Extra[]) => extra.map(({ on, value }) => (on ? value.trim() : ""));

/** 항목에 맞지 않고 남은 줄로 자유 문장들을 만든다 — 한 줄이 켠 문장 하나, 남은 줄이 없으면 끈 빈 칸 하나. */
function toExtra(lines: string[]): Extra[] {
  const found = lines.map((line) => line.trim()).filter(Boolean);
  return found.length ? found.map((value) => ({ on: true, value })) : [{ on: false, value: "" }];
}

/**
 * 바꿀 것을 지시문으로 만든다 — 켰지만 내용이 빈 항목은 뺀다.
 * @param form 항목과 자유 문장
 * @returns 한 줄에 한 문장씩 적은 지시문
 */
export function changeText(form: ChangeForm): string {
  const lines = form.items.map(({ on, value }, i) => {
    const typed = value.trim().replace(/\.$/, "");
    return on && typed ? `Change ${CHANGE_ITEMS[i].target} to ${typed}.` : "";
  });
  return [...lines, ...extraText(form.extra)].filter(Boolean).join("\n");
}

/**
 * 지킬 것을 지시문으로 만든다.
 * @param form 켠 항목
 * @returns 한 줄에 한 문장씩 적은 지시문
 */
export function keepText(form: KeepForm): string {
  return KEEP_ITEMS.filter((_, i) => form.on[i])
    .map((item) => item.text)
    .join("\n");
}

/**
 * 지시문을 바꿀 것의 항목으로 나눈다 — 틀에 맞는 줄은 그 항목을 켜고, 나머지 줄은 자유 문장에 둔다.
 * @param text 저장해 두었거나 결과를 만들 때 쓴 지시문
 */
export function parseChange(text: string): ChangeForm {
  const items = CHANGE_ITEMS.map(() => ({ on: false, value: "" }));
  const rest = text.split(/\r?\n/).filter((line) => {
    for (const [i, item] of CHANGE_ITEMS.entries()) {
      const found = line.match(new RegExp(`^\\s*(?:-\\s*)?change ${item.pattern} to (.+)$`, "i"));
      if (!found || items[i].on) continue;
      items[i] = { on: true, value: found[1].trim().replace(/\.$/, "") };
      return false;
    }
    return true;
  });
  return { items, extra: toExtra(rest) };
}

/**
 * 지킬 것의 지시문을 항목과 나머지 줄로 나눈다 — 항목과 같은 줄은 그 항목을 켠다.
 * @param text 저장해 두었거나 결과를 만들 때 쓴 지시문
 * @returns on 은 KEEP_ITEMS 순서, rest 는 항목에 맞지 않는 줄
 */
function splitKeep(text: string): { on: boolean[]; rest: string[] } {
  const on = KEEP_ITEMS.map(() => false);
  const rest = text.split(/\r?\n/).filter((line) => {
    const bare = line.trim().replace(/^-\s*/, "").replace(/\.$/, "");
    const i = KEEP_ITEMS.findIndex((item) => item.text === `${bare}.`);
    if (i >= 0) on[i] = true;
    return i < 0;
  });
  return { on, rest };
}

/**
 * 지시문을 지킬 것의 항목으로 나눈다 — 항목과 같은 줄은 그 항목을 켜고, 나머지 줄은 버린다.
 * @param text 저장해 두었거나 결과를 만들 때 쓴 지시문
 */
export const parseKeep = (text: string): KeepForm => ({ on: splitKeep(text).on });

/**
 * 지시문 한 벌(바꿀 것 · 지킬 것)을 화면의 칸으로 나눈다 — 지킬 것에서 항목에 맞지 않는 줄은 버리지 않고
 * 바꿀 것의 자유 문장으로 옮긴다(모델은 두 글을 이어 붙인 하나의 지시문으로 읽는다).
 * @param change 바꿀 것의 지시문
 * @param keep 지킬 것의 지시문
 */
export function parsePrompt(change: string, keep: string): { change: ChangeForm; keep: KeepForm } {
  const { on, rest } = splitKeep(keep);
  return { change: parseChange([change, ...rest].join("\n")), keep: { on } };
}

/**
 * 입력한 그대로(끈 항목과 끈 자유 문장까지) 브라우저에 둘 글로 만든다.
 * @param form 바꿀 것 또는 지킬 것
 */
export const storeForm = (form: ChangeForm | KeepForm) => JSON.stringify(form);

/**
 * 브라우저에 둔 글에서 바꿀 것을 되살린다 — 항목 수가 달라졌으면 모자란 자리는 끈 빈 항목으로 채운다.
 * storeForm 으로 만든 글이 아니면 완성된 지시문으로 보고 항목으로 나눈다.
 * @param stored 브라우저에 둔 글
 */
export function restoreChange(stored: string): ChangeForm {
  try {
    const form = JSON.parse(stored) as Partial<ChangeForm>;
    return {
      items: CHANGE_ITEMS.map((_, i) => form.items?.[i] ?? { on: false, value: "" }),
      extra: form.extra?.length ? form.extra : toExtra([]),
    };
  } catch {
    return parseChange(stored);
  }
}

/**
 * 브라우저에 둔 글에서 지킬 것을 되살린다 — 항목 수가 달라졌으면 모자란 자리는 끈 항목으로 채운다.
 * storeForm 으로 만든 글이 아니면 완성된 지시문으로 보고 항목으로 나눈다.
 * @param stored 브라우저에 둔 글
 */
export function restoreKeep(stored: string): KeepForm {
  try {
    const form = JSON.parse(stored) as Partial<KeepForm>;
    return { on: KEEP_ITEMS.map((_, i) => form.on?.[i] ?? false) };
  } catch {
    return parseKeep(stored);
  }
}
