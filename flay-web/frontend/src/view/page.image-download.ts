import StringUtils from '@lib/common/StringUtils';
import ApiClient from '@lib/services/ApiClient';
import FlayAction from '@lib/services/FlayAction';
import './inc/Page';
import './page.image-download.scss';

class Page {
  start() {
    document.querySelector('#openFolderBtn')!.addEventListener('click', (e) => FlayAction.explore((e.target as HTMLElement).textContent));

    document.querySelector('#pageUrl')!.addEventListener('change', () => this.runDownload());
  }

  async runDownload() {
    const searchParams = new URLSearchParams({
      pageUrl: (document.querySelector('#pageUrl') as HTMLInputElement).value,
      downloadDir: (document.querySelector('#downloadDir') as HTMLInputElement).value,
      folderName: (document.querySelector('#folderName') as HTMLInputElement).value,
      titlePrefix: (document.querySelector('#titlePrefix') as HTMLInputElement).value,
      titleCssQuery: (document.querySelector('#titleCssQuery') as HTMLInputElement).value,
      minimumKbSize: (document.querySelector('#minimumKbSize') as HTMLInputElement).value,
    });

    const footer = document.querySelector('main > footer')!;
    let imageInfo: unknown;
    try {
      imageInfo = await ApiClient.post('/images/page-download?' + searchParams.toString(), {});
      if (!imageInfo) throw new Error('응답이 없습니다');
    } catch (error) {
      console.error('Error downloading page images:', error);
      this.#showError(footer, error instanceof Error ? error.message : String(error));
      return;
    }
    const { imageFiles, imageUrls, localPath, message, result } = imageInfo as {
      imageFiles: string[];
      imageUrls: string[];
      localPath: string;
      message: string;
      pageUrl: string;
      result: boolean;
    };
    if (result) {
      document.querySelector('#openFolderBtn')!.textContent = localPath;
      document.querySelector('#fileList')!.innerHTML = imageFiles
        .map((file) => {
          return `<li>${StringUtils.escapeHtml(file.split('\\').pop() ?? '')}</li>`;
        })
        .join('');
      document.querySelector('#images')!.innerHTML = imageUrls
        .map((url) => {
          return `<li><img src="${StringUtils.escapeHtml(url)}" title="${StringUtils.escapeHtml(url.split('/').pop() ?? '')}"></li>`;
        })
        .join('');
      footer.innerHTML = `<label>${imageFiles.length} downloaded. ${imageUrls.length} images</label>`;
    } else {
      this.#showError(footer, message);
    }
  }

  /**
   * 하단에 오류 문구를 표시한다.
   *
   * @param footer - 표시할 영역
   * @param message - 오류 문구
   */
  #showError(footer: Element, message: string): void {
    footer.innerHTML = `<label style="color:red">${StringUtils.escapeHtml(message)}</label>`;
  }
}

new Page().start();
