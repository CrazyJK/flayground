// 사진 합성의 지시문 문장과 조립

import type { Extra } from "../edit/promptForm";

// "글자 제거" 를 켜면 지시문에 붙이는 문장
export const REMOVE_TEXT =
  "Remove all text, captions, logos and watermarks from the image, and fill those areas naturally with the surrounding background.";
// 오려 붙이기 지시문에 늘 넣는 문장 — 대상의 끊긴 곳(잘린 머리카락·몸)을 장면에 이어 그리게 한다
const EXTEND_CUT =
  "Where the subject is cut off or fades out, extend the hair and body naturally so they continue and blend into the scene, leaving no straight cut edge.";
// "머리 모양 맞추기" 를 켜면 지시문에 넣는 문장 — 대상의 머리카락과 배경에 있던 머리카락이 만나는 곳을 한 머리로 잇게 한다
export const MATCH_HAIR =
  "Where the subject's hair meets hair already in the scene, blend them into one natural hairstyle with matching color, length and flow, leaving no visible seam.";
// 어느 방식의 지시문에나 늘 넣는 문장 — 배경의 모자이크와 그 둘레는 다시 그리지 않고 그대로 두게 한다
const KEEP_MOSAIC =
  "Where the scene has mosaic (pixelated) areas, leave those areas and their immediate surroundings exactly as they are: do not redraw, sharpen, smooth or remove them.";
// 배경 사진을 지운 것이 있으면 지시문에 붙이는 문장
export const FILL_ERASED =
  "Fill the blank white areas naturally so they match the surrounding scene.";

/** 위치를 정하는 방식 — 지시문(글로) · 상자(배경 위에 그린 상자) · 오려 붙이기(오려 낸 대상을 배경에 놓음) */
export type Mode = "text" | "box" | "paste";

/**
 * 지시문을 조립할 입력 칸의 값 — 비어 있어도 된다. extra 는 한 문장씩 적는 추가 지시 칸들(켠 것만 지시문에 들어가고,
 * 꺼도 적은 내용은 남는다)
 */
export type Fields = { subject: string; where: string; pose: string; extra: Extra[] };

/**
 * 방식과 입력 칸으로 모델에 넘길 영어 지시문을 조립한다.
 * @param mode 위치를 정하는 방식
 * @param f 입력 칸의 값
 * @param tilted 상자 방식에서 배경의 상자를 기울였는지 — 기울였으면 그 각도에 맞추라고 덧붙인다
 * @param hair 대상과 배경의 머리 모양을 자연스럽게 잇게 할지 — 켜면 머리 모양을 그대로 두라는 말을 빼고
 *   `MATCH_HAIR` 를 넣는다
 * @returns 지시문
 */
export function buildPrompt(mode: Mode, f: Fields, tilted: boolean, hair: boolean): string {
  const subject = f.subject.trim();
  const where = f.where.trim();
  const pose = f.pose.trim();
  // 켠 추가 지시만 한 문장씩 잇는다 — 문장 부호 없이 끝나면 마침표를 붙여 다음 문장과 붙지 않게 한다
  const extra = f.extra
    .map((x) => (x.on ? x.value.trim() : ""))
    .filter(Boolean)
    .map((text) => ` ${/[.!?]$/.test(text) ? text : `${text}.`}`)
    .join("");
  if (mode === "paste") {
    return (
      "The subject in this photo was pasted in from another photo. Blend it naturally into the scene: " +
      "match the lighting direction, color tone, sharpness and grain of the background and add realistic " +
      "contact shadows. " +
      // 붙인 얼굴·몸과 배경에 있던 사람의 피부색이 달라 이어 붙인 티가 나지 않게 — 붙인 쪽은 그대로 두고(변형을
      // 줄인다) 배경에 있던 피부를 붙인 쪽 색에 맞춘다
      "The pasted subject's skin is the skin tone reference: do not change its color. Recolor the skin " +
      "that was already in the scene and now belongs to the same person, such as the neck, body and " +
      "hands, to that reference tone so the skin looks continuous, like one person. " +
      // 끊긴 곳은 늘 이어 그리게 하므로 머리 모양·배경은 "그대로" 라고 못 박지 않는다
      `Keep the subject's position, size, pose, face and clothing the same. ${EXTEND_CUT}` +
      (hair ? ` ${MATCH_HAIR}` : "") +
      ` Keep the rest of the background unchanged. ${KEEP_MOSAIC}` +
      // 얼굴을 지키라는 말을 끝에 한 번 더 — 앞의 긴 문장만으로는 얼굴이 바뀌는 일이 있어 짧게 따로 적는다
      " Keep her face." +
      extra
    );
  }
  const who = subject || "the person";
  const posed = pose ? ` Pose: ${pose}.` : "";
  // 넣을 대상을 적지 않으면 인물로 보고 얼굴·옷을 지키게 한다
  const keep = subject
    ? " Keep its shape, colors and details the same as in image 2."
    : ` Keep the person's face, ${hair ? "" : "hairstyle, "}body shape and clothing the same as in image 2.`;
  const scene =
    ` Keep the scene of image 1 unchanged. ${KEEP_MOSAIC} Match the lighting, color tone and perspective` +
    " of the scene and add natural shadows so it looks photographed there." +
    (hair ? ` ${MATCH_HAIR}` : "");
  if (mode === "box")
    return (
      `Place ${who} from image 2 into image 1, inside the red rectangle, scaled to fit it${
        tilted ? " and tilted to the same angle as the rectangle" : ""
      }.` +
      posed +
      " Remove the red rectangle completely from the result." +
      keep +
      scene +
      extra
    );
  return (
    `Place ${who} from image 2 into the scene of image 1.` +
    (where ? ` Position: ${where}.` : "") +
    posed +
    keep +
    scene +
    extra
  );
}
