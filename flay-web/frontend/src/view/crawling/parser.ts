import DateUtils from '@lib/common/DateUtils';
import DOMManager from './DOMManager';
import type { CrawlingItem } from './types';

const domParser = new DOMParser();
const domManager = new DOMManager();

/**
 * 크롤링한 목록 페이지 HTML 에서 게시물 요소를 고릅니다.
 * @param html 목록 페이지 HTML
 * @returns 게시물 요소 목록
 */
export function selectPostList(html: string): Element[] {
  const doc = domParser.parseFromString(html, 'text/html');
  return Array.from(doc.querySelectorAll('#content > div > div > div:nth-child(2) > div > div'));
}

/**
 * 게시물 요소 하나를 아이템 데이터로 바꿉니다.
 * @param div 게시물 요소
 * @param srcPageNo 이 게시물을 가져온 소스 페이지 번호
 * @returns 아이템 데이터
 */
export function toCrawlingItem(div: Element, srcPageNo: number): CrawlingItem {
  const elementOfImg = div.querySelector('img.cover') as HTMLImageElement;
  const elementOfOpus = div.querySelector('.card-content h3.title a') as HTMLAnchorElement;
  const elementOfPost = div.querySelector('.card-content p.subtitle a') as HTMLAnchorElement;
  const nodeListOfTags = div.querySelectorAll('.tags a');
  const existsTag = div.querySelector('.tag') !== null;
  const elementOfSubtitle = div.querySelector(`.card-content > p:nth-child(${existsTag ? 4 : 3})`) as HTMLAnchorElement;
  const elementOfRelease = div.querySelector(`.card-content > p:nth-child(${existsTag ? 5 : 4})`) as HTMLParagraphElement;
  const nodeListOfActress = div.querySelectorAll('.card-content > div.mb-2.buttons.are-small > a');
  const nodeListOfDownload = div.querySelectorAll('.card-content > div.is-uppercase.has-text-weight-bold.buttons > a');

  return {
    opus: { text: domManager.getText(elementOfOpus), href: domManager.getHref(elementOfOpus) },
    cover: elementOfImg?.src ?? '',
    release: DateUtils.format(domManager.getText(elementOfRelease)?.replace('Release date:', '') ?? '', 'yyyy.MM.dd'),
    posted: { text: DateUtils.format(domManager.getText(elementOfPost), 'yyyy-MM-dd'), href: domManager.getHref(elementOfPost) },
    title: domManager.getText(elementOfSubtitle),
    actressList: Array.from(nodeListOfActress).map((element) => {
      const a = element as HTMLAnchorElement;
      return { text: domManager.getText(a), href: domManager.getHref(a) };
    }),
    downloadList: Array.from(nodeListOfDownload).map((element) => {
      const a = element as HTMLAnchorElement;
      return {
        text: domManager.getText(a),
        href: domManager.getHref(a),
        type: Array.from(a.querySelectorAll('.tooltip'))
          ?.map((tip) => (tip as HTMLElement).dataset.tooltip)
          .join(','),
      };
    }),
    tagList: Array.from(nodeListOfTags).map((a: Element) => ({
      text: domManager.getText(a as HTMLElement),
      href: domManager.getHref(a as HTMLElement),
    })),
    srcPageNo,
  };
}
