import DateUtils from '@lib/common/DateUtils';
import StringUtils from '@lib/common/StringUtils';
import type { ActressItem, CrawlingItem, DownloadItem, LinkItem, VideoInfo } from './types';

/**
 * 외부에서 온 문자열을 HTML 본문·속성에 넣을 수 있게 바꿉니다.
 * @param text 원본 문자열
 * @returns 이스케이프한 문자열
 */
const esc = (text: string): string => StringUtils.escapeHtml(text);

/**
 * HTML 템플릿 생성 메서드
 * @param data - 크롤링된 아이템 데이터
 * @param video - 비디오 정보 (null이면 비디오 없음)
 * @returns 생성된 HTML 문자열
 */
export function generateItemHTML(data: CrawlingItem, video: VideoInfo): string {
  return `
    <div class="cover">
      <img src="${esc(data.cover)}">
    </div>
    <div class="opus" title="opus">
      <label data-href="${esc(data.opus.href)}">${esc(data.opus.text)}</label>
    </div>
    <div class="video" title="video info">
      ${
        !video || video.error
          ? ''
          : ` <label>${video.rank}<sub>rank</sub></label>
              <label>${video.play}<sub>play</sub></label>
              <label>${DateUtils.format(video.lastModified ?? '', 'yyyy-MM-dd')}<sub>modi.</sub></label>`
      }
    </div>
    <div class="release" title="release">
      <label>${esc(data.release)}</label>
    </div>
    <div class="title" title="title">
      <label>${esc(data.title)}</label>
    </div>
    <div class="tags" title="tags">
      ${data.tagList.map((tag: LinkItem) => `<label data-href="${esc(tag.href)}">${esc(tag.text)}</label>`).join('')}
    </div>
    <div class="actress-list" title="actress">
      ${data.actressList.map((actress: ActressItem) => `<label data-href="${esc(actress.href)}" title="${esc(actress.text)}">${esc(actress.fav ?? '')}<span class="eng" title="english name. click to search">${esc(actress.eng ?? '')}</span> <span class="jap" title="japanese name. click to copy">${esc(actress.jap ?? '')}</span></label>`).join('')}
    </div>
    <div class="download-list" title="download. click to copy">
      ${data.downloadList.map((download: DownloadItem) => `<label data-href="${esc(download.href)}">${esc(download.type)} ${esc(download.text)}</label>`).join('')}
    </div>
    <div class="posted" title="posted">
      <label data-href="${esc(data.posted.href)}">${esc(data.posted.text)} <sub>posted</sub></label>
    </div>
  `;
}
