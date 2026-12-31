import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './azrty/tokens.css';
import './azrty/components.css';
import './app.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
