import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from '@/src/app/App';
import { scheduleStartupPageCacheEviction } from '@/src/core/image-loader/pageCache';
import { applyThemeToDocument, readCachedTheme } from '@/src/core/theme/theme';
import './style.css';

const initialTheme = readCachedTheme();
applyThemeToDocument(
  initialTheme.themeMode,
  initialTheme.accentColor,
  initialTheme.customAccentHex,
);
scheduleStartupPageCacheEviction();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
