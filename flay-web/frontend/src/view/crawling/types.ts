export interface LinkItem {
  text: string;
  href: string;
}

export interface DownloadItem extends LinkItem {
  type: string;
}

export interface VideoInfo {
  error?: boolean;
  rank?: number;
  play?: number;
  lastModified?: number;
}

export interface ActressItem extends LinkItem {
  eng?: string;
  jap?: string;
  fav?: string;
}

export interface CrawlingItem {
  opus: LinkItem;
  cover: string;
  release: string;
  posted: LinkItem;
  title: string;
  actressList: ActressItem[];
  downloadList: DownloadItem[];
  tagList: LinkItem[];
  srcPageNo: number; // 이 아이템을 가져온 소스 페이지 번호(다시 요청 시 교체 범위 식별용)
}
