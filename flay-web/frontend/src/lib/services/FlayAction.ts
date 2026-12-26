import ApiClient, { ApiClientOptions } from '@lib/services/ApiClient';
import { Actress, Studio, Video } from '@lib/services/FlayFetch';

// 콜백 함수 타입 정의
type SuccessCallback<T = unknown> = (data?: T) => void;
type ErrorCallback = (error?: { message: string; [key: string]: unknown }) => void;

/**
 * 배우 정보를 저장한다(PUT /info/actresses).
 *
 * @param actress - 저장할 배우 정보
 * @param callback - 성공 시 콜백
 * @param failCallback - 실패 시 콜백
 * @returns 요청 완료 Promise
 */
const putActress = (actress: Partial<Actress>, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
  return action('/info/actresses', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(actress) }, callback, failCallback);
};

export default {
  play: (opus: string, time = -1, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/flays/' + encodeURIComponent(opus) + '/play?seekTime=' + time, { method: 'POST' }, callback, failCallback);
  },
  editSubtitles: (opus: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/flays/' + encodeURIComponent(opus) + '/edit', { method: 'POST' }, callback, failCallback);
  },
  explore: (filepath: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/flays/open-folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: filepath }) }, callback, failCallback);
  },
  setFavorite: (name: string, checked: boolean, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/info/actresses/' + encodeURIComponent(name) + '/favorite', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checked }) }, callback, failCallback);
  },
  setRank: (opus: string, rank: number, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/info/videos/' + encodeURIComponent(opus) + '/rank', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rank }) }, callback, failCallback);
  },
  setLike: (opus: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/info/videos/' + encodeURIComponent(opus) + '/like', { method: 'PUT' }, callback, failCallback);
  },
  toggleTag: (opus: string, tagId: number, checked: boolean, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/info/videos/' + encodeURIComponent(opus) + '/tags/' + tagId, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checked }) }, callback, failCallback);
  },
  newTag: (tagName: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action(
      '/info/tags',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: -1, name: tagName, description: '' }),
      },
      callback,
      failCallback
    );
  },
  newTagOnOpus: (tagName: string, opus: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action(
      '/info/tags?opus=' + encodeURIComponent(opus),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: -1, name: tagName, description: '' }),
      },
      callback,
      failCallback
    );
  },
  updateTag: (tag: { id: number; name: string; description: string }, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action(
      '/info/tags',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tag),
      },
      callback,
      failCallback
    );
  },
  putTag: (id: number, group: string, name: string, desc: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action(
      '/info/tags',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id, group: group, name: name, description: desc }),
      },
      callback,
      failCallback
    );
  },
  deleteTag: (id: number, name: string, desc: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action(
      '/info/tags',
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id, name: name, description: desc }),
      },
      callback,
      failCallback
    );
  },
  setComment: (opus: string, comment: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/info/videos/' + encodeURIComponent(opus) + '/comment', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ comment: comment + ' ' }) }, callback, failCallback);
  },
  renameFlay: (studio: string, opus: string, title: string, actress: string, release: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action(
      '/flays/' + encodeURIComponent(opus),
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studio: studio, opus: opus, title: title, actressList: actress.split(','), release: release }),
      },
      callback,
      failCallback
    );
  },
  putActress,
  putStudio: (studio: Partial<Studio>, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action(
      '/info/studios',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(studio),
      },
      callback,
      failCallback
    );
  },
  listOfStudio: (callback?: SuccessCallback<string[]>, failCallback?: ErrorCallback) => {
    return action<string[]>('/flays/search?groupBy=studio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sort: 'STUDIO' }) }, callback, failCallback);
  },
  putVideo: (video: Partial<Video>, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/info/videos', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(video) }, callback, failCallback);
  },
  reload: (callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/batches/reload', { method: 'POST' }, callback, failCallback);
  },
  batch: (operation: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/batches/operations/' + encodeURIComponent(operation), { method: 'POST' }, callback, failCallback);
  },
  batchSetOption: (option: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/batches/options/' + encodeURIComponent(option), { method: 'PUT' }, callback, failCallback);
  },
  batchGetOption: (type: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/batches/options/' + encodeURIComponent(type), { method: 'GET' }, callback, failCallback);
  },
  acceptCandidates: (opus: string, callback?: SuccessCallback, failCallback?: ErrorCallback) => {
    return action('/flays/' + encodeURIComponent(opus) + '/candidates/accept', { method: 'PATCH' }, callback, failCallback);
  },
  updateActress: putActress,
  subtitlesUrlIfFound: (opus: string, callback?: SuccessCallback<{ error: string; url: string }>, failCallback?: ErrorCallback) => {
    return action('/file/find/exists/subtitles?opus=' + encodeURIComponent(opus), {}, callback, failCallback);
  },
};

/**
 * fetch action
 *
 * @param url - API 엔드포인트 URL
 * @param requestInit - fetch 요청 옵션
 * @param callback - 성공 시 콜백 함수
 * @param failCallback - 실패 시 콜백 함수. 없으면 요청 실패 시 반환 Promise 가 거부된다
 */
async function action<T = unknown>(url: string, requestInit: ApiClientOptions, callback: SuccessCallback<T> = () => {}, failCallback?: ErrorCallback): Promise<void> {
  const method = requestInit.method ?? 'GET';
  let response: Response;
  try {
    // 4xx/5xx 와 네트워크 오류는 여기서 예외로 온다
    response = await ApiClient.getResponse(url, requestInit);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(method, url, message);
    showMessageBar(`[${method}] ${decodeURIComponent(url)} - ${message}`, true);
    if (!failCallback) throw error;
    failCallback({ message });
    return;
  }
  console.debug(url, response.ok, response.status, response);

  switch (response.status) {
    case 200:
      response
        .json()
        .then((data) => {
          callback(data);
        })
        .catch((error: unknown) => {
          console.error('Error parsing JSON:', error);
          failCallback?.({ message: error instanceof Error ? error.message : String(error) });
        });
      break;
    case 204:
      callback();
      break;
    default:
      throw new Error('정의 안된 status code');
  }

  showMessageBar(`[${method}] ${decodeURIComponent(url)} - ${response.status}`, false);
}

/**
 * 화면 오른쪽 아래에 요청 결과를 2초간 표시한다.
 *
 * @param text - 표시할 문구
 * @param isError - 실패 표시 여부
 */
function showMessageBar(text: string, isError: boolean): void {
  const messageBar = document.body.appendChild(document.createElement('label'));
  messageBar.classList.add('message-bar');
  messageBar.style.cssText = `
    position: fixed;
    right: 0;
    bottom: 0;
    background-color: var(--color-bg);
    box-shadow: var(--box-shadow) inset;
    padding: 0.5rem 1rem;
    font-weight: 400;
    z-index: 999;
  `;
  messageBar.textContent = text;
  messageBar.classList.toggle('error', isError);
  setTimeout(() => {
    messageBar.remove();
  }, 1000 * 2);
}
