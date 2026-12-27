/** 재생 이력을 날짜별로 묶기 */
import { formatDate } from "../../_lib/format";
import { getHistoriesByAction } from "../../_lib/query";

const NINE_HOURS = 9 * 60 * 60 * 1000;

/** 기록할 날짜(yyyy-MM-dd). 아침 9시 전은 전날로 친다 */
export const refDate = (time: number | string): string =>
  formatDate(new Date(time).getTime() - NINE_HOURS, "yyyy-MM-dd");

/** 날짜별로 재생한 품번. 같은 날 여러 번 재생한 작품은 한 번만 센다 */
export async function getPlaysByDay(): Promise<Map<string, string[]>> {
  const days = new Map<string, string[]>();
  for (const { date, opus } of await getHistoriesByAction("PLAY")) {
    const day = refDate(date);
    const opusList = days.get(day);
    if (!opusList) days.set(day, [opus]);
    else if (!opusList.includes(opus)) opusList.push(opus);
  }
  return days;
}
