import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode><App /></React.StrictMode>
);

// 서비스 워커. 앱 껍데기를 캐시해 오프라인에서 화면이 열리게 한다.
// 자료와 점수는 IndexedDB가 맡는다. 역할이 다르다.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
