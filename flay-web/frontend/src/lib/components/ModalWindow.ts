import { nextWindowzIndex } from '@base/GroundConstant';
import GroundUI from '@base/GroundUI';
import FlayStorage from '@lib/storage/FlayStorage';
import { addResizeListener } from '@lib/browser/windowAddEventListener';
import windowButton from '@svg/windowButton';
import './ModalWindow.scss';

const OFFSET = 4; // 창의 가장자리 여백

/** 모달 윈도우 모드 타입 */
export type ModalMode = (typeof ModalWindow.MODE)[keyof typeof ModalWindow.MODE];

/** 모달 윈도우 가장자리 타입 */
export type ModalEdge = (typeof ModalWindow.EDGE)[keyof typeof ModalWindow.EDGE];

interface ModalWindowOptions {
  id?: string;
  top?: number;
  left?: number;
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  edges?: ModalEdge[];
  initialMode?: ModalMode;
}

interface ModalWindowStorageData {
  top?: number;
  left?: number;
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  edges?: ModalEdge[];
  initialMode?: ModalMode;
}

interface CustomTitleChangeEvent extends CustomEvent {
  detail: {
    title: string;
  };
}

export class ModalWindow extends GroundUI {
  static readonly MODE = {
    NORMAL: 'normal',
    MINIMIZE: 'minimize',
    MAXIMIZE: 'maximize',
    TERMINATE: 'terminate',
  } as const;

  static readonly EDGE = {
    TOP: 'top',
    LEFT: 'left',
    RIGHT: 'right',
    BOTTOM: 'bottom',
    CENTER: 'center',
    TOP_LEFT: 'top-left',
    TOP_RIGHT: 'top-right',
    BOTTOM_LEFT: 'bottom-left',
    BOTTOM_RIGHT: 'bottom-right',
  } as const;

  static readonly DEFAULT_OPTS: Required<ModalWindowOptions> = {
    id: '',
    top: 0,
    left: 0,
    width: 0,
    height: 0,
    minWidth: 200,
    minHeight: 100,
    edges: [],
    initialMode: ModalWindow.MODE.NORMAL,
  } as const;

  /** 타이틀 변경 요청 이벤트 */
  static readonly EVENT_CHANGE_TITLE = 'changeTitle';

  #top = 0; // 창의 상단 위치
  #left = 0; // 창의 좌측 위치
  #width = 0; // 창의 너비
  #height = 0; // 창의 높이
  #minWidth = 0; // 창의 최소 너비
  #minHeight = 0; // 창의 최소 높이
  #edges: ModalEdge[] = []; // 창의 위치를 고정시킬 엣지
  #initialMode: ModalMode = ModalWindow.MODE.NORMAL; // 창의 초기 모드

  #prevHeight = 0; // 창의 이전 높이
  #prevMinHeight = 0; // 창의 이전 최소 높이
  #prevClientX = 0; // 이전 클릭 위치
  #prevClientY = 0; // 이전 클릭 위치
  #containsEdgesCenter = false; // 엣지에 center가 포함되어 있는가

  #mode: string | null = ''; // 창의 동작 모드. 'move', 'top', 'left', 'right', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'
  #active = false; // 창의 동작 여부

  #titleSpan!: HTMLSpanElement; // 창의 제목
  #bodyPanel!: HTMLElement; // 창의 내용. 여기에 appendChild로 추가된 요소가 들어감
  #buttons!: HTMLElement; // 창의 버튼

  #titleBar_______!: HTMLElement; // 창의 타이틀
  #edgeTopLine____!: HTMLElement; // 창의 상단 엣지
  #edgeLeftLine___!: HTMLElement; // 창의 좌측 엣지
  #edgeRightLine__!: HTMLElement; // 창의 우측 엣지
  #edgeBottomLine_!: HTMLElement; // 창의 하단 엣지
  #edgeTopLeft____!: HTMLElement; // 창의 상단 좌측 엣지
  #edgeTopRight___!: HTMLElement; // 창의 상단 우측 엣지
  #edgeBottomLeft_!: HTMLElement; // 창의 하단 좌측 엣지
  #edgeBottomRight!: HTMLElement; // 창의 하단 우측 엣지

  #rafId: number | null = null; // requestAnimationFrame ID
  #needsUpdate = false; // 업데이트가 필요한지 여부

  /** document 의 mousemove 리스너. 연결 해제 때 제거하려고 참조를 보관한다 */
  #onMouseMove = (e: MouseEvent) => this.#moveHandler(e);
  #removeResizeListener: (() => void) | null = null;

  /**
   *
   * @param title 창제목
   * @param opts 옵션.
   */
  constructor(title = '', opts: ModalWindowOptions = {}) {
    super();

    const { id, top, left, width, height, minWidth, minHeight, edges, initialMode } = { ...ModalWindow.DEFAULT_OPTS, ...opts };
    if (id) {
      this.id = id;
      // id가 있으면 id로 storage에 저장된 위치와 크기를 가져옴
      const storageData = FlayStorage.local.getObject('modalWindow-' + id, null) as ModalWindowStorageData | null;
      if (storageData) {
        this.#top = storageData.top ?? top;
        this.#left = storageData.left ?? left;
        this.#width = storageData.width ?? width;
        this.#height = storageData.height ?? height;
        this.#minWidth = storageData.minWidth ?? minWidth;
        this.#minHeight = storageData.minHeight ?? minHeight;
        this.#edges = storageData.edges ?? edges;
        this.#initialMode = storageData.initialMode ?? initialMode;
      } else {
        this.#top = top;
        this.#left = left;
        this.#width = width;
        this.#height = height;
        this.#minWidth = minWidth;
        this.#minHeight = minHeight;
        this.#edges = edges;
        this.#initialMode = initialMode;
      }
    } else {
      this.#top = top;
      this.#left = left;
      this.#width = width;
      this.#height = height;
      this.#minWidth = minWidth;
      this.#minHeight = minHeight;
      this.#edges = edges;
      this.#initialMode = initialMode;
    }

    this.innerHTML = `
      <div class="edges">
        <div class="edge ${ModalWindow.EDGE.TOP}"></div>
        <div class="edge ${ModalWindow.EDGE.LEFT}"></div>
        <div class="edge ${ModalWindow.EDGE.RIGHT}"></div>
        <div class="edge ${ModalWindow.EDGE.BOTTOM}"></div>
        <div class="edge ${ModalWindow.EDGE.TOP_LEFT}"></div>
        <div class="edge ${ModalWindow.EDGE.TOP_RIGHT}"></div>
        <div class="edge ${ModalWindow.EDGE.BOTTOM_LEFT}"></div>
        <div class="edge ${ModalWindow.EDGE.BOTTOM_RIGHT}"></div>
      </div>
      <div class="inner">
        <div class="title-panel">
          <div class="title">
            <span>${title}</span>
          </div>
          <div class="buttons">
            <button type="button" class="btn ${ModalWindow.MODE.MINIMIZE}" title="말기">${windowButton.minimize}</button>
            <button type="button" class="btn ${ModalWindow.MODE.MAXIMIZE}" title="최대화">${windowButton.maximize}</button>
            <button type="button" class="btn ${ModalWindow.MODE.TERMINATE}" title="닫기">${windowButton.terminate}</button>
          </div>
        </div>
        <div class="body-panel">
        </div>
      </div>
      <div class="outer"></div>
    `;

    const _edges = this.querySelector('.edges')!;
    const _inner = this.querySelector('.inner')!;

    this.#titleSpan = _inner.querySelector('.title span')!;
    this.#bodyPanel = _inner.querySelector('.body-panel')!;
    this.#buttons = _inner.querySelector('.buttons')!;

    this.#titleBar_______ = _inner.querySelector('.title')!;
    this.#edgeTopLine____ = _edges.querySelector('.edge.' + ModalWindow.EDGE.TOP)!;
    this.#edgeLeftLine___ = _edges.querySelector('.edge.' + ModalWindow.EDGE.LEFT)!;
    this.#edgeRightLine__ = _edges.querySelector('.edge.' + ModalWindow.EDGE.RIGHT)!;
    this.#edgeBottomLine_ = _edges.querySelector('.edge.' + ModalWindow.EDGE.BOTTOM)!;
    this.#edgeTopLeft____ = _edges.querySelector('.edge.' + ModalWindow.EDGE.TOP_LEFT)!;
    this.#edgeTopRight___ = _edges.querySelector('.edge.' + ModalWindow.EDGE.TOP_RIGHT)!;
    this.#edgeBottomLeft_ = _edges.querySelector('.edge.' + ModalWindow.EDGE.BOTTOM_LEFT)!;
    this.#edgeBottomRight = _edges.querySelector('.edge.' + ModalWindow.EDGE.BOTTOM_RIGHT)!;

    this.#titleBar_______.addEventListener('mousedown', (e) => this.#startHandler(e, 'move'));
    this.#edgeTopLine____.addEventListener('mousedown', (e) => this.#startHandler(e, ModalWindow.EDGE.TOP));
    this.#edgeLeftLine___.addEventListener('mousedown', (e) => this.#startHandler(e, ModalWindow.EDGE.LEFT));
    this.#edgeRightLine__.addEventListener('mousedown', (e) => this.#startHandler(e, ModalWindow.EDGE.RIGHT));
    this.#edgeBottomLine_.addEventListener('mousedown', (e) => this.#startHandler(e, ModalWindow.EDGE.BOTTOM));
    this.#edgeTopLeft____.addEventListener('mousedown', (e) => this.#startHandler(e, ModalWindow.EDGE.TOP_LEFT));
    this.#edgeTopRight___.addEventListener('mousedown', (e) => this.#startHandler(e, ModalWindow.EDGE.TOP_RIGHT));
    this.#edgeBottomLeft_.addEventListener('mousedown', (e) => this.#startHandler(e, ModalWindow.EDGE.BOTTOM_LEFT));
    this.#edgeBottomRight.addEventListener('mousedown', (e) => this.#startHandler(e, ModalWindow.EDGE.BOTTOM_RIGHT));

    this.#titleBar_______.addEventListener('mouseup', () => this.#stopHandler());
    this.#edgeTopLine____.addEventListener('mouseup', () => this.#stopHandler());
    this.#edgeLeftLine___.addEventListener('mouseup', () => this.#stopHandler());
    this.#edgeRightLine__.addEventListener('mouseup', () => this.#stopHandler());
    this.#edgeBottomLine_.addEventListener('mouseup', () => this.#stopHandler());
    this.#edgeTopLeft____.addEventListener('mouseup', () => this.#stopHandler());
    this.#edgeTopRight___.addEventListener('mouseup', () => this.#stopHandler());
    this.#edgeBottomLeft_.addEventListener('mouseup', () => this.#stopHandler());
    this.#edgeBottomRight.addEventListener('mouseup', () => this.#stopHandler());

    _inner.querySelector('.' + ModalWindow.MODE.MINIMIZE)!.addEventListener('click', () => this.#minimizeHandler());
    _inner.querySelector('.' + ModalWindow.MODE.MAXIMIZE)!.addEventListener('click', () => this.#maximizeHandler());
    _inner.querySelector('.' + ModalWindow.MODE.TERMINATE)!.addEventListener('click', () => this.#terminateHandler());

    this.addEventListener('mousedown', () => (this.style.zIndex = String(nextWindowzIndex())));

    this.addEventListener('wheel', (e) => e.stopPropagation());
    this.addEventListener('keyup', (e) => e.stopPropagation());

    // 애니메이션 프레임 시작
    this.#startRenderLoop();
  }

  connectedCallback() {
    document.addEventListener('mousemove', this.#onMouseMove);
    this.#removeResizeListener = addResizeListener(() => this.#resizeWindowHandler());
    this.#decideViewportInWindow();
    this.#needsUpdate = true;
    (this.#buttons.querySelector('.' + this.#initialMode) as HTMLButtonElement)?.click();
  }

  /**
   * 컴포넌트가 DOM에서 제거될 때 정리
   */
  disconnectedCallback() {
    document.removeEventListener('mousemove', this.#onMouseMove);
    this.#removeResizeListener?.();
    this.#removeResizeListener = null;
    if (this.#rafId) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
  }

  override appendChild<T extends Node>(element: T): T {
    element.addEventListener(ModalWindow.EVENT_CHANGE_TITLE, (e: Event) => {
      const customEvent = e as CustomTitleChangeEvent;
      this.windowTitle = customEvent.detail.title;
    });
    this.#bodyPanel.appendChild(element);
    return element;
  }

  set windowTitle(title: string) {
    this.#titleSpan.innerHTML = title;
  }

  get windowTitle() {
    return this.#titleSpan.textContent;
  }

  /**
   * 렌더링 루프 시작
   */
  #startRenderLoop() {
    const render = () => {
      if (this.#needsUpdate) {
        this.#setViewport();
        this.#needsUpdate = false;
      }
      this.#rafId = requestAnimationFrame(render);
    };
    this.#rafId = requestAnimationFrame(render);
  }

  #minimizeHandler() {
    const toggled = this.classList.toggle(ModalWindow.MODE.MINIMIZE);
    if (toggled) {
      this.#prevHeight = this.#height;
      this.#height = this.clientHeight;
      this.#prevMinHeight = this.#minHeight;
      this.#minHeight = this.clientHeight;

      if (this.#edges.includes(ModalWindow.EDGE.CENTER)) {
        this.#containsEdgesCenter = true;
        this.#edges = this.#edges.filter((edge) => edge !== ModalWindow.EDGE.CENTER);
      }
      this.#initialMode = ModalWindow.MODE.MINIMIZE;
    } else {
      this.#height = this.#prevHeight;
      this.#minHeight = this.#prevMinHeight;
      if (this.#containsEdgesCenter) this.#edges.push(ModalWindow.EDGE.CENTER);
      this.#initialMode = ModalWindow.MODE.NORMAL;
    }
    this.dispatchEvent(new Event('resize', { bubbles: true }));
  }

  #maximizeHandler() {
    const toggled = this.classList.toggle(ModalWindow.MODE.MAXIMIZE);
    this.dispatchEvent(new Event('resize', { bubbles: true }));
    this.#initialMode = toggled ? ModalWindow.MODE.MAXIMIZE : ModalWindow.MODE.NORMAL;
  }

  #terminateHandler() {
    // 렌더링 루프 정리
    if (this.#rafId) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }

    while (this.firstChild) {
      this.removeChild(this.firstChild);
    }
    this.remove();
  }

  #resizeWindowHandler() {
    this.#decideViewportInWindow();
    this.#needsUpdate = true;
  }

  #startHandler(e: MouseEvent, mode: ModalEdge | string) {
    this.#active = true;
    this.#mode = mode;
    this.#prevClientX = e.clientX;
    this.#prevClientY = e.clientY;
    this.classList.add('floating');
  }

  #stopHandler() {
    this.#active = false;
    this.#mode = null;
    this.#decideViewportInWindow();
    this.#needsUpdate = true;
    this.classList.remove('floating');
  }

  #moveHandler(e: MouseEvent) {
    if (e.buttons !== 1) return;
    if (!this.#active) return;
    if (!this.#mode) return;

    const dx = e.clientX - this.#prevClientX;
    const dy = e.clientY - this.#prevClientY;

    // 최소 변화량 임계값 (0.5px) - 너무 작은 움직임은 무시
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;

    this.#mode.split('-').forEach((mode) => {
      switch (mode) {
        case 'move':
          this.#top += dy;
          this.#left += dx;
          break;
        case ModalWindow.EDGE.TOP:
          this.#top += dy;
          this.#height -= dy;
          break;
        case ModalWindow.EDGE.BOTTOM:
          this.#height += dy;
          break;
        case ModalWindow.EDGE.LEFT:
          this.#left += dx;
          this.#width -= dx;
          break;
        case ModalWindow.EDGE.RIGHT:
          this.#width += dx;
          break;
      }
    });

    this.#edges = []; // 움직였으면 엣지 해제
    this.#needsUpdate = true;

    this.#prevClientX = e.clientX;
    this.#prevClientY = e.clientY;

    if (this.#mode !== 'move') this.dispatchEvent(new Event('resize', { bubbles: true }));
  }

  /**
   * 화면 밖으로 나가지 않도록 하거나, 코너 위치가 정해졌다면 그 위치를 조정
   */
  #decideViewportInWindow() {
    this.#width = Math.min(this.#width, window.innerWidth - OFFSET * 2); // 너무 넓은가
    this.#width = Math.max(this.#width, this.#minWidth); // 너무 좁은가
    this.#height = Math.min(this.#height, window.innerHeight - OFFSET * 2); // 너무 높은가
    this.#height = Math.max(this.#height, this.#minHeight); // 너무 작은가

    if (this.#width > this.#minWidth) {
      this.#top = Math.min(this.#top, window.innerHeight - this.#height - OFFSET); // 너무 아래 있는가
      this.#top = Math.max(this.#top, OFFSET); // 너무 높이 있는가
    }

    if (this.#height > this.#minHeight) {
      this.#left = Math.min(this.#left, window.innerWidth - this.#width - OFFSET); // 너무 왼쪽에 있느가
      this.#left = Math.max(this.#left, OFFSET); // 너무 오른쪽에 있는가
    }

    // 코너에 붙어있는지 결정
    if (this.#edges.length === 0) {
      if (this.#top === OFFSET) this.#edges.push(ModalWindow.EDGE.TOP);
      if (this.#left === OFFSET) this.#edges.push(ModalWindow.EDGE.LEFT);
      if (this.#left === window.innerWidth - this.#width - OFFSET) this.#edges.push(ModalWindow.EDGE.RIGHT);
      if (this.#top === window.innerHeight - this.#height - OFFSET) this.#edges.push(ModalWindow.EDGE.BOTTOM);
    }

    this.#edges.forEach((edge) => {
      switch (edge) {
        case ModalWindow.EDGE.TOP:
          this.#top = OFFSET;
          if (this.#edges.includes(ModalWindow.EDGE.BOTTOM)) this.#height = window.innerHeight - OFFSET * 2;
          break;
        case ModalWindow.EDGE.BOTTOM:
          this.#top = window.innerHeight - this.#height - OFFSET;
          if (this.#edges.includes(ModalWindow.EDGE.TOP)) this.#height = window.innerHeight - OFFSET * 2;
          break;
        case ModalWindow.EDGE.LEFT:
          this.#left = OFFSET;
          if (this.#edges.includes(ModalWindow.EDGE.RIGHT)) this.#width = window.innerWidth - OFFSET * 2;
          break;
        case ModalWindow.EDGE.RIGHT:
          this.#left = window.innerWidth - this.#width - OFFSET;
          if (this.#edges.includes(ModalWindow.EDGE.LEFT)) this.#width = window.innerWidth - OFFSET * 2;
          break;
        case ModalWindow.EDGE.CENTER:
          this.#top = (window.innerHeight - this.#height) / 2;
          this.#left = (window.innerWidth - this.#width) / 2;
          break;
        case ModalWindow.EDGE.TOP_LEFT:
        case ModalWindow.EDGE.TOP_RIGHT:
        case ModalWindow.EDGE.BOTTOM_LEFT:
        case ModalWindow.EDGE.BOTTOM_RIGHT:
          // 복합 엣지는 개별 TOP, LEFT, RIGHT, BOTTOM 케이스에서 처리됨
          break;
      }
    });
  }

  /**
   * 정해진 위치와 크기로 창 조정
   */
  #setViewport() {
    // 정수 값으로 반올림하여 선명한 렌더링 보장
    const top = Math.round(this.#top);
    const left = Math.round(this.#left);
    const width = Math.round(this.#width);
    const height = Math.round(this.#height);

    // 하드웨어 가속을 이용한 위치 설정 (transform 사용)
    this.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    this.style.top = '0px';
    this.style.left = '0px';
    this.style.width = width + 'px';
    this.style.height = height + 'px';

    // CSS 속성 직접 설정보다 더 효율적인 방법으로 엣지 위치 업데이트
    this.#updateEdgePosition(this.#edgeTopLine____, -OFFSET, 0, width, null);
    this.#updateEdgePosition(this.#edgeBottomLine_, height - OFFSET, 0, width, null);
    this.#updateEdgePosition(this.#edgeLeftLine___, 0, -OFFSET, null, height);
    this.#updateEdgePosition(this.#edgeRightLine__, 0, width - OFFSET, null, height);
    this.#updateEdgePosition(this.#edgeTopLeft____, -OFFSET, -OFFSET, null, null);
    this.#updateEdgePosition(this.#edgeTopRight___, -OFFSET, width - OFFSET, null, null);
    this.#updateEdgePosition(this.#edgeBottomLeft_, height - OFFSET, -OFFSET, null, null);
    this.#updateEdgePosition(this.#edgeBottomRight, height - OFFSET, width - OFFSET, null, null);

    // 위치 저장
    if (this.id) {
      FlayStorage.local.setObject('modalWindow-' + this.id, {
        top: this.#top,
        left: this.#left,
        width: this.#width,
        height: this.#initialMode === ModalWindow.MODE.NORMAL ? this.#height : this.#prevHeight,
        minWidth: this.#minWidth,
        minHeight: this.#minHeight,
        edges: this.#edges,
        initialMode: this.#initialMode,
      });
    }
  }

  /**
   * 엣지 요소의 위치 업데이트
   * @param element 엣지 요소
   * @param top 상단 위치
   * @param left 좌측 위치
   * @param width 너비 (null이면 설정 안함)
   * @param height 높이 (null이면 설정 안함)
   */
  #updateEdgePosition(element: HTMLElement, top: number, left: number, width: number | null, height: number | null) {
    element.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    element.style.top = '0px';
    element.style.left = '0px';

    if (width !== null) {
      element.style.width = width + 'px';
    }

    if (height !== null) {
      element.style.height = height + 'px';
    }
  }
}

customElements.define('modal-window', ModalWindow);
