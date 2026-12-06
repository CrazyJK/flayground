import './inc/Page';
import './page.flay-ai.scss';

void import(/* webpackChunkName: "FlayAiSearchPanel" */ '@ai/FlayAiSearchPanel').then(({ default: FlayAiSearchPanel }) => {
  document.querySelector('main')!.appendChild(new FlayAiSearchPanel());
});
