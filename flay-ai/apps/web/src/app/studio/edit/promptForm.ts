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
    note: "카메라 각도를 바꾸거나 화면을 넓히는 편집에서는 끄세요. 켜 두면 경계를 사진 밖까지 늘려도 여백을 채우지 않을 수 있습니다 — 그때는 아래 항목으로 바꿔 켜세요.",
  },
  // 위 항목에서 "framing, crop" 을 뺀 것 — 구도·잘림을 지키라고 하면 사진 밖 여백을 채우지 않는다
  {
    label: "카메라 각도 · 원근 · 인물 자리와 크기 (화면을 넓힐 때)",
    text: "Keep the same camera angle and perspective as the original, and keep the people at the same position and size in the image.",
    note: "경계를 사진 밖까지 늘려 여백을 채우는 편집에서 위의 구도 항목 대신 켜세요. 위 항목과는 하나만 켜집니다.",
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
  // 자세와 체형, 얼굴 생김새와 표정·머리 모양은 따로 둔다 — 몸매나 얼굴형만 바꿀 때 나머지는 지키게
  {
    label: "자세 · 위치 · 손",
    text: "Keep her pose, position, and hands exactly as they are.",
    note: "자세를 바꾸는 편집에서는 끄세요.",
  },
  {
    label: "체형 · 비율",
    text: "Keep her body shape and proportions exactly as they are.",
    note: "몸매를 바꾸는 편집에서는 끄세요.",
  },
  {
    label: "얼굴 생김새",
    text: "Keep her face unchanged.",
    note: "얼굴이 안 보이는 뒷모습 사진에서는 끄세요. 켜면 얼굴을 보이려고 돌려세울 수 있습니다. 얼굴형을 바꿀 때도 끄세요.",
  },
  {
    label: "표정 · 시선 · 머리 모양 · 피부색",
    text: "Keep her expression, gaze, hairstyle, and skin tone unchanged.",
    note: "얼굴이 안 보이는 뒷모습 사진에서는 끄세요. 켜면 얼굴을 보이려고 돌려세울 수 있습니다. 머리 모양이나 표정을 바꿀 때도 끄세요.",
  },
  {
    label: "인물 조명을 새 배경에 맞추기",
    text: "Match the lighting on the woman to the new background.",
    note: "배경을 켜고 끄면 함께 켜지고 꺼집니다. 배경을 그대로 둘 때 켜면 배경이 바뀔 수 있습니다. 피부색을 지키라는 항목과 조금 부딪힙니다.",
  },
  // 지키라는 말은 아니지만 늘 같은 문장을 켜고 끄는 것이라 여기에 둔다 — 선명 LoRA 가 알아듣는 문장이고 LoRA 없이도 듣는다
  {
    label: "선명하게 (4K 로 올리기)",
    text: "Upscale this picture to 4K resolution.",
    note: "흐린 사진을 또렷하게 합니다. 선명 LoRA 없이도 듣습니다. 선명 LoRA 와 함께 쓰면 더 또렷해지지만 얼굴이 다시 그려질 수 있습니다.",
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
// 구도 항목과 화면을 넓힐 때 쓰는 항목 — 서로 반대 뜻이라 하나를 켜면 다른 하나를 끈다
export const FRAMING = KEEP_ITEMS.findIndex((item) => item.text.includes("framing"));
export const WIDE = KEEP_ITEMS.findIndex((item) => item.text.includes("position and size"));
// 선명하게 항목
export const SHARP = KEEP_ITEMS.findIndex((item) => item.text.startsWith("Upscale"));
// 한 항목이던 것을 둘로 나눈 항목들 — 자세와 체형, 얼굴 생김새와 표정·머리 모양
const POSE = KEEP_ITEMS.findIndex((item) => item.text.includes("pose"));
const SHAPE = KEEP_ITEMS.findIndex((item) => item.text.includes("body shape"));
const FACE = KEEP_ITEMS.findIndex((item) => item.text.includes("her face"));
const LOOK = KEEP_ITEMS.findIndex((item) => item.text.includes("expression"));
// 나누기 전의 문장 — 그때 만든 결과와 저장한 지시문에서 만나면 나뉜 두 항목을 함께 켠다
const MERGED: [string, number[]][] = [
  [
    "Keep her pose, position, body shape, proportions, and hands exactly as they are.",
    [POSE, SHAPE],
  ],
  ["Keep her face, expression, gaze, hairstyle, and skin tone unchanged.", [FACE, LOOK]],
];

/** 자유롭게 적은 문장 — 꺼도 적은 내용은 남아 있다. label 은 사용자가 붙인 칸 이름(화면에서만 쓰고 지시문에는 들어가지 않는다) */
export type Extra = { on: boolean; value: string; label?: string };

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
 * 지킬 것의 지시문을 항목과 나머지 줄로 나눈다 — 항목과 같은 줄은 그 항목을 켠다(둘로 나누기 전의 문장은 두 항목을).
 * @param text 저장해 두었거나 결과를 만들 때 쓴 지시문
 * @returns on 은 KEEP_ITEMS 순서, rest 는 항목에 맞지 않는 줄
 */
function splitKeep(text: string): { on: boolean[]; rest: string[] } {
  const on = KEEP_ITEMS.map(() => false);
  const rest = text.split(/\r?\n/).filter((line) => {
    const bare = line.trim().replace(/^-\s*/, "").replace(/\.$/, "");
    const i = KEEP_ITEMS.findIndex((item) => item.text === `${bare}.`);
    const found = i >= 0 ? [i] : (MERGED.find(([was]) => was === `${bare}.`)?.[1] ?? []);
    for (const at of found) on[at] = true;
    return !found.length;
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

/** 문장을 견줄 때 쓰는 꼴 — 앞뒤 공백과 끝의 마침표는 보지 않는다. */
const bare = (text: string) => text.trim().replace(/\.$/, "");

/**
 * 지금 칸을 그대로 둔 채 결과를 만들 때 쓴 지시문에 맞춰 켜고 끈다 — 적어 둔 내용 · 칸 이름 · 끈 칸은 지우지 않는다.
 * 항목과 자유 문장 모두 내용이 같은 것만 켜고 나머지는 끄며, 지금 칸에서 찾지 못한 문장은 자유 문장 끝에 켠 칸으로 더한다
 * (이름 없는 빈 칸이 있으면 그 칸에 적는다). 항목은 내용이 비어 있으면 그 자리에 채우고, 다른 내용이 적혀 있으면
 * 그 내용을 둔 채 끄고 "Change … to …." 한 문장을 자유 문장으로 더한다.
 * @param current 화면에 있는 바꿀 것
 * @param used 결과를 만들 때 쓴 지시문을 항목으로 나눈 것(parsePrompt 의 change)
 * @returns 화면에 둘 바꿀 것 — 켠 것을 모으면 결과를 만들 때의 문장들이 된다(순서는 지금 칸의 순서)
 */
export function matchChange(current: ChangeForm, used: ChangeForm): ChangeForm {
  // 지금 칸에서 찾아야 할 문장들 — 찾은 것은 빼고, 끝까지 남은 것은 새 칸이 된다
  const lines = used.extra.filter((x) => x.on && x.value.trim()).map((x) => x.value.trim());
  const items = current.items.map((item, i) => {
    const want = used.items[i];
    if (!want?.on) return { ...item, on: false };
    if (!bare(item.value)) return { on: true, value: want.value };
    if (bare(item.value) === bare(want.value)) return { ...item, on: true };
    lines.push(`Change ${CHANGE_ITEMS[i].target} to ${bare(want.value)}.`);
    return { ...item, on: false };
  });
  const extra = current.extra.map((x) => {
    const at = lines.findIndex((line) => bare(line) === bare(x.value));
    if (at < 0) return { ...x, on: false };
    lines.splice(at, 1);
    return { ...x, on: true };
  });
  for (const value of lines) {
    const empty = extra.findIndex((x) => !x.value.trim() && !x.label);
    if (empty >= 0) extra[empty] = { on: true, value };
    else extra.push({ on: true, value });
  }
  return { items, extra };
}

/** 이전에 쓴 지시문에서 칸마다 고를 수 있는 내용 — items 는 CHANGE_ITEMS 순서(to 다음에 온 내용), extra 는 자유 문장 */
export type UsedValues = { items: string[][]; extra: string[] };

/**
 * 이전에 쓴 지시문들을 칸별로 나눠, 칸마다 고를 수 있는 내용을 모은다 — 같은 내용은 한 번만, 받은 순서대로.
 * @param changes 결과를 만들 때 쓴 지시문(바꿀 것)들 — 최근 것부터
 * @param skip 목록에 넣지 않을 자유 문장(화면이 스스로 붙이는 문장)
 */
export function usedValues(changes: string[], skip: string[] = []): UsedValues {
  const items: string[][] = CHANGE_ITEMS.map(() => []);
  const extra: string[] = [];
  const add = (list: string[], value: string) => {
    if (bare(value) && !list.some((x) => bare(x) === bare(value))) list.push(value);
  };
  for (const text of changes) {
    const form = parseChange(text);
    form.items.forEach((item, i) => item.on && add(items[i], item.value));
    for (const x of form.extra) if (x.on && !skip.includes(x.value)) add(extra, x.value);
  }
  return { items, extra };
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
 * 가운데에 있는 넓힐 때 항목 · 선명하게 항목이 없던 때에 둔 글(항목이 7개 · 8개)은 그 자리에 끈 항목을 끼워
 * 뒤 항목들이 밀리지 않게 하고, 자세·얼굴 항목을 둘로 나누기 전에 둔 글(9개)은 나뉜 두 항목이 그때의 상태를 잇게 한다.
 * storeForm 으로 만든 글이 아니면 완성된 지시문으로 보고 항목으로 나눈다.
 * @param stored 브라우저에 둔 글
 */
export function restoreKeep(stored: string): KeepForm {
  try {
    const form = JSON.parse(stored) as Partial<KeepForm>;
    const on = [...(form.on ?? [])];
    if (on.length === 7) on.splice(WIDE, 0, false);
    if (on.length === 8) on.splice(on.length - 1, 0, false); // 선명하게 — 마지막 항목 바로 앞
    if (on.length === 9) {
      on.splice(SHAPE, 0, on[POSE]);
      on.splice(LOOK, 0, on[FACE]);
    }
    return { on: KEEP_ITEMS.map((_, i) => on[i] ?? false) };
  } catch {
    return parseKeep(stored);
  }
}
